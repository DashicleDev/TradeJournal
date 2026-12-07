/* Phase A (Invest) recogniser, basic version (user, 2026-12-06). Uses PatternsEngine (patterns.js).
 *   6M  - a BM whose FS (then 100) price touches
 *   3M / M - room: the closest structure against us in the last N legs not tapped (room(), a filter; run() skips it)
 *   W   - a BM or an IHS appears (inner or outer swings) while Phase A is open
 * Phase A opens at the first weekly touch of the 6M FS. A 6M close below the FS closes it until the 100 is touched (then
 * it opens again). It closes for good on a 6M close below the 100, a weekly touch of the BOC (body top of the BM's H2
 * candle), or when the 6M BM ends (its BOS, or the next HH replacing it).
 *
 * run(weekly, monthly, { six: "outer" | "inner" }) -> { six, windows, signals }
 *   weekly / monthly: [{ t, o, h, l, c }] (t in ms). 6M candles = Jan-Jun / Jul-Dec from the monthly; the running one is
 *   left out. windows: [{ bm: { h1T, seenT, fs, p100, boc }, lvl: "FS" | "100", from, to (Infinity = open), why, hits }],
 *   signals: [{ t, what: "BM" | "IHS", mode: "outer" | "inner", ... }], hits = the signals inside a window.
 */
const PhaseA = (() => {
  const PE = typeof PatternsEngine !== "undefined" ? PatternsEngine : require("./patterns.js");

  // candles of n months from the monthly (12: years, 6: Jan-Jun / Jul-Dec, 3: quarters, 1: months), each with its end
  // time; the running one is left out (fewer than n months, or its last month not over yet)
  function months(mo, n) {
    const out = [],
      at = m => Date.UTC(Math.floor(m / 12), m % 12, 1);
    for (const b of mo) {
      const d = new Date(b.t),
        key = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / n),
        last = out[out.length - 1];
      if (last && last.key === key) (last.h = Math.max(last.h, b.h)), (last.l = Math.min(last.l, b.l)), (last.c = b.c), last.n++;
      else out.push({ key, t: at(key * n), end: at((key + 1) * n), o: b.o, h: b.h, l: b.l, c: b.c, n: 1 });
    }
    const last = out[out.length - 1];
    if (last && (last.n < n || last.end > Date.now())) out.live = out.pop(); // the running one, for whoever needs it
    return out;
  }
  const sixMonths = mo => months(mo, 6);
  // closed weekly candles with their end: Friday's close (Yahoo's week starts Monday 00:00 exchange time, so ~4.75 days
  // later is past the US and Euronext Friday close); the running week is left out
  const weeks = wk => wk.map(b => ({ ...b, end: b.t + 4.75 * 864e5 })).filter(b => b.end <= Date.now());

  // Market structure (user, 2026-12-06): bullish after a confirmed HH, bearish after a confirmed LL (outer swings,
  // closed candles), so it turns against only after a close past the swing and a BoS. Per timeframe, as spans in time:
  // ms(weekly, monthly) -> { "12M" | "6M" | "3M" | "M" | "W": [{ dir (1 | -1), from, to (Infinity = now) }] }
  const MS_TF = { "12M": mo => months(mo, 12), "6M": mo => months(mo, 6), "3M": mo => months(mo, 3), M: mo => months(mo, 1), W: (mo, wk) => weeks(wk) };
  function ms(wk, mo) {
    const out = {};
    for (const [tf, get] of Object.entries(MS_TF)) {
      const bars = get(mo, wk),
        dirs = PE.run(bars).ms,
        spans = (out[tf] = []);
      bars.forEach((b, i) => {
        const cur = spans[spans.length - 1];
        if (!dirs[i] || cur?.dir === dirs[i]) return;
        if (cur) cur.to = b.end;
        spans.push({ dir: dirs[i], from: b.end, to: Infinity });
      });
    }
    return out;
  }
  // Room (user, 2026-12-06), checked on 3M and M, for a long: trace the legs back from now and mark every structure
  // against us (a swing point above where the current leg up starts: the lowest close since the last swing low, so a
  // structure price is trading into still counts); the closest one counts (the counter structure, CS). Room = that CS has not
  // been tapped. legs: how many legs back to look. Legs and swing points from the line chart (closes; the structure is
  // the swing candle's body close), so a one-candle pause in a leg is a structure too. Tapped: price reached the level again (a wick
  // counts) after a close under it on this timeframe (a structure can only be retested after a close beyond it). Room is back after a tap once price
  // trades lower than its low before the tap (a new action). No structure above in those legs: room.
  // counter(bars, legs) -> per closed candle { cs: { p, t (its candle's time), tapped } | null, room: true | false }
  // live: the running candle, if any: its wick taps (no close needed), the CS still comes from the closed ones; its
  // result is out.live
  // subs: the weekly candles inside each candle (subs[i], subs.live), so a tap and a new low in one candle go in their
  // real order; without them the candle itself
  function counter(bars, legs, live, subs) {
    // a tapped CS gets its room back on a new low under its low before the tap
    const step = (q, s) => {
      if (q.tapped && s.l < q.low) q.tapped = false;
      q.low = Math.min(q.low, s.l);
      if (!q.tapped && s.h >= q.p) q.tapped = true;
    };
    const pv = [],
      out = [];
    let run = 0,
      ref = Infinity, // the current move's lowest point: the lowest close since the last swing high
      refK = -1; // its candle
    // traced back from that low: only the structures before it (a bounce after it is the current move, not a leg back)
    const pick = () =>
      pv
        .filter(q => q.k < refK && q.away)
        .slice(-legs)
        .filter(q => q.p > ref)
        .reduce((m, q) => (!m || q.p < m.p ? q : m), null);
    bars.forEach((b, i) => {
      const p = bars[i - 1],
        dd = p ? Math.sign(b.c - p.c) : 0;
      if (dd) {
        if (run && dd !== run) {
          pv.push({ p: p.c, t: p.t, k: i - 1, bot: Math.min(p.o, p.c), away: false, tapped: false });
          // a swing high starts a new move down: its low is traced from here (user, 2026-12-07: a pullback from the
          // top has that top as its CS, not the structures before the older swing low)
          if (run === 1) (ref = Infinity), (refK = -1);
          else (ref = p.c), (refK = i - 1);
        }
        run = dd;
      }
      if (b.c < ref) (ref = b.c), (refK = i);
      // tapped: no room until price trades lower than its low before the tap (a new action), then the room is back
      for (const q of pv) {
        if (q.away) for (const s of subs?.[i]?.length ? subs[i] : [b]) step(q, s);
        // a close fully under its candle's body (open and close; a wick doesn't count): from then on it is a structure,
        // and retests count from the next candle
        else if (b.c < q.bot) (q.away = true), (q.low = b.l);
      }
      const cs = pick();
      out.push({ cs: cs && { p: cs.p, t: cs.t, tapped: cs.tapped }, room: !cs || !cs.tapped });
    });
    if (live && bars.length) {
      const cs = pick(),
        q = cs && { ...cs };
      if (q?.away) for (const s of subs?.live?.length ? subs.live : [live]) step(q, s);
      const tapped = !!q?.tapped;
      out.live = { cs: cs && { p: cs.p, t: cs.t, tapped }, room: !cs || !tapped };
    }
    return out;
  }
  const ROOM_TF = { "3M": MS_TF["3M"], M: MS_TF.M };
  // room(weekly, monthly, legs) -> { "3M" | "M": { spans: [{ dir (1 room, -1 none), from, to }], now: counter's last } }
  function room(wk, mo, legs) {
    const out = {};
    for (const [tf, get] of Object.entries(ROOM_TF)) {
      const bars = get(mo, wk),
        // the weekly candles inside each candle (the running week too), in one pass
        subs = bars.map(() => []);
      let j = 0;
      bars.forEach((b, i) => {
        while (j < wk.length && wk[j].t < b.t) j++;
        while (j < wk.length && wk[j].t < b.end) subs[i].push(wk[j++]);
      });
      subs.live = bars.live ? wk.filter(w => w.t >= bars.live.t) : [];
      const cs = counter(bars, legs, bars.live, subs),
        spans = [];
      const put = (dir, t) => {
        const cur = spans[spans.length - 1];
        if (cur?.dir === dir) return;
        if (cur) cur.to = t;
        spans.push({ dir, from: t, to: Infinity });
      };
      bars.forEach((b, i) => put(cs[i].room ? 1 : -1, b.end));
      // the running candle (a tap in it counts now): from its start
      if (cs.live) put(cs.live.room ? 1 : -1, bars.live.t);
      // the CS over time: from each candle's end (the running one: its start), the end of the CS's candle (null: none)
      const endT = new Map(bars.map(b => [b.t, b.end])),
        csAt = bars.map((b, i) => ({ t: b.end, end: cs[i].cs ? endT.get(cs[i].cs.t) : null }));
      if (cs.live) csAt.push({ t: bars.live.t, end: cs.live.cs ? endT.get(cs.live.cs.t) : null });
      out[tf] = { spans, csAt, now: cs.live || cs[cs.length - 1] || null };
    }
    return out;
  }
  // Weekly patterns (user, 2026-12-07; Phase A's weekly step), inner and outer swings alike: a BM while it is live
  // (from the week it appears until it ends), an IHS while it is live (from the first break until it completes or is
  // invalidated). It has to form at the zone (user, 2026-12-07): its low (BM: L1, IHS: the head) in the period, which
  // narrow checks through `low`. weekly(weekly, kinds ["BM", "IHS"]) -> [{ dir: 1, from, to (Infinity = now), low (its
  // low week's start) }], by from
  function weekly(wk, kinds) {
    const bars = weeks(wk),
      at = k => (k == null ? Infinity : bars[k].end),
      out = [];
    for (const inner of [false, true]) {
      const r = PE.run(bars, { inner });
      if (kinds.includes("BM")) for (const p of [...r.live, ...r.ended]) if (p.dir === 1) out.push({ dir: 1, from: at(p.at), to: at(p.end), low: bars[p.l1].t, k: p.at });
      if (kinds.includes("IHS")) for (const x of [...r.revs, ...r.revDone]) if (x.k === -1) out.push({ dir: 1, from: at(x.at), to: at(x.end), low: bars[x.headT].t, k: x.at });
    }
    // first after the low (user, 2026-12-07): no other pattern (of these kinds) appeared between the lowest point and
    // this one. blk: the latest week, up to the pattern before this one, with a low at or under every low since: a period
    // starting after blk has its lowest point after that pattern, so this one is the first. null: none before it
    out.sort((a, b) => a.k - b.k);
    for (const s of out) {
      const pk = out.filter(q => q.k < s.k).reduce((m, q) => Math.max(m, q.k), -1);
      s.blk = null;
      if (pk < 0) continue;
      let lo = Infinity;
      for (let j = pk + 1; j <= s.k; j++) lo = Math.min(lo, bars[j].l);
      for (let j = pk; j >= 0; j--)
        if (bars[j].l <= lo) {
          s.blk = bars[j].t;
          break;
        }
    }
    return out.filter(s => s.from < s.to).map(({ k, ...s }) => s);
  }
  // with room on (user, 2026-12-07): a weekly pattern counts only when its low formed after the CS, the CS as it stood
  // when the pattern appeared. ws: weekly()'s spans; rooms: room()[tf] of the timeframes on -> the spans that pass
  const csEnd = (r, t) => {
    let e = null;
    for (const c of r.csAt) if (c.t <= t) e = c.end;
    return e;
  };
  const afterCS = (ws, rooms) => ws.filter(s => rooms.every(r => !(s.low < csEnd(r, s.from))));
  // the MS per timeframe now: { "12M": 1 | -1 | 0, ... }
  const msNow = m => Object.fromEntries(Object.entries(m).map(([tf, s]) => [tf, s.length && s[s.length - 1].to === Infinity ? s[s.length - 1].dir : 0]));
  // narrow periods down to the times the MS matches sel ({ "12M": 1 (bullish) | -1 (bearish) | 0 (any), ... }); a
  // period the MS cuts becomes several, the later ones keyed key#1, #2, ...
  // (any spans { dir, from, to } per key work: whyOf(key, dir) names the cut, room's spans too; a span with `low` counts
  // only for a period starting at or before it, one with `blk` only for a period starting after it; overlapping spans
  // are merged). A cut period keeps its first from as start.
  const msWhy = (tf, d) => `${tf} MS turned ${d === 1 ? "bearish" : "bullish"}`;
  function narrow(ps, m, sel, whyOf = msWhy) {
    const tfs = Object.keys(m).filter(tf => sel?.[tf]);
    if (!tfs.length) return ps;
    const out = [];
    for (const p of ps) {
      let segs = [[p.from, p.to, p.why]];
      for (const tf of tfs) {
        const ok = [];
        for (const s of m[tf].filter(s => s.dir === sel[tf] && !(s.low < (p.start ?? p.from)) && !(s.blk >= (p.start ?? p.from))).sort((a, b) => a.from - b.from)) {
          const cur = ok[ok.length - 1];
          if (cur && s.from <= cur.to) cur.to = Math.max(cur.to, s.to);
          else ok.push({ from: s.from, to: s.to });
        }
        segs = segs.flatMap(([a, b, why]) => ok.map(s => [Math.max(a, s.from), Math.min(b, s.to), s.to < b ? whyOf(tf, sel[tf]) : why])).filter(([a, b]) => a < b);
      }
      segs.sort((x, y) => x[0] - y[0]).forEach(([from, to, why], i) => out.push({ ...p, key: i ? `${p.key}#${i}` : p.key, start: p.start ?? p.from, from, to, why }));
    }
    return out.sort((a, b) => b.from - a.from);
  }

  // BOC (user, 2026-12-06): the body top of the BM's top candle, its open taken as the close of the candle before it
  // (before a potential gap), as the No gaps chart draws it
  const bocOf = (bars, k) => Math.max(k > 0 ? bars[k - 1].c : bars[k].o, bars[k].c);

  function signals(wk) {
    const sig = [];
    for (const inner of [false, true]) {
      const r = PE.run(wk, { inner }),
        mode = inner ? "inner" : "outer";
      for (const p of [...r.live, ...r.ended]) if (p.dir === 1) sig.push({ t: wk[p.at].t, what: "BM", mode, fs: p.fs, p100: p.p100 });
      for (const x of [...r.revs, ...r.revDone]) if (x.k === -1) sig.push({ t: wk[x.at].t, what: "IHS", mode, head: x.head, zones: x.zones.length });
    }
    return sig.sort((a, b) => a.t - b.t);
  }

  function run(wk, mo, opts) {
    const o = { six: "outer", ...(opts || {}) };
    const six = sixMonths(mo),
      sig = signals(wk);
    const endOf = k => six[k].end;
    const windows = [];
    const r = PE.run(six, { inner: o.six === "inner" });
    for (const p of [...r.live, ...r.ended]) {
      if (p.dir !== 1) continue;
      // pts: the BM's leg on the 6M candles: start (low), H1 (high), L1 (100), top (high), as [6M candle time, price]
      const pts = [[p.st, p.sw], [p.h1, p.h1w], [p.l1, p.p100], [p.topT, p.top]].map(([k, v]) => [six[k].t, v]);
      const bm = { h1T: six[p.h1].t, seenT: endOf(p.at), fs: p.fs, p100: p.p100, boc: bocOf(six, p.topT), pts };
      let state = "wait", // wait (for the FS) -> fs -> wait100 -> at100 -> done
        open = null;
      const stop = (t, why) => {
        if (open) windows.push({ bm, ...open, to: t, why, hits: sig.filter(s => s.t >= open.from && s.t < t) });
        open = null;
      };
      for (let k = p.at + 1; k <= six.length && state !== "done"; k++) {
        const t0 = k < six.length ? six[k].t : endOf(six.length - 1),
          t1 = k < six.length ? endOf(k) : Infinity;
        for (const w of wk) {
          if (w.t < t0 || w.t >= t1 || state === "done") continue;
          if ((state === "fs" || state === "at100") && w.h >= bm.boc) {
            state = "done";
            stop(w.t, "BOC touched");
          } else if (state === "wait" && w.l <= bm.fs) (state = "fs"), (open = { lvl: "FS", from: w.t });
          else if (state === "wait100" && w.l <= bm.p100) (state = "at100"), (open = { lvl: "100", from: w.t });
        }
        if (k === six.length || state === "done") break; // the running 6M candle has no close yet
        const c = six[k].c;
        if (c < bm.p100) (state = "done"), stop(t1, "6M close below the 100");
        else if (state === "fs" && c < bm.fs) (state = "wait100"), stop(t1, "6M close below the FS");
        if (p.end === k && state !== "done") (state = "done"), stop(t1, "6M BM ended");
      }
      if (open) stop(Infinity, "open");
    }
    windows.sort((a, b) => a.from - b.from);
    return { six, windows, signals: sig };
  }

  // Periods marked out by the 6M filters (user, 2026-12-06); every filter narrows the period down.
  //   BM: each 6M BM (closed 6M candles) from leg 1 to leg 5: its start until it ends (its BOS, the next HH replacing
  //   it, or the next BM forming from its top; the end of that 6M candle), open while it is live.
  //   + a variant (FS, 100), each on its own: within the BM, from the first weekly touch of that level after the BM is
  //   seen, until a 6M close under the level or a weekly touch of the BOC (body top of the BM's top 6M candle; after the
  //   touch only, the top is still forming before it), or the BM's end.
  // periods(weekly, monthly, { inner, lvls: [] (BM) | ["FS", "100"] }) -> [{ key, lvl, price, from, to, why, boc, seenK, six, bm }],
  // newest first; to = Infinity: valid now
  function periods(wk, mo, { inner = false, lvls = [] } = {}) {
    const six = sixMonths(mo),
      r = PE.run(six, { inner }),
      endOf = k => six[k].end,
      out = [];
    for (const p of [...r.live, ...r.ended]) {
      if (p.dir !== 1) continue;
      const boc = bocOf(six, p.topT),
        seen = endOf(p.at),
        // the BM ends (the user's rule, not the engine's): at the close of the first 6M candle after it that closes
        // below L1 (BOS), of the one that confirms a new HH after its top, or of the one where the next BM forms from
        // its top (that BM's H1 is this top: the same leg under a new name)
        bos = six.findIndex((b, k) => k > p.at && b.c < p.brk),
        hh = r.hhs.find(h => h.t > p.topT && h.at > p.at),
        next = [...r.live, ...r.ended].filter(q => q.dir === 1 && q.h1 === p.topT && q.at > p.at).sort((a, b) => a.at - b.at)[0],
        endK = Math.min(bos < 0 ? Infinity : bos, hh ? hh.at : Infinity, next ? next.at : Infinity),
        bmEnd = endK === Infinity ? Infinity : endOf(endK),
        endWhy = endK === Infinity ? "" : endK === bos ? "BOS" : next && endK === next.at ? "next BM" : "new HH",
        // bm: what the chart draws (swing points as [6M candle time, price]: start, H1, L1, top)
        pts = [[p.st, p.sw], [p.h1, p.h1w], [p.l1, p.p100], [p.topT, p.top]].map(([k, v]) => [six[k].t, v]),
        // a structure can only be retested after a close beyond it on its own timeframe: the BOC after a 6M close
        // under it (after its top candle). Before that close there is no correction yet, so no BOC (user, 2026-12-07)
        kUnder = six.findIndex((b, k) => k > p.topT && b.c < boc),
        retest = kUnder < 0 ? Infinity : endOf(kUnder),
        bm = { pts, fs: p.fs, p100: p.p100, seenT: seen, boc, bocT: retest, endT: bmEnd, bos: endWhy === "BOS" },
        start = six[p.st].t;
      if (!lvls.length) out.push({ key: `BM@${start}`, lvl: "BM", price: null, from: start, to: bmEnd, why: endWhy ? `6M BM ended (${endWhy})` : "", boc, seenK: p.at, six, bm });
      // the 6M candles with the running one, for a top made in it
      const S = six.live ? [...six, six.live] : six,
        l1T = six[p.l1].t;
      for (const lvl of lvls) {
        const price = lvl === "FS" ? p.fs : p.p100;
        // one period per pullback to the level: from a weekly touch, with the top as it stood then (below); a weekly close above that top ends it (user, 2026-12-07: the pullback is over, leg 3 goes
        // on), and the next touch starts another
        let i = wk.findIndex(w => w.t >= seen);
        while (i >= 0 && i < wk.length) {
          const t0 = wk.findIndex((w, j) => j >= i && w.l <= price);
          if (t0 < 0) break;
          const from = wk[t0].t;
          if (from >= bmEnd) break;
          let top = -Infinity,
            topW = null;
          // the top is a 6M body close (user, 2026-12-07), as a structure is: the highest close of the 6M candles since
          // L1 closed by the touch (none yet: the highest weekly close)
          let kTop = -1;
          for (let k = p.l1; k < six.length && endOf(k) <= from; k++) if (kTop < 0 || six[k].c > six[kTop].c) kTop = k;
          if (kTop >= 0) (top = six[kTop].c), (topW = { t: endOf(kTop) - 7 * 864e5 }); // its last week: where it closed
          else {
            for (let j = 0; j <= t0; j++) if (wk[j].t >= l1T - 7 * 864e5 && wk[j].c > top) (top = wk[j].c), (topW = wk[j]);
            kTop = Math.max(p.l1, S.findLastIndex(b => b.t <= topW.t + 3 * 864e5));
          }
          const bocK = bocOf(S, kTop),
            // the BOC can only be retested after a 6M close under it after its top candle (the correction began)
            kU = six.findIndex((b, k) => k > kTop && b.c < bocK),
            bocT = kU < 0 ? Infinity : endOf(kU);
          let to = Infinity,
            why = "",
            next = -1;
          for (let j = t0; j < wk.length; j++) {
            const w = wk[j];
            // an FS period is a 100 one as soon as price touches the 100 (user, 2026-12-07); the next FS one waits
            // for a new high
            if (lvl === "FS" && w.l <= p.p100) {
              (to = w.t), (why = "100 touch"), (next = wk.findIndex((x, k) => k > j && x.c > top));
              break;
            }
            if (j === t0) continue;
            if (w.t >= bocT && w.h >= bocK) {
              (to = w.t), (why = "BOC touch");
              break;
            }
            if (w.c > top) {
              (to = w.t), (why = "new high"), (next = j);
              break;
            }
          }
          for (let k = p.at + 1; k < six.length; k++)
            if (endOf(k) > from && six[k].c < price) {
              if (endOf(k) < to) (to = endOf(k)), (why = `6M close under ${lvl}`), (next = -1);
              break;
            }
          if (bmEnd < to) (to = bmEnd), (why = `6M BM ended (${endWhy})`), (next = -1);
          // the chart draws the BM whole (its own top); the BOC starts at this period's top candle
          const seg = { ...bm, boc: bocK, bocT, bocAt: S[kTop].t, topP: top, topW: topW.t };
          if (to > from) out.push({ key: `${lvl}@${from}`, lvl, price, from, to, why, boc: bocK, seenK: p.at, six, bm: seg });
          i = next;
        }
      }
    }
    return out.sort((a, b) => b.from - a.from);
  }

  return { run, sixMonths, months, periods, ms, msNow, narrow, counter, room, weekly, afterCS };
})();
if (typeof module !== "undefined") module.exports = PhaseA;
