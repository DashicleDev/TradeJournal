/* Fib engine: port of fib.pine (the Fib indicator: the current leg's -68 FC · -27 FC · 0 · 61.8 · 100 and the BOC).
   Outer: the market structure legs, the same leg rules as the Blueprint (js/engine.js), without phases: a run past
   the 0 that closed beyond it moves the fib on the first against-colour candle (Blueprint: phase 4 -> 1).
   Inner: the last leg between two turns of the close line (no BOC); the 61.8 is touched by a wick, as in outer.
   touched = the 61.8 was touched since the fib was set (Blueprint: phase 2): the FC lines show from then.
   Pure and deterministic, fed one candle at a time, no look-ahead; browser (global FibEngine) and Node (tests).
   Bars: {t (ms), o, h, l, c}. Keep in step with fib.pine: same names, same order. */
const FibEngine = (() => {
  const NA = NaN,
    na = x => x !== x,
    nz = (x, y) => (x !== x ? y : x);
  const DEFAULTS = { fib: 0.618, pcColor: true, inner: false, start: -Infinity };

  function fresh() {
    return {
      idx: -1, prev: null,
      lastHH: NA, lastHHBodyTop: NA, lastHHIdx: NA, lastLL: NA, lastLLBodyLow: NA, lastLLIdx: NA,
      lastSwing: 0, lastLH: NA, lastHL: NA, hhStreak: 0, llStreak: 0, trend: 0,
      runHigh: NA, runHighBodyTop: NA, runHighIdx: NA, runHighT: NA,
      runLow: NA, runLowBodyLow: NA, runLowIdx: NA, runLowT: NA,
      candHH: NA, candHHBodyTop: NA, candHHIdx: NA, candLL: NA, candLLBodyLow: NA, candLLIdx: NA,
      candHHBocT: NA, candLLBocT: NA, lastHHBocT: NA, lastLLBocT: NA,
      swLowBody: NA, swHighBody: NA, swLowBodyT: NA, swHighBodyT: NA,
      lastDir: 0, bearRunLow: NA, bullRunHigh: NA, bearRunLowT: NA, bullRunHighT: NA,
      ext: NA, base: NA, baseT: NA, baseBos: false, boc: NA, bocT: NA, refDir: 0, brkLvl: NA, prov: false,
      xExt: NA, touched: false,
      // inner
      lnRun: 0, turnC: NA, turnT: NA,
    };
  }

  // f_outer(): one bar
  function outer(s, b, closed, o) {
    const p = s.prev;
    const bar_index = ++s.idx;
    const open = b.o, high = b.h, low = b.l, close = b.c, time = b.t;
    let newSwing = 0;
    const prevClose = p ? p.c : NA;
    const isDown = o.pcColor ? close < prevClose : close < open;
    const isUp = o.pcColor ? close > prevClose : close > open;

    if (p && p.t >= o.start) {
      const pC = p.c, pO = p.o, pH = p.h, pL = p.l;
      if (s.lastDir === -1 && isUp) {
        s.swLowBody = pL <= low ? Math.min(pO, pC) : Math.min(open, close);
        s.swLowBodyT = pL <= low ? p.t : time;
      }
      if (s.lastDir === 1 && isDown) {
        s.swHighBody = pH >= high ? Math.max(pO, pC) : Math.max(open, close);
        s.swHighBodyT = pH >= high ? p.t : time;
      }
      if (na(s.lastHH) || pC > s.lastHH || (s.lastSwing !== 1 && s.trend !== 1 && !na(s.lastLH) && pC > s.lastLH))
        if (s.lastDir === 1 && isDown) {
          s.candHH = Math.max(pH, high);
          s.candHHIdx = pH >= high ? bar_index - 1 : bar_index;
          s.candHHBodyTop = nz(s.bullRunHigh, pC);
          s.candHHBocT = nz(s.bullRunHighT, p.t);
        }
      if (na(s.lastLL) || pC < s.lastLL || (s.lastSwing !== -1 && s.trend !== -1 && !na(s.lastHL) && pC < s.lastHL))
        if (s.lastDir === -1 && isUp) {
          s.candLL = Math.min(pL, low);
          s.candLLIdx = pL <= low ? bar_index - 1 : bar_index;
          s.candLLBodyLow = nz(s.bearRunLow, pC);
          s.candLLBocT = nz(s.bearRunLowT, p.t);
        }
      if (s.lastSwing === -1 && !na(s.lastLLIdx) && bar_index > s.lastLLIdx && na(s.candLL))
        if (na(s.runHigh) || high > s.runHigh) [s.runHigh, s.runHighBodyTop, s.runHighIdx, s.runHighT] = [high, Math.max(open, close), bar_index, time];
      if (s.lastSwing === 1 && !na(s.lastHHIdx) && bar_index > s.lastHHIdx && na(s.candHH))
        if (na(s.runLow) || low < s.runLow) [s.runLow, s.runLowBodyLow, s.runLowIdx, s.runLowT] = [low, Math.min(open, close), bar_index, time];

      if (!na(s.candHH)) {
        s.lastLH = NA;
        let baseNew, baseNewT, baseNewBos = false, brkNew = s.lastLL;
        if (s.lastSwing === 1 && !na(s.runLowIdx)) {
          s.lastHL = s.runLow;
          [baseNew, baseNewT, brkNew] = [s.runLowBodyLow, s.runLowT, s.runLow];
        } else {
          baseNewBos = s.lastSwing === -1 && !na(s.lastLLBodyLow);
          const useSw = !baseNewBos && !na(s.swLowBody) && s.swLowBody < s.candHH;
          [baseNew, baseNewT] = useSw ? [s.swLowBody, s.swLowBodyT] : [s.lastLLBodyLow, s.lastLLBocT];
        }
        s.hhStreak = s.lastSwing === 1 ? s.hhStreak + 1 : 1;
        s.llStreak = 0;
        if (s.hhStreak >= 2) s.trend = 1;
        [s.lastHH, s.lastHHIdx, s.lastHHBodyTop, s.lastHHBocT, s.lastSwing, s.candHH] = [s.candHH, s.candHHIdx, s.candHHBodyTop, s.candHHBocT, 1, NA];
        s.runLow = s.runLowBodyLow = s.runLowIdx = s.runLowT = NA;
        if (close <= open) [s.runLow, s.runLowBodyLow, s.runLowIdx, s.runLowT] = [low, Math.min(open, close), bar_index, time];
        [s.ext, s.boc, s.bocT, s.base, s.baseT, s.baseBos, s.brkLvl, s.refDir] = [s.lastHH, s.lastHHBodyTop, s.lastHHBocT, baseNew, baseNewT, baseNewBos, brkNew, 1];
        newSwing = 1;
      }
      if (!na(s.candLL)) {
        s.lastHL = NA;
        let baseNew, baseNewT, baseNewBos = false, brkNew = s.lastHH;
        if (s.lastSwing === -1 && !na(s.runHighIdx)) {
          s.lastLH = s.runHigh;
          [baseNew, baseNewT, brkNew] = [s.runHighBodyTop, s.runHighT, s.runHigh];
        } else {
          baseNewBos = s.lastSwing === 1 && !na(s.lastHHBodyTop);
          const useSw = !baseNewBos && !na(s.swHighBody) && s.swHighBody > s.candLL;
          [baseNew, baseNewT] = useSw ? [s.swHighBody, s.swHighBodyT] : [s.lastHHBodyTop, s.lastHHBocT];
        }
        s.llStreak = s.lastSwing === -1 ? s.llStreak + 1 : 1;
        s.hhStreak = 0;
        if (s.llStreak >= 2) s.trend = -1;
        [s.lastLL, s.lastLLIdx, s.lastLLBodyLow, s.lastLLBocT, s.lastSwing, s.candLL] = [s.candLL, s.candLLIdx, s.candLLBodyLow, s.candLLBocT, -1, NA];
        s.runHigh = s.runHighBodyTop = s.runHighIdx = s.runHighT = NA;
        if (close >= open) [s.runHigh, s.runHighBodyTop, s.runHighIdx, s.runHighT] = [high, Math.max(open, close), bar_index, time];
        [s.ext, s.boc, s.bocT, s.base, s.baseT, s.baseBos, s.brkLvl, s.refDir] = [s.lastLL, s.lastLLBodyLow, s.lastLLBocT, baseNew, baseNewT, baseNewBos, brkNew, -1];
        newSwing = 1;
      }
    }

    // provisional leg: a close beyond the structural low / high before the swing confirms
    let provNew = false;
    if (newSwing !== 0) {
      s.prov = false;
      s.xExt = NA;
      s.touched = false;
    } else if (closed && !s.prov && s.refDir !== 0 && !na(s.brkLvl) && !na(s.ext) && (s.refDir === 1 ? close < s.brkLvl : close > s.brkLvl)) {
      const pb = s.refDir === 1 ? s.lastHHBodyTop : s.lastLLBodyLow;
      if (!na(pb) && (s.refDir === 1 ? pb > low : pb < high)) {
        const od = s.refDir;
        s.base = pb;
        s.baseT = od === 1 ? s.lastHHBocT : s.lastLLBocT;
        s.baseBos = true;
        s.brkLvl = s.ext;
        s.ext = od === 1 ? low : high;
        if (od === 1) {
          s.boc = Math.min(nz(s.bearRunLow, close), close);
          s.bocT = close < nz(s.bearRunLow, close) ? time : nz(s.bearRunLowT, time);
        } else {
          s.boc = Math.max(nz(s.bullRunHigh, close), close);
          s.bocT = close > nz(s.bullRunHigh, close) ? time : nz(s.bullRunHighT, time);
        }
        s.refDir = -od;
        s.prov = true;
        provNew = true;
        s.xExt = NA;
        s.touched = false;
      }
    }
    const provRun = s.prov && !provNew && newSwing === 0 && s.refDir !== 0;
    if (provRun) {
      if (s.refDir === -1) {
        if (low < s.ext) s.ext = low;
      } else if (high > s.ext) s.ext = high;
    }

    // run past the 0: on the first against-colour candle the fib moves, if the run closed beyond the 0
    if (newSwing === 0 && !provNew && s.refDir !== 0 && !na(s.ext)) {
      const d = s.refDir;
      if ((d === 1 ? high > s.ext : low < s.ext) && (na(s.xExt) || (d === 1 ? high > s.xExt : low < s.xExt))) s.xExt = d === 1 ? high : low;
      if (d === 1 ? isDown : isUp) {
        const bocCand = d === 1 ? nz(s.bullRunHigh, prevClose) : nz(s.bearRunLow, prevClose),
          newBase = d === 1 ? s.swLowBody : s.swHighBody;
        if (!na(s.xExt) && (d === 1 ? bocCand > s.ext : bocCand < s.ext)) {
          s.ext = s.xExt;
          s.boc = bocCand;
          s.bocT = d === 1 ? nz(s.bullRunHighT, p.t) : nz(s.bearRunLowT, p.t);
          if (!na(newBase) && (d === 1 ? newBase < s.ext : newBase > s.ext)) {
            s.base = newBase;
            s.baseT = d === 1 ? s.swLowBodyT : s.swHighBodyT;
            s.baseBos = false;
          }
          s.touched = false;
        }
        s.xExt = NA;
      }
    }

    if (provRun && (s.refDir === -1 ? isDown && close < s.boc : isUp && close > s.boc)) {
      s.boc = close;
      s.bocT = time;
    }

    const lvl = s.refDir !== 0 && !na(s.ext) && !na(s.base) ? s.ext - s.refDir * o.fib * Math.abs(s.ext - s.base) : NA;
    if (!s.prov && !provNew && !na(lvl) && (s.refDir === 1 ? low <= lvl : high >= lvl)) s.touched = true;

    if (isDown) {
      if (na(s.bearRunLow) || close < s.bearRunLow) s.bearRunLowT = time;
      s.bearRunLow = na(s.bearRunLow) ? close : Math.min(s.bearRunLow, close);
      s.bullRunHigh = s.bullRunHighT = NA;
      s.lastDir = -1;
    } else if (isUp) {
      if (na(s.bullRunHigh) || close > s.bullRunHigh) s.bullRunHighT = time;
      s.bullRunHigh = na(s.bullRunHigh) ? close : Math.max(s.bullRunHigh, close);
      s.bearRunLow = s.bearRunLowT = NA;
      s.lastDir = 1;
    }
    s.prev = b;
    return { t: time, closed, dir: s.refDir, ext: s.ext, base: s.base, baseT: s.baseT, baseBos: s.baseBos, boc: s.boc, bocT: s.bocT, prov: s.prov, lvl, touched: s.touched };
  }

  // f_inner(): one bar
  function inner(s, b, closed, o) {
    const p = s.prev;
    ++s.idx;
    if (p && p.t >= o.start) {
      const dd = b.c > p.c ? 1 : b.c < p.c ? -1 : 0;
      if (dd !== 0) {
        if (s.lnRun !== 0 && dd !== s.lnRun) {
          s.base = s.turnC;
          s.baseT = s.turnT;
          s.ext = p.c;
          s.refDir = s.lnRun;
          s.turnC = p.c;
          s.turnT = p.t;
          s.touched = false;
        }
        s.lnRun = dd;
      }
    }
    const lvl = s.refDir !== 0 && !na(s.ext) && !na(s.base) ? s.ext - s.refDir * o.fib * Math.abs(s.ext - s.base) : NA;
    if (!na(lvl) && (s.refDir === 1 ? b.l <= lvl : b.h >= lvl)) s.touched = true; // a wick is a touch, also on the line chart
    s.prev = b;
    return { t: b.t, closed, dir: s.refDir, ext: s.ext, base: s.base, baseT: s.baseT, baseBos: false, boc: NA, bocT: NA, prov: false, lvl, touched: s.touched };
  }

  // create(opts) -> { step(bar, closed = true) }; a step with closed = false (the open bar) does not change the state
  function create(opts) {
    const o = { ...DEFAULTS, ...(opts || {}) },
      f = o.inner ? inner : outer;
    let s = fresh();
    return { step: (bar, closed = true) => (closed ? f(s, bar, true, o) : f({ ...s }, bar, false, o)) };
  }
  function run(bars, opts) {
    const e = create(opts),
      last = bars.length - 1;
    return bars.map((b, i) => e.step(b, !(opts && opts.lastOpen && i === last)));
  }
  return { DEFAULTS, create, run };
})();
if (typeof module !== "undefined" && module.exports) module.exports = FibEngine;
