/* Strategy runner for the Lab. Generic: a strategy is a card (steps on chosen timeframes, an entry trigger,
   a stop, an exit), built from blocks. No strategy lives in this file. Pure functions; browser global
   Backtest, and module.exports for Node tests.
   Candles: H1 rows [t, o, h, l, c] (oldest first); H4, D1 and W1 are built from H1 with New York 17:00
   day and week boundaries (like TradingView forex). Weekly history before the first H1 week comes from W1 rows.
   No look-ahead: a condition on a higher timeframe uses that timeframe's bar as it stands at the H1 close
   (the open bar evaluated like the indicator's live bar); a trigger fires on a closed bar of its timeframe;
   the entry is the open of the next H1 bar. */
const Backtest = (() => {
  const PE = typeof PhaseEngine !== "undefined" ? PhaseEngine : require("./engine.js");
  const H = 36e5,
    D = 24 * H;

  // ---- New York time (US DST: second Sunday of March to first Sunday of November, 2:00 local)
  const dstCache = new Map();
  function dst(y) {
    let r = dstCache.get(y);
    if (!r) {
      const sun = (m, n) => {
        const d = new Date(Date.UTC(y, m, 1)).getUTCDay();
        return Date.UTC(y, m, 1 + ((7 - d) % 7) + 7 * (n - 1));
      };
      r = [sun(2, 2) + 7 * H, sun(10, 1) + 6 * H]; // 2:00 EST = 7:00 UTC, 2:00 EDT = 6:00 UTC
      dstCache.set(y, r);
    }
    return r;
  }
  const nyOffset = t => {
    const [a, b] = dst(new Date(t).getUTCFullYear());
    return t >= a && t < b ? -4 * H : -5 * H;
  };
  // trading day: New York 17:00 to 17:00 (shifted so 17:00 NY = 00:00); weeks start Sunday 17:00 NY
  const shifted = t => t + nyOffset(t) + 7 * H;
  const KEY = {
    H1: t => Math.floor(t / H),
    H4: t => Math.floor(shifted(t) / (4 * H)),
    D1: t => Math.floor(shifted(t) / D),
    W1: t => Math.floor((Math.floor(shifted(t) / D) + 3) / 7), // day 0 = Thursday 1970-01-01, weeks from Monday (= Sunday 17:00 NY)
  };
  const TFS = ["H1", "H4", "D1", "W1"];

  // bars of tf built from H1 rows; bucket[i] = index of the tf bar that H1 row i belongs to
  function resample(h1, tf) {
    const key = KEY[tf],
      bars = [],
      bucket = new Int32Array(h1.length);
    let k0 = null;
    h1.forEach((r, i) => {
      const k = key(r[0]);
      if (k !== k0) {
        bars.push({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] });
        k0 = k;
      } else {
        const b = bars[bars.length - 1];
        if (r[2] > b.h) b.h = r[2];
        if (r[3] < b.l) b.l = r[3];
        b.c = r[4];
      }
      bucket[i] = bars.length - 1;
    });
    return { bars, bucket };
  }

  const pipOf = price => (price > 20 ? 0.01 : 0.0001);

  // ---- exit simulation for one position, on H1 bars from index j0 (the entry bar)
  // Same-bar ambiguity (stop and target, or stop and the break-even level, inside one H1 bar) is resolved
  // conservatively as the worse outcome and flagged: never silently assumed.
  function simulate(h1, j0, dir, entry, stop, target, beAt) {
    const risk = Math.abs(entry - stop),
      beLvl = beAt ? entry + dir * beAt * risk : null;
    let sl = stop,
      beOn = false,
      amb = false;
    for (let j = j0; j < h1.length; j++) {
      const [t, , hi, lo] = h1[j];
      const hitSL = dir > 0 ? lo <= sl : hi >= sl,
        hitTP = dir > 0 ? hi >= target : lo <= target,
        hitBE = beLvl != null && !beOn && (dir > 0 ? hi >= beLvl : lo <= beLvl);
      if (hitSL) {
        if (hitTP || (hitBE && !beOn)) amb = true;
        return { exitT: t, exit: sl, how: beOn ? "be" : "sl", r: beOn ? 0 : -1, amb, j };
      }
      if (hitTP) return { exitT: t, exit: target, how: "tp", r: Math.abs(target - entry) / risk, amb, j };
      if (hitBE) {
        beOn = true; // active from the next bar
        sl = entry;
      }
    }
    const last = h1[h1.length - 1];
    return { exitT: null, exit: last[4], how: "open", r: (dir * (last[4] - entry)) / risk, amb, j: h1.length };
  }

  // ---- blocks: conditions on a step's timeframe state (engine output) for a trade direction
  const COND = {
    phase: (o, v) => !v || !v.length || v.includes(o.phase),
    structure: (o, v, dir) => v !== "with" || o.structure === dir,
    trend: (o, v, dir) => v !== "with" || o.trend === dir,
  };
  // entry triggers on a closed bar of the entry timeframe: return the direction (1 / -1) or 0
  const TRIGGER = {
    swing: o => o.swing, // a new HH (1) / LL (-1) confirmed by the market structure rules
  };
  // stop placement: price, or null when no valid stop exists
  const STOP = {
    structure: (o, dir, entry, s) => (Number.isNaN(o.brkLvl) ? null : o.brkLvl - dir * (s.buffer || 0) * pipOf(entry)),
    pips: (o, dir, entry, s) => entry - dir * (s.pips || 0) * pipOf(entry),
  };

  // run one card on one pair. data = { h1: rows, w1: rows }. Returns { trades, skipped }
  function run(card, data, opts = {}) {
    const h1 = data.h1,
      eOpts = { ...(opts.engine || {}) };
    if (!h1 || h1.length < 50) return { trades: [], skipped: { noData: 1 } };
    const tfs = [...new Set([...card.steps.map(s => s.tf), card.entry.tf])];
    const st = {};
    for (const tf of tfs) {
      const { bars, bucket } = tf === "H1" ? { bars: h1.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] })), bucket: h1.map((_, i) => i) } : resample(h1, tf);
      const e = PE.create(eOpts);
      // the first bucket is usually partial (data starts mid-week / mid-day): ignore its bars before the next bucket
      const first = tf === "H1" ? 0 : bucket.indexOf(1);
      if (tf === "W1" && data.w1) for (const r of data.w1) if (r[0] < bars[1].t - D) e.step({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] });
      st[tf] = { bars, bucket, e, first, last: null, part: null };
    }
    const from = card.from ? Date.parse(card.from) : -Infinity,
      to = card.to ? Date.parse(card.to) + D : Infinity;
    const trades = [],
      skipped = { open: 0, noStop: 0, badStop: 0, filtered: 0 };
    let busyUntil = -1; // index of the H1 bar where the open position ends (one position at a time)

    for (let i = 0; i < h1.length; i++) {
      const r = h1[i];
      // advance every timeframe with this H1 bar
      for (const tf of tfs) {
        const s = st[tf];
        if (i < s.first) continue;
        const b = s.bucket[i];
        s.part = s.part && s.part.b === b ? s.part : { b, t: s.bars[b].t, o: r[1], h: r[2], l: r[3], c: r[4] };
        if (r[2] > s.part.h) s.part.h = r[2];
        if (r[3] < s.part.l) s.part.l = r[3];
        s.part.c = r[4];
        s.justClosed = i + 1 < h1.length && s.bucket[i + 1] !== b;
        if (s.justClosed) s.last = s.e.step({ t: s.part.t, o: s.part.o, h: s.part.h, l: s.part.l, c: s.part.c });
      }
      const en = st[card.entry.tf];
      if (!en.justClosed || !en.last || i + 1 >= h1.length) continue;
      let dir = TRIGGER[card.entry.trigger] ? TRIGGER[card.entry.trigger](en.last) : 0;
      if (!dir) continue;
      const tEntry = h1[i + 1][0];
      if (tEntry < from || tEntry >= to) continue;
      // direction rule
      const s0 = card.steps[0] ? stateAt(st[card.steps[0].tf]) : null;
      const want = card.side === "long" ? 1 : card.side === "short" ? -1 : card.side === "phase" ? s0 && s0.dir : card.side === "against" ? s0 && -s0.dir : dir;
      if (!want || want !== dir) {
        skipped.filtered++;
        continue;
      }
      // conditions of every step, at this moment
      const ctx = card.steps.map(s => stateAt(st[s.tf]));
      if (ctx.some(o => !o) || !card.steps.every((s, k) => Object.keys(COND).every(c => COND[c](ctx[k], s[c], dir)))) {
        skipped.filtered++;
        continue;
      }
      if (i < busyUntil) {
        skipped.open++;
        continue;
      }
      const entry = h1[i + 1][1];
      const stop = STOP[card.stop.kind](en.last, dir, entry, card.stop);
      if (stop == null) {
        skipped.noStop++;
        continue;
      }
      if (dir * (entry - stop) <= 0) {
        skipped.badStop++;
        continue;
      }
      const target = entry + dir * card.exit.r * Math.abs(entry - stop);
      const x = simulate(h1, i + 1, dir, entry, stop, target, card.exit.be);
      busyUntil = x.j;
      trades.push({ t: tEntry, dir, entry, stop, target, ...x, ctx: ctx.map(o => ({ phase: o.phase, dir: o.dir, structure: o.structure, trend: o.trend })) });
    }
    return { trades, skipped };

    // a timeframe's state now: its last closed bar if that closed on this H1 bar, else the open bar evaluated live
    function stateAt(s) {
      if (s.justClosed || !s.part) return s.last;
      return s.e.step({ t: s.part.t, o: s.part.o, h: s.part.h, l: s.part.l, c: s.part.c }, false);
    }
  }

  function summary(trades) {
    const done = trades.filter(t => t.how !== "open");
    const wins = done.filter(t => t.r > 0).length,
      losses = done.filter(t => t.r < 0).length;
    let cum = 0,
      peak = 0,
      dd = 0;
    const curve = done
      .slice()
      .sort((a, b) => a.exitT - b.exitT)
      .map(t => {
        cum += t.r;
        peak = Math.max(peak, cum);
        dd = Math.max(dd, peak - cum);
        return [t.exitT, cum];
      });
    return {
      n: done.length,
      wins,
      losses,
      be: done.length - wins - losses,
      open: trades.length - done.length,
      amb: done.filter(t => t.amb).length,
      winRate: done.length ? wins / done.length : NaN,
      totalR: cum,
      avgR: done.length ? cum / done.length : NaN,
      maxDD: dd,
      curve,
    };
  }

  return { TFS, KEY, nyOffset, resample, simulate, run, summary, COND, TRIGGER, STOP, pipOf };
})();
if (typeof module !== "undefined" && module.exports) module.exports = Backtest;
