/* Phase A (Invest) recogniser, basic version (user, 2026-12-06). Uses PatternsEngine (patterns.js).
 *   6M  - a BM whose FS (then 100) price touches
 *   3M / M - room to the next structure: not defined yet, not checked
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
    if (last && (last.n < n || last.end > Date.now())) out.pop();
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
  // the MS per timeframe now: { "12M": 1 | -1 | 0, ... }
  const msNow = m => Object.fromEntries(Object.entries(m).map(([tf, s]) => [tf, s.length && s[s.length - 1].to === Infinity ? s[s.length - 1].dir : 0]));
  // narrow periods down to the times the MS matches sel ({ "12M": 1 (bullish) | -1 (bearish) | 0 (any), ... }); a
  // period the MS cuts becomes several, the later ones keyed key#1, #2, ...
  function narrow(ps, m, sel) {
    const tfs = Object.keys(MS_TF).filter(tf => sel?.[tf]);
    if (!tfs.length) return ps;
    const out = [];
    for (const p of ps) {
      let segs = [[p.from, p.to, p.why]];
      for (const tf of tfs) {
        const ok = m[tf].filter(s => s.dir === sel[tf]);
        segs = segs.flatMap(([a, b, why]) => ok.map(s => [Math.max(a, s.from), Math.min(b, s.to), s.to < b ? `${tf} MS turned ${sel[tf] === 1 ? "bearish" : "bullish"}` : why])).filter(([a, b]) => a < b);
      }
      segs.sort((x, y) => x[0] - y[0]).forEach(([from, to, why], i) => out.push({ ...p, key: i ? `${p.key}#${i}` : p.key, from, to, why }));
    }
    return out.sort((a, b) => b.from - a.from);
  }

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
      const bm = { h1T: six[p.h1].t, seenT: endOf(p.at), fs: p.fs, p100: p.p100, boc: Math.max(six[p.topT].o, six[p.topT].c), pts };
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
      const boc = Math.max(six[p.topT].o, six[p.topT].c),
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
        bm = { pts, fs: p.fs, p100: p.p100, seenT: seen, boc, endT: bmEnd, bos: endWhy === "BOS" },
        start = six[p.st].t;
      if (!lvls.length) out.push({ key: `BM@${start}`, lvl: "BM", price: null, from: start, to: bmEnd, why: endWhy ? `6M BM ended (${endWhy})` : "", boc, seenK: p.at, six, bm });
      for (const lvl of lvls) {
        const price = lvl === "FS" ? p.fs : p.p100;
        let from = null,
          to = Infinity,
          why = "";
        for (const w of wk) {
          if (w.t < seen) continue;
          if (from == null) {
            if (w.l <= price) from = w.t;
          } else if (w.h >= boc) {
            (to = w.t), (why = "BOC touch");
            break;
          }
        }
        if (from == null || from >= bmEnd) continue;
        for (let k = p.at + 1; k < six.length; k++)
          if (endOf(k) > from && six[k].c < price) {
            if (endOf(k) < to) (to = endOf(k)), (why = `6M close under ${lvl}`);
            break;
          }
        if (bmEnd < to) (to = bmEnd), (why = `6M BM ended (${endWhy})`);
        out.push({ key: `${lvl}@${from}`, lvl, price, from, to, why, boc, seenK: p.at, six, bm });
      }
    }
    return out.sort((a, b) => b.from - a.from);
  }

  return { run, sixMonths, months, periods, ms, msNow, narrow };
})();
if (typeof module !== "undefined") module.exports = PhaseA;
