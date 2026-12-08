/* Patterns engine: port of patterns.pine (Pine v6), the Patterns indicator: BM (bullish M) / BW (bearish W), a 5-leg
 * continuation, on the chart's timeframe. Keep the two in step.
 *
 * Swings: outer = the market structure (candle-colour HH / LL), inner = the line chart (closes only).
 * Bullish M (BW is the mirror): leg 1 up to H1 (HH), leg 2 down to L1 (HL), leg 3 closes above H1's wick: from that close
 * (inner: L1 is an HL when its close, or else its body low, is above that of leg 1's start; NOT in patterns.pine yet)
 * the BM is there, also before the new HH (H2) confirms. FS = H1's body top, 100 = L1's body low. Gone on a BOS: a close
 * below L1's wick, or (outer) any other swing. The next continuation HH replaces it.
 * Nesting: patterns stay live until their own BOS. A new pattern fully inside a live one (starts later, within its price
 * range) is one level deeper; live patterns not containing it end.
 *
 * run(bars, opts) -> { live, ended }: every pattern as the indicator draws it on the last bar.
 *   opts.inner: line chart swings; opts.from: the first bar index the outer structure reads (Start N candles back:
 *   last - N + 2; 0 = all history); opts.pcColor: candle colour vs previous close; opts.maxBars: patterns bigger than
 *   this (bars from H1, the end of leg 1, to the bar they appear) are ignored, 0 = no limit; opts.wick3 (inner only;
 *   NOT in patterns.pine yet): leg 3 has to close beyond H1's wick, not just its close; reversal options below.
 * A pattern: { dir, st, sw (leg 1 start), h1, h1w, l1, p100, fs, brk, topT, top, at (bar it appeared), end (bar it
 * ended, null while live), lv (nesting level: live now, or when it ended), zb / zw (H1's candle: body edge and wick) }.
 * Bar indexes, not times.
 *
 * Reversals (user, 2026-12-07), IHS (HS is the mirror), read on no-gap candles (each opens at the previous close, its
 * wick stretched to cover it):
 *   Left shoulder: a swing low (its wick, or its close, under the candles on both sides), or a kink (opts.kinks): a flat
 *   stretch of 1 to 3 bars in a leg down, each close and the stretch as a whole moving less than a quarter of the drops
 *   before and after it, not the base of a swing-low shoulder. A high above the swing high before the shoulder (before
 *   a head) drops it. Zone: the shoulder candle's body bottom to its wick (kink: the stretch's lowest body bottom and
 *   wick); an IC shoulder (the candle after the shoulder is an up candle with a down candle on both sides, both with a
 *   bigger body: user, 2026-12-07): the IC's whole body.
 *   Head: the lowest wick after the shoulder, once a body has gone under the shoulder's body. Its wick not under the
 *   shoulder's wick: a pullback IHS (opts.pullbacks, off by default).
 *   Neck: the highest body top between the shoulder and the head (none: the shoulder's top; kink: the stretch's top).
 *   Appears: on a close above the neck (kink: within opts.kinkPace times the bars from the kink to the head, counted
 *   from the last bar with its low under the kink's low; 0 = no limit). A shoulder older than opts.maxRev bars (default
 *   104; 0 = no limit) is dropped. Further shoulders of the same head add zones; an IHS with a lower head replaces it.
 *   Right shoulder: a wick into the nearest zone. Then a close above the high since the break completes it. A close
 *   under the head invalidates it; a BM appearing with its 100 above the neck expires it.
 * run() also returns revs (live) and revDone: { k (1: HS, -1: IHS), zones [{ zb, zw, s1T (first bar of the shoulder),
 * at, ic, kink, pull, neck }], zb (nearest zone's edge), head, headT, neck, low (the high since the break, HS: low),
 * at, rs (shoulder bar or null), end, done (true completed), expired, replaced, kink, pull }.
 */
const PatternsEngine = (() => {
  const NA = NaN,
    na = v => v == null || Number.isNaN(v);

  // one bar of the reversal rule (above) for one direction, on mirrored no-gap candles S.M (IHS as is; HS: prices
  // negated, high and low swapped). bm: the 100 of a pattern in the reversal's own direction (IHS: a BM) appearing on
  // this bar, mirrored; -Infinity if none.
  function revStep(S, i, bm, o) {
    const M = S.M,
      b = M[i],
      c = b.c,
      bt = q => Math.max(q.o, q.c),
      bb = q => Math.min(q.o, q.c),
      fin = (done, why) => {
        const r = S.r;
        r.end = i;
        r.done = done;
        if (why) r[why] = true;
        // replaced on the bar it appeared (two heads broke at once: the lower one wins): never there
        if (!(why === "replaced" && r.at === i)) S.done.push(r);
        S.r = null;
      };
    // the live one: expired, invalid, completed, right shoulder, or the high since the break follows price
    if (S.r && bm > S.r.neck) fin(false, "expired");
    if (S.r) {
      const r = S.r;
      if (c < r.head) fin(false);
      else if (r.rs != null && c > r.low) fin(true);
      else if (r.rs == null && b.l <= r.zb) r.rs = i;
      else if (r.rs == null && b.h > r.low) r.low = b.h;
    }
    // shoulders: a swing low (wick or close) is known at the close of the bar after it; a kink, at the close of the
    // drop after the flat stretch
    const swing = i >= 2 && ((M[i - 1].l < M[i - 2].l && M[i - 1].l < b.l) || (M[i - 1].c < M[i - 2].c && M[i - 1].c < c)),
      d2 = i >= 1 ? c - M[i - 1].c : 0;
    let kn = 0;
    if (o.kinks && !swing && d2 < 0)
      for (let n = 3; n >= 1 && !kn; n--) {
        const a0 = i - n; // the stretch: a0 .. i - 1
        if (a0 < 2) continue;
        const d1 = M[a0 - 1].c - M[a0 - 2].c,
          lim = 0.25 * Math.min(-d1, -d2);
        if (!(d1 < 0)) continue;
        // not a kink when it is the base of a swing-low shoulder: the bar before it or one in it is one
        let base = false;
        for (let j = a0 - 1; j < i; j++) if (S.swings.has(j)) base = true;
        if (base) continue;
        let ok = Math.abs(M[i - 1].c - M[a0 - 1].c) < lim;
        for (let j = a0; j < i && ok; j++) ok = Math.abs(M[j].c - M[j - 1].c) < lim;
        if (ok) kn = n;
      }
    if (swing) S.swings.add(i - 1);
    if (S.swings.size > 8) S.swings.delete(S.swings.values().next().value);
    if (swing || kn) {
      const s = i - 1,
        s0 = i - Math.max(1, kn);
      // the swing high before it: the highest high since the shoulder before it (at most 26 bars back)
      let ref = -Infinity;
      for (let j = Math.max(0, S.prevS + 1, s - 26); j < s; j++) ref = Math.max(ref, M[j].h);
      S.prevS = s;
      let zb = Infinity,
        zw = Infinity,
        kneck = -Infinity;
      for (let j = s0; j <= s; j++) (zb = Math.min(zb, bb(M[j]))), (zw = Math.min(zw, M[j].l)), (kneck = Math.max(kneck, bt(M[j])));
      S.sts.push({ s, s0, kink: kn > 0, ref, zb, zw, kneck, w: Infinity, wT: null, hb: Infinity, low: Infinity, lowT: null, neck: -Infinity, pull: false });
    }
    for (let k = S.sts.length - 1; k >= 0; k--) {
      const st = S.sts[k];
      if (o.maxRev > 0 && i - st.s > o.maxRev) {
        S.sts.splice(k, 1);
        continue;
      }
      // the head: the lowest wick since the shoulder, once a body is under the shoulder's body
      const lowW = b.l < st.w,
        lowB = bb(b) < st.hb;
      if (lowW) (st.w = b.l), (st.wT = i);
      if (lowB) st.hb = bb(b);
      if ((lowW || lowB) && st.hb < st.zb) {
        st.low = st.w;
        st.lowT = st.wT;
        st.pull = st.w >= st.zw;
        st.neck = st.kink ? st.kneck : st.s + 1 === st.lowT ? bt(M[st.s]) : -Infinity;
        if (!st.kink) for (let j = st.s + 1; j < st.lowT; j++) st.neck = Math.max(st.neck, bt(M[j]));
        continue;
      }
      if (st.lowT == null && b.h > st.ref) {
        S.sts.splice(k, 1);
        continue;
      }
      if (st.lowT == null || !(c > st.neck)) continue;
      // the close above the neck
      S.sts.splice(k, 1);
      if (st.pull && !o.pullbacks) continue;
      if (st.kink && o.kinkPace > 0) {
        let from = st.lowT;
        for (let j = i - 1; j > st.lowT; j--)
          if (M[j].l < st.zw) {
            from = j;
            break;
          }
        if (i - from > o.kinkPace * (st.lowT - st.s)) continue;
      }
      const q = M[st.s + 1],
        p = M[st.s],
        n = M[st.s + 2],
        bd = x => Math.abs(x.c - x.o),
        ic = !st.kink && !st.pull && st.s + 2 < i && q.c > q.o && p.c < p.o && n.c < n.o && bd(p) > bd(q) && bd(n) > bd(q),
        zb = ic ? q.c : st.zb,
        zw = ic ? q.o : st.zw;
      if (!S.r && S.lockHead === st.lowT) continue;
      // a higher head is no new one (a BW of a new BM); a lower head replaces the live one
      if (S.r && st.lowT !== S.r.headT && !(st.low < S.r.head)) continue;
      if (S.r && st.lowT !== S.r.headT) fin(false, "replaced");
      if (!S.r) S.r = { kink: st.kink, pull: st.pull, zb, zones: [], head: st.low, headT: st.lowT, neck: st.neck, low: b.h, at: i, rs: null, end: null, done: false };
      else if (zb > S.r.zb) S.r.zb = zb;
      S.r.zones.push({ zb, zw, s1T: st.s0, at: i, ic, kink: st.kink, pull: st.pull, neck: st.neck });
      S.lockHead = st.lowT;
    }
  }
  // a reversal out of mirrored space (k: 1 HS, -1 IHS)
  const revOut = (x, k) => {
    const f = v => (k === -1 ? v : -v);
    return { ...x, k, zb: f(x.zb), head: f(x.head), neck: f(x.neck), low: f(x.low), expired: !!x.expired, replaced: !!x.replaced, zones: x.zones.map(z => ({ ...z, zb: f(z.zb), zw: f(z.zw), neck: f(z.neck) })) };
  };

  function run(bars, opts) {
    const o = { inner: false, from: 0, pcColor: true, maxBars: 0, wick3: false, maxRev: 104, kinks: true, kinkPace: 1, pullbacks: false, seed: true, ...(opts || {}) };
    // market structure (port of the swing part of the Blueprint's f_core, no phases)
    let lastHH = NA, lastHHIdx = NA, lastLL = NA, lastLLIdx = NA, lastSwing = 0, lastLH = NA, lastHL = NA;
    let hhStreak = 0, llStreak = 0, trend = 0, lastDir = 0;
    let runHigh = NA, runHighBody = NA, runHighIdx = NA, runLow = NA, runLowBody = NA, runLowIdx = NA;
    let candHH = NA, candHHBody = NA, candHHIdx = NA, candLL = NA, candLLBody = NA, candLLIdx = NA;
    let pivBody = NA, pivT = NA, pivWick = NA, pivST = NA, pivSW = NA;
    // seed ("Start at the first low / high"): before the first swing, the lowest low and highest high so far. The first
    // HH takes that low as the swing before it (the first LL: that high), so a young chart (an IPO low) still starts
    // leg 1 there and its first pullback can be an HL instead of a break. Off: the Blueprint's swings (strategy runner)
    let early = 0;
    let fLow = NA, fLowBody = NA, fLowIdx = NA, fHigh = NA, fHighBody = NA, fHighIdx = NA;
    // line chart swings (inner): swings no close has passed yet, latest 50
    let lnRun = 0, lastPT = NA, lastPC = NA, lastPB = NA;
    let pv = [];
    // live patterns: a stack, outermost first
    const live = [],
      ended = [],
      hhs = [], // confirmed HHs (outer): { at: confirming bar, t: the HH's bar, p: its wick }
      ms = [], // market structure after each bar (outer): 1 last swing an HH, -1 an LL, 0 none yet
      // msEarly (user, 2026-12-08: the structure can turn before the high is confirmed; the HH itself only forms when
      // it is): as ms, but already 1 from a close above the level a new HH has to pass (the last LH, or the last HH), and
      // -1 from a close under the last HL / LL, until the next swing confirms
      msEarly = [],
      msLine = []; // the MS line (outer): its swing points in order, { i: the swing's bar, p: its wick }
    const end = (k, i) => {
      const p = live[k];
      p.end = i;
      p.lv = k;
      ended.push(p);
      live.splice(k, 1);
    };
    // reversals per direction: IHS (-1) and HS (1), on mirrored no-gap candles
    const rs = () => ({ sts: [], r: null, lockHead: null, prevS: -1, swings: new Set(), M: [], done: [] }),
      RS = { "-1": rs(), 1: rs() };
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
            pv.push({ t: i - 1, c: p.c, k: lnRun, qt: lastPT, qc: lastPC, qb: lastPB, xt: NA, xc: NA, b: lnRun === 1 ? Math.max(p.o, p.c) : Math.min(p.o, p.c), w: lnRun === 1 ? p.h : p.l });
            lastPT = i - 1;
            lastPC = p.c;
            lastPB = lnRun === 1 ? Math.max(p.o, p.c) : Math.min(p.o, p.c);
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
          // leg 3 has to close beyond H1's wick, as on the outer swings (opts.wick3; user, 2026-12-08: a one-candle
          // dip and a close just over H1's close is hardly a BM). Until then the swing waits
          if (o.wick3 && q.k * (c - q.w) <= 0) return true;
          // L1 holds beyond leg 1's start: by its close, or by its body (user, 2026-12-07, BRO weekly: L1 closed 3
          // cents under the start's close, its body above the start's body: a BM)
          if (!bF && !na(q.qc) && !na(q.xc) && (q.k * (q.xc - q.qc) > 0 || q.k * ((q.k === 1 ? Math.min(bars[q.xt].o, q.xc) : Math.max(bars[q.xt].o, q.xc)) - q.qb) > 0)) bF = { ...q };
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
          if (!msLine.length && !na(prevT)) msLine.push({ i: prevT, p: prevWick });
          if (cont) msLine.push({ i: midT, p: midWick });
          msLine.push({ i: toT, p: toWick });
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
          if (!msLine.length && !na(prevT)) msLine.push({ i: prevT, p: prevWick });
          if (cont) msLine.push({ i: midT, p: midWick });
          msLine.push({ i: toT, p: toWick });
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
      // too big: ignored (bars from H1 to this bar; user, 2026-12-07: max size is the pattern's size, a long leg 1
      // does not make it big)
      if (mk && o.maxBars > 0 && i - mk.h1 > o.maxBars) mk = null;
      if (mk) {
        const st = na(mk.st) ? mk.h1 : mk.st,
          sw = na(mk.sw) ? mk.h1w : mk.sw,
          lo = Math.min(sw, mk.h1w, mk.p100, mk.top),
          hi = Math.max(sw, mk.h1w, mk.p100, mk.top);
        // live patterns that do not fully contain the new one end; those that do stay as its parents
        for (let k = live.length - 1; k >= 0; k--) if (!(live[k].st <= st && live[k].lo <= lo && hi <= live[k].hi)) end(k, i);
        live.push({ ...mk, st, sw, lo, hi, live: true, at: i, end: null, lv: 0 });
      }
      // reversals, on this bar's no-gap candle (mirrored for the HS); a pattern appearing now can expire one
      const go = i > 0 ? bars[i - 1].c : b.o,
        gh = Math.max(b.h, go),
        gl = Math.min(b.l, go);
      RS[-1].M.push({ o: go, h: gh, l: gl, c });
      RS[1].M.push({ o: -go, h: -gl, l: -gh, c: -c });
      revStep(RS[-1], i, mk && mk.dir === 1 ? mk.p100 : -Infinity, o);
      revStep(RS[1], i, mk && mk.dir === -1 ? -mk.p100 : -Infinity, o);
      if (newSwing) early = 0;
      if (i >= o.from) {
        if (lastSwing === -1 && ((trend !== 1 && !na(lastLH) && c > lastLH) || (!na(lastHH) && c > lastHH))) early = 1;
        else if (lastSwing === 1 && ((trend !== -1 && !na(lastHL) && c < lastHL) || (!na(lastLL) && c < lastLL))) early = -1;
      }
      ms.push(lastSwing);
      msEarly.push(early || lastSwing);
    }
    live.forEach((q, k) => (q.lv = k));
    const revs = [],
      revDone = [];
    for (const k of [-1, 1]) {
      if (RS[k].r) revs.push(revOut(RS[k].r, k));
      for (const x of RS[k].done) revDone.push(revOut(x, k));
    }
    return { live, ended, revs, revDone, hhs, ms, msEarly, msLine };
  }

  return { run };
})();
if (typeof module !== "undefined") module.exports = PatternsEngine;
