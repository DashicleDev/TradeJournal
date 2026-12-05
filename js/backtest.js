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
    H2: t => Math.floor(shifted(t) / (2 * H)),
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
  function simulate(h1, j0, dir, entry, stop, target, beLvl) {
    const risk = Math.abs(entry - stop);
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
      ind = card.ind || {},
      eOpts = { ...(opts.engine || {}), ...Object.fromEntries(["pcColor", "avgLen", "bodyMult", "distMult"].filter(k => ind[k] != null).map(k => [k, ind[k]])) },
      lookback = ind.lookback > 0 ? ind.lookback : card.lookback > 0 ? card.lookback : 0;
    if (!h1 || h1.length < 50) return { trades: [], skipped: { noData: 1 } };
    const tfs = [...new Set([...card.steps.map(s => s.tf), card.entry.tf])];
    const st = {};
    for (const tf of tfs) {
      const { bars, bucket } = tf === "H1" ? { bars: h1.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] })), bucket: h1.map((_, i) => i) } : resample(h1, tf);
      const e = PE.create(eOpts);
      // the first bucket is usually partial (data starts mid-week / mid-day): ignore its bars before the next bucket
      const first = tf === "H1" ? 0 : bucket.indexOf(1);
      const pre = [];
      if (tf === "W1" && data.w1) for (const r of data.w1) if (r[0] < bars[1].t - D) pre.push({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] });
      pre.forEach(b => e.step(b));
      st[tf] = { bars, bucket, e, first, last: null, part: null, pre };
    }
    const from = card.from ? Date.parse(card.from) : -Infinity,
      to = card.to ? Date.parse(card.to) + D : Infinity;
    const trades = [],
      skipped = { open: 0, noStop: 0, badStop: 0, filtered: 0, lowR: 0 };
    let busyUntil = -1; // index of the H1 bar where the open position ends (one position at a time)
    const fib = card.entry.trigger === "fib" ? { key: null, levels: [], done: false, o: null } : null;

    for (let i = 0; i < h1.length; i++) {
      const r = h1[i];
      if (fib && i > 0) fibBar(i, r); // limit orders on the fib as it stood at the previous H1 close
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
        if (s.justClosed) {
          const bar = { t: s.part.t, o: s.part.o, h: s.part.h, l: s.part.l, c: s.part.c };
          if (tf === "W1" && lookback) rolling(s, b, bar);
          else s.last = s.e.step(bar);
        }
      }
      if (fib) {
        fib.o = i + 1 < h1.length && st[card.entry.tf].part ? stateAt(st[card.entry.tf]) : null;
        continue;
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
      const x = simulate(h1, i + 1, dir, entry, stop, target, card.exit.be ? entry + dir * card.exit.be * Math.abs(entry - stop) : null);
      busyUntil = x.j;
      trades.push({ t: tEntry, dir, entry, stop, target, ...x, ctx: ctx.map(o => ({ phase: o.phase, dir: o.dir, structure: o.structure, trend: o.trend })) });
    }
    return { trades, skipped };

    // Fib model: the weekly indicator's levels decide every part of the trade. Levels of the fib at that moment:
    // boc, 61.8 (the engine's fib level), 100 (base body; none while it comes from a BOS), ext (0 = extreme wick), fc1 / fc2 (card.ind.fcA / fcB
    // percent past the extreme wick).
    // Entry: one trade per fib, a limit at the first of the chosen levels that price reaches, in the cycle direction;
    // levels price had already passed when the fib appeared get no order; a gap through a level fills at the open.
    // Phase filter: the weekly phase before the touching candle. Stop: sized so the target is exit.rr R ("rr"),
    // beyond a level plus buffer pips ("level") or fixed pips ("pips"). Target: a level, or exit.r R ("r").
    // Break-even: off, at exit.be R, or when price reaches a level (exit.beLevel) between entry and target.
    // Stop touched in the entry bar = loss (flagged when the target is touched too); a target in the entry bar is not counted.
    function fibLevels(o) {
      const I = card.ind || {},
        fc = p => o.ext + ((o.dir * p) / 100) * Math.abs(o.ext - o.base);
      // no 100 level while the base is the swing a BOS broke away from (the chart and the Pine draw none then)
      return { boc: o.boc, 61.8: o.lvl, 100: o.baseBos ? NaN : o.base, ext: o.ext, fc1: fc(I.fcA ?? 27), fc2: fc(I.fcB ?? 68) };
    }
    function fibBar(i, r) {
      const o = fib.o;
      if (!o || !o.dir || o.prov || Number.isNaN(o.ext) || Number.isNaN(o.base) || Number.isNaN(o.lvl)) return;
      const dir = o.dir,
        key = `${dir}|${o.ext}|${o.base}`;
      if (key !== fib.key) {
        const L = fibLevels(o);
        fib.key = key;
        fib.done = false;
        // only levels still ahead of price (below it for a long, above for a short)
        fib.levels = (card.entry.levels || [61.8, 100])
          .map(k => ({ k, v: L[k] }))
          .filter(x => Number.isFinite(x.v) && dir * (r[1] - x.v) > 0)
          .sort((a, b) => dir * (b.v - a.v));
      }
      if (fib.done || !fib.levels.length) return;
      const { k: level, v: lvl } = fib.levels[0];
      if (!(dir > 0 ? r[3] <= lvl : r[2] >= lvl)) return;
      fib.done = true;
      if (r[0] < from || r[0] >= to) return;
      const ph = (card.steps[0] && card.steps[0].phase) || [];
      if (ph.length && !ph.includes(o.phase)) return void skipped.filtered++;
      if (i < busyUntil) return void skipped.open++;
      const L = fibLevels(o),
        X = card.exit,
        S = card.stop || {},
        pip = pipOf(lvl),
        entry = dir > 0 ? Math.min(r[1], lvl) : Math.max(r[1], lvl);
      let target = X.target === "r" ? null : L[X.target || "fc1"],
        stop;
      if ((S.kind || "rr") === "rr") stop = Number.isFinite(target) ? entry - (target - entry) / (X.rr || 3) : NaN; // target - entry already carries the direction
      else if (S.kind === "pips") stop = entry - dir * (S.pips || 0) * pip;
      else stop = L[S.level || "100"] - dir * (S.buffer || 0) * pip;
      if (X.target === "r") target = entry + dir * (X.r || 2) * Math.abs(entry - stop);
      if (!Number.isFinite(stop)) return void skipped.noStop++;
      if (!Number.isFinite(target) || dir * (entry - stop) <= 0 || dir * (target - entry) <= 0) return void skipped.badStop++;
      const risk = Math.abs(entry - stop),
        reward = Math.abs(target - entry) / risk;
      if (X.minR > 0 && reward < X.minR) return void skipped.lowR++;
      const mode = X.beMode || (X.be != null ? "r" : "off");
      let beLvl = mode === "r" && X.be > 0 ? entry + dir * X.be * risk : mode === "level" ? L[X.beLevel || "boc"] : null;
      if (!Number.isFinite(beLvl) || dir * (beLvl - entry) <= 0 || dir * (target - beLvl) <= 0) beLvl = null;
      const ctx = [{ phase: o.phase, dir: o.dir, structure: o.structure, trend: o.trend }],
        fibAt = { level, l618: o.lvl, l100: L[100], boc: o.boc, ext: o.ext, fc1: L.fc1, fc2: L.fc2, beLvl, reward };
      if (dir > 0 ? r[3] <= stop : r[2] >= stop) {
        busyUntil = i + 1;
        trades.push({ t: r[0], dir, entry, stop, target, exitT: r[0], exit: stop, how: "sl", r: -1, amb: dir > 0 ? r[2] >= target : r[3] <= target, j: i + 1, ctx, ...fibAt });
        return;
      }
      const x = simulate(h1, i + 1, dir, entry, stop, target, beLvl);
      busyUntil = x.j;
      trades.push({ t: r[0], dir, entry, stop, target, ...x, ctx, ...fibAt });
    }

    // Phase lookback (card.lookback weeks): at every weekly close the weekly engine starts again, structure from
    // lookback weeks before the next week (like the indicator's "Start N weeks back" on a chart at that moment).
    // The weeks before the start only feed the average body. The new engine also evaluates the open week.
    function rolling(s, b, bar) {
      const weeks = s.pre.concat(s.bars.slice(1, b), [bar]), // bars[0] is the partial first week (skipped), bars[b] is this closing week
        n = weeks.length,
        e = PE.create({ ...eOpts, start: bar.t + 7 * D - lookback * 7 * D });
      let out = null;
      for (let k = Math.max(0, n - lookback - (eOpts.avgLen || 10) - 5); k < n; k++) out = e.step(weeks[k]);
      s.e = e;
      s.last = out;
    }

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
