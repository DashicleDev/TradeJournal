/* Patterns engine: port of patterns.pine (Pine v6), the Patterns indicator: BM (bullish M) / BW (bearish W), a 5-leg
 * continuation, on the chart's timeframe. Keep the two in step.
 *
 * Swings: outer = the market structure (candle-colour HH / LL), inner = the line chart (closes only).
 * Bullish M (BW is the mirror): leg 1 up to H1 (HH), leg 2 down to L1 (HL), leg 3 closes above H1's wick: from that close
 * the BM is there, also before the new HH (H2) confirms. FS = H1's body top, 100 = L1's body low. Gone on a BOS: a close
 * below L1's wick, or (outer) any other swing. The next continuation HH replaces it.
 * Nesting: patterns stay live until their own BOS. A new pattern fully inside a live one (starts later, within its price
 * range) is one level deeper; live patterns not containing it end.
 *
 * run(bars, opts) -> { live, ended }: every pattern as the indicator draws it on the last bar.
 *   opts.inner: line chart swings; opts.from: the first bar index the outer structure reads (Start N candles back:
 *   last - N + 2; 0 = all history); opts.pcColor: candle colour vs previous close; opts.maxBars: patterns bigger than
 *   this (bars from leg 1's start to the bar they appear) are ignored, 0 = no limit; opts.maxRev: a structure older
 *   than this (bars since its pattern appeared) can no longer break into a reversal, 0 = no limit.
 * A pattern: { dir, st, sw (leg 1 start), h1, h1w, l1, p100, fs, brk, topT, top, at (bar it appeared), end (bar it
 * ended, null while live), lv (nesting level: live now, or when it ended), zb / zw (H1's candle: body edge and wick) }.
 * Bar indexes, not times.
 *
 * Reversals (user, 2026-12-06), HS from BMs (IHS mirror, from BWs). Every BM is a structure until a close at or below
 * its 100 breaks it (opts.revScope "leg": forgotten once a BW forms; "all": kept). The first break makes an HS: zone =
 * that BM's H1 candle, body top (zb) to wick high (zw); head = the high since the newest BM. Each further break while
 * the HS is live adds a zone. Right shoulder = a wick back into the nearest zone (not needed for the HS to exist).
 * Until then the low (lowest low since the break; inner: close) follows price; after it, a close below that low
 * completes it. A close above the head invalidates it. run() also returns revs (live) and revDone: { k (1: HS,
 * -1: IHS), zones [{ zb, zw, s1T, at }], zb (nearest zone's edge), head, headT, low, at, rs (shoulder bar or null),
 * end, done (true completed, false invalidated) }.
 */
const PatternsEngine = (() => {
  const NA = NaN,
    na = v => v == null || Number.isNaN(v);

  // IC (user, 2026-12-06): a small candle whose body lies inside the bodies of both neighbours, which are bigger and
  // share one colour; the IC has another colour (previous close, or open). m = bar index of the middle candle.
  const col = (bars, m, pc) => {
    const r = pc ? (m > 0 ? bars[m].c - bars[m - 1].c : 0) : bars[m].c - bars[m].o;
    return r > 0 ? 1 : r < 0 ? -1 : 0;
  };
  function isIC(bars, m, pc = true) {
    if (m < 1 || m + 1 >= bars.length) return false;
    const top = b => Math.max(b.o, b.c),
      bot = b => Math.min(b.o, b.c),
      [a, x, b] = [bars[m - 1], bars[m], bars[m + 1]],
      cA = col(bars, m - 1, pc);
    return cA !== 0 && col(bars, m + 1, pc) === cA && col(bars, m, pc) !== cA && top(x) <= Math.min(top(a), top(b)) && bot(x) >= Math.max(bot(a), bot(b)) && top(x) - bot(x) < top(a) - bot(a) && top(x) - bot(x) < top(b) - bot(b);
  }
  // a shoulder that is an IC (H1's candle or next to it, up to bar i): the zone's body edge moves to the IC's body
  // (IHS, from a BW: up to its top; HS: down to its bottom)
  function icZone(bars, h1, d, zb, i, pc) {
    let z = zb;
    for (let m = h1 - 1; m <= h1 + 1; m++)
      if (m + 1 <= i && isIC(bars, m, pc)) z = d === -1 ? Math.max(z, Math.max(bars[m].o, bars[m].c)) : Math.min(z, Math.min(bars[m].o, bars[m].c));
    return z;
  }

  function run(bars, opts) {
    const o = { inner: false, from: 0, pcColor: true, revScope: "leg", maxBars: 0, maxRev: 0, seed: true, ...(opts || {}) };
    // market structure (port of the swing part of the Blueprint's f_core, no phases)
    let lastHH = NA, lastHHIdx = NA, lastLL = NA, lastLLIdx = NA, lastSwing = 0, lastLH = NA, lastHL = NA;
    let hhStreak = 0, llStreak = 0, trend = 0, lastDir = 0;
    let runHigh = NA, runHighBody = NA, runHighIdx = NA, runLow = NA, runLowBody = NA, runLowIdx = NA;
    let candHH = NA, candHHBody = NA, candHHIdx = NA, candLL = NA, candLLBody = NA, candLLIdx = NA;
    let pivBody = NA, pivT = NA, pivWick = NA, pivST = NA, pivSW = NA;
    // seed ("Start at the first low / high"): before the first swing, the lowest low and highest high so far. The first
    // HH takes that low as the swing before it (the first LL: that high), so a young chart (an IPO low) still starts
    // leg 1 there and its first pullback can be an HL instead of a break. Off: the Blueprint's swings (strategy runner)
    let fLow = NA, fLowBody = NA, fLowIdx = NA, fHigh = NA, fHighBody = NA, fHighIdx = NA;
    // line chart swings (inner): swings no close has passed yet, latest 50
    let lnRun = 0, lastPT = NA, lastPC = NA;
    let pv = [];
    // live patterns: a stack, outermost first
    const live = [],
      ended = [],
      hhs = [], // confirmed HHs (outer): { at: confirming bar, t: the HH's bar, p: its wick }
      ms = []; // market structure after each bar (outer): 1 last swing an HH, -1 an LL, 0 none yet
    const end = (k, i) => {
      const p = live[k];
      p.end = i;
      p.lv = k;
      ended.push(p);
      live.splice(k, 1);
    };
    // reversals (HS / IHS): live and ended; structures not broken yet; head tracker per direction (1: BM, -1: BW)
    const revs = [],
      revDone = [],
      chain = [],
      hd = { 1: null, "-1": null };
    let lastMkDir = 0;
    // head of the latest reversal per direction, and a head that can't start a new one any more
    const revHT = { 1: null, "-1": null },
      blkT = { 1: null, "-1": null };
    const revEnd = (k, i, done) => {
      const r = revs[k];
      r.end = i;
      r.done = done;
      revDone.push(r);
      revs.splice(k, 1);
    };
    const has = (d, h1) => live.some(p => p.dir === d && p.h1 === h1);

    for (let i = 0; i < bars.length; i++) {
      const b = bars[i],
        p = i > 0 ? bars[i - 1] : null,
        c = b.c;

      let lnNew = false, lnNewK = 0, lnNewT = NA, lnNewC = NA;
      if (o.inner && p) {
        const dd = c > p.c ? 1 : c < p.c ? -1 : 0;
        if (dd) {
          if (lnRun && dd !== lnRun) {
            pv.push({ t: i - 1, c: p.c, k: lnRun, qt: lastPT, qc: lastPC, xt: NA, xc: NA, b: lnRun === 1 ? Math.max(p.o, p.c) : Math.min(p.o, p.c), w: lnRun === 1 ? p.h : p.l });
            lastPT = i - 1;
            lastPC = p.c;
            if (pv.length > 50) pv.shift();
            lnNew = true;
            lnNewK = lnRun;
            lnNewT = i - 1;
            lnNewC = p.c;
          }
          lnRun = dd;
        }
      }
      // a close past a swing: leg 3 of a pattern when the extreme since that swing is beyond the swing before it
      let bF = null;
      if (o.inner) {
        pv = pv.filter(q => {
          if (q.k * (c - q.c) <= 0) return true;
          if (!bF && !na(q.qc) && !na(q.xc) && q.k * (q.xc - q.qc) > 0) bF = { ...q };
          return false;
        });
        for (const q of pv) if (na(q.xc) || q.k * (q.xc - c) > 0) (q.xc = c), (q.xt = i);
      }

      const isDown = p ? (o.pcColor ? c < p.c : c < b.o) : false,
        isUp = p ? (o.pcColor ? c > p.c : c > b.o) : false;
      let newSwing = 0, midBody = NA, midT = NA, midWick = NA, prevBody = NA, prevT = NA, prevWick = NA;
      let startT = NA, startWick = NA, toWick = NA, toT = NA;

      if (o.seed && lastSwing === 0 && i >= o.from) {
        if (na(fLow) || b.l < fLow) (fLow = b.l), (fLowBody = Math.min(b.o, b.c)), (fLowIdx = i);
        if (na(fHigh) || b.h > fHigh) (fHigh = b.h), (fHighBody = Math.max(b.o, b.c)), (fHighIdx = i);
      }
      // outer structure from the last N candles only
      if (p && i >= o.from) {
        const pC = p.c, pO = p.o, pH = p.h, pL = p.l;
        // candidate HH: blue candle then red candle
        if (na(lastHH) || pC > lastHH || (lastSwing !== 1 && trend !== 1 && !na(lastLH) && pC > lastLH))
          if (lastDir === 1 && isDown) {
            const prevHigher = pH >= b.h;
            candHH = Math.max(pH, b.h);
            candHHIdx = prevHigher ? i - 1 : i;
            candHHBody = prevHigher ? Math.max(pO, pC) : Math.max(b.o, b.c);
          }
        // candidate LL: red candle then blue candle
        if (na(lastLL) || pC < lastLL || (lastSwing !== -1 && trend !== -1 && !na(lastHL) && pC < lastHL))
          if (lastDir === -1 && isUp) {
            const prevLower = pL <= b.l;
            candLL = Math.min(pL, b.l);
            candLLIdx = prevLower ? i - 1 : i;
            candLLBody = prevLower ? Math.min(pO, pC) : Math.min(b.o, b.c);
          }
        // running extremes (HL / LH)
        if (lastSwing === -1 && !na(lastLLIdx) && i > lastLLIdx && na(candLL))
          if (na(runHigh) || b.h > runHigh) (runHigh = b.h), (runHighBody = Math.max(b.o, b.c)), (runHighIdx = i);
        if (lastSwing === 1 && !na(lastHHIdx) && i > lastHHIdx && na(candHH))
          if (na(runLow) || b.l < runLow) (runLow = b.l), (runLowBody = Math.min(b.o, b.c)), (runLowIdx = i);
        // confirm HH
        if (!na(candHH)) {
          if (lastSwing === 0 && fLowIdx < candHHIdx) (pivBody = fLowBody), (pivT = fLowIdx), (pivWick = fLow), (lastLL = fLow), (lastLLIdx = fLowIdx);
          const cont = lastSwing === 1 && !na(runLowIdx);
          newSwing = cont ? 1 : 2; // 2 = a swing without an HL before it (first HH, or a BOS)
          midBody = cont ? runLowBody : NA;
          midT = cont ? runLowIdx : NA;
          midWick = cont ? runLow : NA;
          prevBody = pivBody;
          prevT = pivT;
          prevWick = pivWick;
          startT = pivST;
          startWick = pivSW;
          toWick = candHH;
          toT = candHHIdx;
          lastLH = NA;
          if (cont) lastHL = runLow;
          hhStreak = lastSwing === 1 ? hhStreak + 1 : 1;
          llStreak = 0;
          if (hhStreak >= 2) trend = 1;
          lastHH = candHH;
          lastHHIdx = candHHIdx;
          hhs.push({ at: i, t: candHHIdx, p: candHH });
          pivST = cont ? midT : pivT;
          pivSW = cont ? midBody : pivWick;
          pivBody = candHHBody;
          pivT = candHHIdx;
          pivWick = candHH;
          lastSwing = 1;
          candHH = NA;
          runLow = runLowBody = runLowIdx = NA;
          if (c <= b.o) (runLow = b.l), (runLowBody = Math.min(b.o, b.c)), (runLowIdx = i);
        }
        // confirm LL
        if (!na(candLL)) {
          if (lastSwing === 0 && fHighIdx < candLLIdx) (pivBody = fHighBody), (pivT = fHighIdx), (pivWick = fHigh), (lastHH = fHigh), (lastHHIdx = fHighIdx);
          const cont = lastSwing === -1 && !na(runHighIdx);
          newSwing = cont ? -1 : -2;
          midBody = cont ? runHighBody : NA;
          midT = cont ? runHighIdx : NA;
          midWick = cont ? runHigh : NA;
          prevBody = pivBody;
          prevT = pivT;
          prevWick = pivWick;
          startT = pivST;
          startWick = pivSW;
          toWick = candLL;
          toT = candLLIdx;
          lastHL = NA;
          if (cont) lastLH = runHigh;
          llStreak = lastSwing === -1 ? llStreak + 1 : 1;
          hhStreak = 0;
          if (llStreak >= 2) trend = -1;
          lastLL = candLL;
          lastLLIdx = candLLIdx;
          pivST = cont ? midT : pivT;
          pivSW = cont ? midBody : pivWick;
          pivBody = candLLBody;
          pivT = candLLIdx;
          pivWick = candLL;
          lastSwing = -1;
          candLL = NA;
          runHigh = runHighBody = runHighIdx = NA;
          if (c >= b.o) (runHigh = b.h), (runHighBody = Math.max(b.o, b.c)), (runHighIdx = i);
        }
      }
      // candle colour runs last, so the logic above sees the colour as of the previous bar
      if (isDown) lastDir = -1;
      else if (isUp) lastDir = 1;

      // reversals: invalid on a close beyond the head; after the shoulder, done on a close beyond the low; before it,
      // a touch of the nearest zone is the shoulder, else the low follows price
      for (let k = revs.length - 1; k >= 0; k--) {
        const r = revs[k],
          tch = r.k === 1 ? b.h : b.l,
          lx = o.inner ? c : r.k === 1 ? b.l : b.h;
        if (r.k * (c - r.head) > 0) revEnd(k, i, false);
        else if (r.rs != null && r.k * (c - r.low) < 0) revEnd(k, i, true);
        else if (r.rs == null && r.k * (tch - r.zb) >= 0) r.rs = i;
        else if (r.rs == null && r.k * (lx - r.low) < 0) r.low = lx;
      }
      // head trackers follow price (inner: the close)
      for (const k of [1, -1]) {
        const h = hd[k],
          px = o.inner ? c : k === 1 ? b.h : b.l;
        if (h && k * (px - h.p) > 0) (h.p = px), (h.t = i);
      }
      // a close at or past a structure's 100 breaks it: it starts a reversal, or adds a zone to the live one
      for (let j = chain.length - 1; j >= 0; j--) {
        const s = chain[j],
          old = o.maxRev > 0 && i - s.at > o.maxRev;
        if (!old && s.dir * (c - s.p100) > 0) continue;
        chain.splice(j, 1);
        if (old) continue;
        let r = revs.find(x => x.k === s.dir);
        // once the reversal has made a pattern its own way (IHS: a BM), its head can't start another one
        if (!r && blkT[s.dir] != null && hd[s.dir].t === blkT[s.dir]) continue;
        if (!r) (revHT[s.dir] = hd[s.dir].t), revs.push((r = { k: s.dir, zb: s.zb, zones: [], head: hd[s.dir].p, headT: hd[s.dir].t, low: o.inner ? c : s.dir === 1 ? b.l : b.h, at: i, rs: null, end: null, done: false }));
        else if (s.dir * (s.zb - r.zb) < 0) r.zb = s.zb;
        r.zones.push({ zb: s.zb, zw: s.zw, s1T: s.h1, at: i });
      }

      // pattern events on this bar: confirm (H2), end (BOS, or outer: any other swing), and a new pattern
      let mk = null;
      const confirm = (q, t, pr) => {
        q.live = false;
        q.top = pr;
        q.topT = t;
        q.lo = Math.min(q.lo, pr);
        q.hi = Math.max(q.hi, pr);
      };
      if (o.inner) {
        if (lnNew) for (const q of live) if (q.live && lnNewK === q.dir) confirm(q, lnNewT, lnNewC);
      } else if (Math.abs(newSwing) === 1 && !na(prevBody) && has(newSwing, prevT)) {
        for (const q of live) if (q.dir === newSwing && q.h1 === prevT) confirm(q, toT, toWick);
      } else if (newSwing !== 0) {
        while (live.length) end(live.length - 1, i);
        if (Math.abs(newSwing) === 1 && !na(prevBody))
          mk = { dir: newSwing, h1: prevT, h1w: prevWick, fs: prevBody, l1: midT, p100: midBody, brk: midWick, st: startT, sw: startWick, topT: toT, top: toWick, zb: prevBody, zw: prevWick };
      }
      // BOS: a close beyond L1 ends that pattern (outer: not on a swing bar)
      if (o.inner || newSwing === 0) for (let k = live.length - 1; k >= 0; k--) if (live[k].dir * (c - live[k].brk) < 0) end(k, i);
      // leg 3 not confirmed yet: its end follows the new extreme (the close on the line chart)
      for (const q of live) {
        const x = o.inner ? c : q.dir === 1 ? b.h : b.l;
        if (q.live && q.dir * (x - q.top) > 0) (q.top = x), (q.topT = i), (q.lo = Math.min(q.lo, x)), (q.hi = Math.max(q.hi, x));
      }
      if (o.inner) {
        if (bF) mk = { dir: bF.k, h1: bF.t, h1w: bF.c, fs: bF.c, l1: bF.xt, p100: bF.xc, brk: bF.xc, st: bF.qt, sw: bF.qc, topT: i, top: c, zb: bF.b, zw: bF.w };
      } else if (!mk && newSwing === 0 && lastSwing !== 0 && lastSwing * (c - pivWick) > 0 && !has(lastSwing, pivT) && !na(lastSwing === 1 ? runLow : runHigh))
        // leg 3 closes beyond H1's wick with an HL / LH since H1: the pattern is there before H2 confirms
        mk = {
          dir: lastSwing,
          h1: pivT,
          h1w: pivWick,
          fs: pivBody,
          l1: lastSwing === 1 ? runLowIdx : runHighIdx,
          p100: lastSwing === 1 ? runLowBody : runHighBody,
          brk: lastSwing === 1 ? runLow : runHigh,
          st: pivST,
          sw: pivSW,
          topT: i,
          top: lastSwing === 1 ? b.h : b.l,
          zb: pivBody,
          zw: pivWick,
        };
      // too big: ignored (bars from the start of leg 1 to this bar)
      if (mk && o.maxBars > 0 && i - (na(mk.st) ? mk.h1 : mk.st) > o.maxBars) mk = null;
      if (mk) {
        const st = na(mk.st) ? mk.h1 : mk.st,
          sw = na(mk.sw) ? mk.h1w : mk.sw,
          lo = Math.min(sw, mk.h1w, mk.p100, mk.top),
          hi = Math.max(sw, mk.h1w, mk.p100, mk.top);
        // live patterns that do not fully contain the new one end; those that do stay as its parents
        for (let k = live.length - 1; k >= 0; k--) if (!(live[k].st <= st && live[k].lo <= lo && hi <= live[k].hi)) end(k, i);
        live.push({ ...mk, st, sw, lo, hi, live: true, at: i, end: null, lv: 0 });
        // a structure for reversals; "leg": a pattern in the other direction forgets the older ones
        if (o.revScope === "leg" && lastMkDir !== mk.dir) for (let j = chain.length - 1; j >= 0; j--) if (chain[j].dir === mk.dir) chain.splice(j, 1);
        chain.push({ dir: mk.dir, p100: mk.p100, zb: icZone(bars, mk.h1, mk.dir, mk.zb, i, o.pcColor), zw: mk.zw, h1: mk.h1, at: i });
        if (chain.length > 40) chain.shift();
        hd[mk.dir] = { p: mk.top, t: mk.topT };
        lastMkDir = mk.dir;
        // a pattern in the reversal's own direction (IHS: a BM) closes its head for new reversals (user, 2026-12-06)
        if (revHT[-mk.dir] != null) blkT[-mk.dir] = revHT[-mk.dir];
      }
      ms.push(lastSwing);
    }
    live.forEach((q, k) => (q.lv = k));
    return { live, ended, revs, revDone, hhs, ms };
  }

  return { run, isIC };
})();
if (typeof module !== "undefined") module.exports = PatternsEngine;
