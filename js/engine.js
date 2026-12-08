/* Blueprint engine (weekly phases): port of f_core() in blueprint.pine (Pine v6).
   Pure and deterministic, fed one candle at a time, no look-ahead. Runs in the browser
   (global PhaseEngine) and in Node (module.exports) for tests.
   Bars: {t (ms), o, h, l, c}. Pine's na is NaN here: comparisons with NaN are false, as in Pine.
   Keep this file in step with the Pine file: same names, same order, one block per Pine block. */
const PhaseEngine = (() => {
  const RULES = "2026-12-05h"; // rules version of the Pine file this port matches
  const NA = NaN,
    na = x => x !== x,
    nz = (x, y) => (x !== x ? y : x);
  const DEFAULTS = {
    fib: 0.618, // fibRatio
    trigClose: false, // wick touch
    strict: true, // phases must follow 1 > 2 > 3 > 4
    pcColor: true, // candle colour vs previous close
    avgLen: 10, // impulsive close: average body over N weeks
    bodyMult: 1.0, // min body (x average body)
    distMult: 0.5, // min close distance past the BOC (x average body)
    start: -Infinity, // structure starts with the bar after the first bar at or after this time (Pine: startWeeks)
  };

  function fresh() {
    return {
      idx: -1,
      pivI: NA, pivP: NA, brkP4: false, bocFirst: NA, // last confirmed swing point (bar index, price) for the MS line
      prev: null,
      bodies: [],
      lastHH: NA, lastHHBodyTop: NA, lastHHIdx: NA,
      lastLL: NA, lastLLBodyLow: NA, lastLLIdx: NA,
      lastSwing: 0, lastLH: NA, lastHL: NA,
      hhStreak: 0, llStreak: 0, trend: 0, bos: false,
      runHigh: NA, runHighBodyTop: NA, runHighIdx: NA,
      runLow: NA, runLowBodyLow: NA, runLowIdx: NA,
      candHH: NA, candHHBodyTop: NA, candHHIdx: NA,
      candLL: NA, candLLBodyLow: NA, candLLIdx: NA,
      swLowBody: NA, swHighBody: NA, swLowBodyT: NA, swHighBodyT: NA, runLowT: NA, runHighT: NA, baseT: NA, baseBos: false,
      lastDir: 0,
      bearRunLow: NA, bullRunHigh: NA, bearRunLowT: NA, bullRunHighT: NA,
      candHHBocT: NA, candLLBocT: NA, lastHHBocT: NA, lastLLBocT: NA, bocT: NA,
      ext: NA, base: NA, boc: NA, refDir: 0, phase: 0, brkLvl: NA,
      p4Ext: NA, p4ExtBody: NA,
      retraced: false, prov: false, provDir: 0, softP4: false,
    };
  }

  // one bar of f_core(); mutates s. `closed` = barstate.isconfirmed
  function core(s, b, closed, o) {
    const p = s.prev;
    const bar_index = ++s.idx;
    let leg = null; // MS line leg ending at a swing confirmed on this bar
    const open = b.o, high = b.h, low = b.l, close = b.c, time = b.t;
    const changes = []; // phases entered on this bar, in order (cycLog entries)

    s.bodies.push(Math.abs(close - open));
    if (s.bodies.length > o.avgLen) s.bodies.shift();
    const avgBody = s.bodies.length === o.avgLen ? s.bodies.reduce((a, x) => a + x, 0) / o.avgLen : NA;
    let newSwing = 0;

    const prevClose = p ? p.c : NA;
    const isDown = o.pcColor ? close < prevClose : close < open;
    const isUp = o.pcColor ? close > prevClose : close > open;

    if (p && p.t >= o.start) {
      const pC = p.c, pO = p.o, pH = p.h, pL = p.l;

      // Inner swing pivots (body of the more extreme candle of the pair)
      if (s.lastDir === -1 && isUp) {
        s.swLowBody = pL <= low ? Math.min(pO, pC) : Math.min(open, close);
        s.swLowBodyT = pL <= low ? p.t : time;
      }
      if (s.lastDir === 1 && isDown) {
        s.swHighBody = pH >= high ? Math.max(pO, pC) : Math.max(open, close);
        s.swHighBodyT = pH >= high ? p.t : time;
      }

      // Candidate HH
      if (na(s.lastHH) || pC > s.lastHH || (s.lastSwing !== 1 && s.trend !== 1 && !na(s.lastLH) && pC > s.lastLH))
        if (s.lastDir === 1 && isDown) {
          const prevHigher = pH >= high;
          s.candHH = Math.max(pH, high);
          s.candHHIdx = prevHigher ? bar_index - 1 : bar_index;
          s.candHHBodyTop = nz(s.bullRunHigh, pC);
          s.candHHBocT = nz(s.bullRunHighT, p.t);
        }

      // Candidate LL
      if (na(s.lastLL) || pC < s.lastLL || (s.lastSwing !== -1 && s.trend !== -1 && !na(s.lastHL) && pC < s.lastHL))
        if (s.lastDir === -1 && isUp) {
          const prevLower = pL <= low;
          s.candLL = Math.min(pL, low);
          s.candLLIdx = prevLower ? bar_index - 1 : bar_index;
          s.candLLBodyLow = nz(s.bearRunLow, pC);
          s.candLLBocT = nz(s.bearRunLowT, p.t);
        }

      // Running extremes (for HL / LH)
      if (s.lastSwing === -1 && !na(s.lastLLIdx) && bar_index > s.lastLLIdx && na(s.candLL))
        if (na(s.runHigh) || high > s.runHigh) {
          s.runHigh = high;
          s.runHighBodyTop = Math.max(open, close);
          s.runHighIdx = bar_index;
          s.runHighT = time;
        }
      if (s.lastSwing === 1 && !na(s.lastHHIdx) && bar_index > s.lastHHIdx && na(s.candHH))
        if (na(s.runLow) || low < s.runLow) {
          s.runLow = low;
          s.runLowBodyLow = Math.min(open, close);
          s.runLowIdx = bar_index;
          s.runLowT = time;
        }

      // Confirm HH
      if (!na(s.candHH)) {
        // the leg for the MS line: last swing -> (HL) -> this HH, as bar indexes
        leg = { from: na(s.pivI) ? null : [s.pivI, s.pivP], mid: s.lastSwing === 1 && !na(s.runLowIdx) ? [s.runLowIdx, s.runLow] : null, to: [s.candHHIdx, s.candHH] };
        s.pivI = s.candHHIdx;
        s.pivP = s.candHH;
        s.lastLH = NA;
        let baseNew = NA,
          baseNewT = NA,
          baseNewBos = false,
          brkNew = s.lastLL;
        if (s.lastSwing === 1 && !na(s.runLowIdx)) {
          s.lastHL = s.runLow;
          baseNew = s.runLowBodyLow;
          baseNewT = s.runLowT;
          brkNew = s.runLow;
        } else if (s.lastSwing === -1 && !na(s.lastLLBodyLow)) [baseNew, baseNewT, baseNewBos] = [s.lastLLBodyLow, s.lastLLBocT, true]; // BOS: fib from the HH wick to the LL body (rules 2026-12-05h)
        else if (!na(s.swLowBody) && s.swLowBody < s.candHH) [baseNew, baseNewT] = [s.swLowBody, s.swLowBodyT];
        else [baseNew, baseNewT] = [s.lastLLBodyLow, s.lastLLBocT];
        s.bos = s.lastSwing === -1 && s.trend === -1;
        s.hhStreak = s.lastSwing === 1 ? s.hhStreak + 1 : 1;
        s.llStreak = 0;
        if (s.hhStreak >= 2) s.trend = 1;
        s.lastHH = s.candHH;
        s.lastHHIdx = s.candHHIdx;
        s.lastHHBodyTop = s.candHHBodyTop;
        s.lastHHBocT = s.candHHBocT;
        s.lastSwing = 1;
        s.candHH = NA;
        s.runLow = s.runLowBodyLow = s.runLowIdx = s.runLowT = NA;
        if (close <= open) {
          s.runLow = low;
          s.runLowBodyLow = Math.min(open, close);
          s.runLowIdx = bar_index;
          s.runLowT = time;
        }
        s.ext = s.lastHH;
        s.boc = s.lastHHBodyTop;
        s.bocT = s.lastHHBocT;
        s.base = baseNew;
        s.baseT = baseNewT;
        s.baseBos = baseNewBos;
        s.brkLvl = brkNew;
        s.refDir = 1;
        newSwing = 1;
      }

      // Confirm LL
      if (!na(s.candLL)) {
        leg = { from: na(s.pivI) ? null : [s.pivI, s.pivP], mid: s.lastSwing === -1 && !na(s.runHighIdx) ? [s.runHighIdx, s.runHigh] : null, to: [s.candLLIdx, s.candLL] };
        s.pivI = s.candLLIdx;
        s.pivP = s.candLL;
        s.lastHL = NA;
        let baseNew = NA,
          baseNewT = NA,
          baseNewBos = false,
          brkNew = s.lastHH;
        if (s.lastSwing === -1 && !na(s.runHighIdx)) {
          s.lastLH = s.runHigh;
          baseNew = s.runHighBodyTop;
          baseNewT = s.runHighT;
          brkNew = s.runHigh;
        } else if (s.lastSwing === 1 && !na(s.lastHHBodyTop)) [baseNew, baseNewT, baseNewBos] = [s.lastHHBodyTop, s.lastHHBocT, true]; // BOS: fib from the LL wick to the HH body (rules 2026-12-05h)
        else if (!na(s.swHighBody) && s.swHighBody > s.candLL) [baseNew, baseNewT] = [s.swHighBody, s.swHighBodyT];
        else [baseNew, baseNewT] = [s.lastHHBodyTop, s.lastHHBocT];
        s.bos = s.lastSwing === 1 && s.trend === 1;
        s.llStreak = s.lastSwing === -1 ? s.llStreak + 1 : 1;
        s.hhStreak = 0;
        if (s.llStreak >= 2) s.trend = -1;
        s.lastLL = s.candLL;
        s.lastLLIdx = s.candLLIdx;
        s.lastLLBodyLow = s.candLLBodyLow;
        s.lastLLBocT = s.candLLBocT;
        s.lastSwing = -1;
        s.candLL = NA;
        s.runHigh = s.runHighBodyTop = s.runHighIdx = s.runHighT = NA;
        if (close >= open) {
          s.runHigh = high;
          s.runHighBodyTop = Math.max(open, close);
          s.runHighIdx = bar_index;
          s.runHighT = time;
        }
        s.ext = s.lastLL;
        s.boc = s.lastLLBodyLow;
        s.bocT = s.lastLLBocT;
        s.base = baseNew;
        s.baseT = baseNewT;
        s.baseBos = baseNewBos;
        s.brkLvl = brkNew;
        s.refDir = -1;
        newSwing = 1;
      }
    }

    // ── Provisional swing: a closed bar beyond the structural level before the MS swing confirms
    // a confirmed swing keeps the provisional leg's phase, except the phase 4 of the break itself
    const keepPhase = newSwing !== 0 && s.prov && s.refDir === s.provDir && !(s.brkP4 && s.phase === 4);
    let provNew = false;
    if (newSwing !== 0) s.prov = s.brkP4 = false;
    else if (closed && !s.prov && s.refDir !== 0 && !na(s.brkLvl) && !na(s.ext) && (s.refDir === 1 ? close < s.brkLvl : close > s.brkLvl)) {
      // the break's fib runs from the new extreme to the body of the swing it breaks away from (rules 2026-12-05h)
      const pb = s.refDir === 1 ? s.lastHHBodyTop : s.lastLLBodyLow;
      if (!na(pb) && (s.refDir === 1 ? pb > low : pb < high)) {
        const od = s.refDir,
          ph0 = s.phase,
          // the old cycle's 61.8: a break out of phase 3 runs back through it (phase 2) on the way
          oldLvl = na(s.base) ? NA : s.ext - od * o.fib * Math.abs(s.ext - s.base),
          backTo2 = ph0 === 3 && !na(oldLvl) && (od === 1 ? low <= oldLvl : high >= oldLvl);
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
        s.provDir = -od;
        s.prov = true;
        provNew = true;
        // a phase 2 that closes beyond the structural level fails: that break is phase 4 (rules 2026-12-05b);
        // out of phase 3 the candle runs back through the 61.8 first: 3 > 2 > 4 (rules 2026-12-05g).
        // The new cycle starts at phase 1 when its swing confirms
        s.brkP4 = ph0 === 2 || backTo2;
        if (backTo2) changes.push(2);
        s.phase = s.brkP4 ? 4 : 1;
        changes.push(s.phase);
        s.p4Ext = NA;
        s.retraced = false;
        s.softP4 = false;
      }
    }
    // a provisional leg follows the new extreme now; its BOC follows the close only after the phase
    // logic below (rules 2026-12-05), so a close beyond the BOC can still be phase 4
    const provRun = s.prov && !provNew && newSwing === 0 && s.refDir !== 0;
    if (provRun) {
      if (s.refDir === -1) {
        if (low < s.ext) s.ext = low;
      } else if (high > s.ext) s.ext = high;
    }

    // ── Phase state machine
    let lvl = NA;
    if (s.refDir !== 0 && !na(s.ext) && !na(s.base)) lvl = s.ext - s.refDir * o.fib * Math.abs(s.ext - s.base);

    let dot3 = false;
    if (newSwing !== 0) {
      if (!keepPhase) {
        s.phase = 1;
        changes.push(1);
        s.p4Ext = NA;
        s.retraced = false;
        s.softP4 = false;
        if (!na(lvl) && (s.refDir === 1 ? low <= lvl : high >= lvl)) {
          s.phase = 2;
          changes.push(2);
        }
      }
    } else if (!provNew && s.refDir !== 0 && !na(lvl) && !na(s.boc)) {
      // the candle that flips the cycle sets the new BOC (its own close) and 61.8: it cannot also
      // reach them itself, phase 2 and 3 count from the next bar (rules 2026-12-05)
      const d = s.refDir;
      const hi = o.trigClose ? close : high,
        lo = o.trigClose ? close : low;
      const hitLvl = d === 1 ? lo <= lvl : hi >= lvl;
      const hitBoc = d === 1 ? hi >= s.boc : lo <= s.boc;
      const brk = d === 1 ? close > s.boc : close < s.boc;
      const impBrk =
        brk && (d === 1 ? isUp : isDown) && Math.abs(close - open) >= o.bodyMult * avgBody && Math.abs(close - s.boc) >= o.distMult * avgBody;
      const phase0 = s.phase;
      if (d === 1 ? close < s.boc : close > s.boc) s.retraced = true;
      const okOrder = d === 1 ? close >= open : close <= open;
      if (hitLvl && hitBoc && !okOrder) {
        if (s.phase === 1 || s.phase === 3) {
          s.phase = 2;
          changes.push(2);
        }
      } else {
        if (hitLvl && (s.phase === 1 || (s.phase === 3 && !hitBoc))) {
          s.phase = 2;
          changes.push(2);
        }
        if (hitBoc && ((s.phase === 2 && (phase0 === 2 || okOrder)) || (!o.strict && s.phase === 1))) {
          s.phase = 3;
          changes.push(3);
        }
      }
      const brkExt = d === 1 ? close > s.ext : close < s.ext;
      // the first close past the BOC must be impulsive; a later close further past it than that first close
      // is phase 4 anyway: the market pushes on instead of hanging around the BOC (rules 2026-12-05c)
      let push = false;
      if (closed && brk && (s.phase === 2 || s.phase === 3)) {
        if (na(s.bocFirst)) s.bocFirst = close;
        else push = d === 1 ? close > s.bocFirst : close < s.bocFirst;
      }
      // a week that makes a new LL (bearish) / HH (bullish), i.e. closes beyond the last swing wick (a wick alone
      // is not a new HH / LL), cannot stay phase 2 or 3: it passed the BOC (3) and continues into phase 4
      // (rules 2026-12-05e; same check as phase 1 -> 4)
      if (closed && (((impBrk || push || brkExt) && (s.phase === 2 || s.phase === 3)) || (brkExt && s.phase === 1))) {
        s.phase = 4;
        changes.push(4);
        if (phase0 === 2 && hitBoc) dot3 = true;
      }
      // soft phase 4
      const trendCol = d === 1 ? isUp : isDown;
      if (closed && s.phase === 1 && s.retraced && impBrk && trendCol) {
        s.phase = 4;
        s.softP4 = true;
        changes.push(4);
      } else if (phase0 === 4 && s.softP4 && (!brk || !trendCol)) {
        s.phase = 1;
        s.softP4 = false;
        changes.push(1);
      }
      // a phase 2 that fails (closed beyond the structural level) becomes phase 4
      const failBreak = !na(s.brkLvl) && (d === 1 ? close < s.brkLvl : close > s.brkLvl);
      if (closed && failBreak && s.phase === 2) {
        s.phase = 4;
        changes.push(4);
      }

      // phase 4 -> 1: against-colour candle after a new extreme beyond the last HH/LL wick
      if (s.phase === 4) {
        const exceeds = d === 1 ? high > s.ext : low < s.ext;
        const moreExtreme = na(s.p4Ext) || (d === 1 ? high > s.p4Ext : low < s.p4Ext);
        if (exceeds && moreExtreme) {
          s.p4Ext = d === 1 ? high : low;
          s.p4ExtBody = NA;
        }
        const against = d === 1 ? isDown : isUp;
        const bocCand = d === 1 ? nz(s.bullRunHigh, prevClose) : nz(s.bearRunLow, prevClose);
        const closeBeyondExt = d === 1 ? bocCand > s.ext : bocCand < s.ext;
        // phase 4 ends at the first against-colour candle (rules 2026-12-05f: no new extreme needed; a wick is not a
        // new HH / LL). Only when the run closed beyond the last swing do the fib and BOC move
        if ((!na(s.p4Ext) || phase0 === 4) && against) {
          const newBase = d === 1 ? s.swLowBody : s.swHighBody,
            newBaseT = d === 1 ? s.swLowBodyT : s.swHighBodyT;
          if (closeBeyondExt && !na(s.p4Ext)) {
            s.ext = s.p4Ext;
            s.boc = bocCand;
            s.bocT = d === 1 ? nz(s.bullRunHighT, p ? p.t : NA) : nz(s.bearRunLowT, p ? p.t : NA);
            if (!na(newBase) && (d === 1 ? newBase < s.ext : newBase > s.ext)) [s.base, s.baseT, s.baseBos] = [newBase, newBaseT, false];
            lvl = s.ext - s.refDir * o.fib * Math.abs(s.ext - s.base);
          }
          s.phase = 1;
          changes.push(1);
          s.p4Ext = NA;
          s.retraced = false;
          if (d === 1 ? low <= lvl : high >= lvl) {
            s.phase = 2;
            changes.push(2);
          }
        }
      }
    }

    if (provRun) {
      if (s.refDir === -1 ? isDown && close < s.boc : isUp && close > s.boc) {
        s.boc = close;
        s.bocT = time;
      }
    }

    // candle runs last, so the logic above sees the runs as of the previous bar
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
    if (s.phase === 1 || s.phase === 4) s.bocFirst = NA;
    s.prev = b;

    return {
      t: time,
      closed,
      phase: s.phase,
      changes,
      dir: s.refDir, // phase direction: 1 bullish cycle, -1 bearish
      structure: s.lastSwing, // last confirmed swing: 1 HH, -1 LL
      trend: s.trend, // 2 HH / 2 LL in a row
      swing: newSwing ? s.lastSwing : 0, // swing confirmed on this bar
      leg, // { from, mid, to }: [bar index, price] points of the MS line leg confirmed on this bar (mid = HL / LH)
      piv: na(s.pivI) ? null : [s.pivI, s.pivP], // last confirmed swing: [bar index, wick]
      run: s.lastSwing === 1 ? (na(s.runLowIdx) ? null : [s.runLowIdx, s.runLow]) : s.lastSwing === -1 ? (na(s.runHighIdx) ? null : [s.runHighIdx, s.runHigh]) : null, // HL / LH since it, so far
      bos: s.bos,
      ext: s.ext,
      base: s.base,
      baseT: s.baseT, // time of the candle the 100 level (base body) comes from
      baseBos: s.baseBos, // the base is the swing a BOS broke away from (no 100 level drawn then)
      boc: s.boc,
      bocT: s.bocT,
      lvl,
      brkLvl: s.brkLvl,
      prov: s.prov,
      dot3,
    };
  }

  // create(opts) -> { step(bar, closed = true) }. A step with closed = false (the open bar) does not
  // change the state, like Pine's realtime rollback: the next step sees the state as of the last closed bar.
  function create(opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    let s = fresh();
    return {
      step(bar, closed = true) {
        if (closed) return core(s, bar, true, o);
        return core({ ...s, bodies: s.bodies.slice() }, bar, false, o);
      },
    };
  }

  // run(bars, opts) -> one output per bar; opts.lastOpen = the last bar is still forming
  function run(bars, opts) {
    const e = create(opts),
      last = bars.length - 1;
    return bars.map((b, i) => e.step(b, !(opts && opts.lastOpen && i === last)));
  }

  // Journal check: what the engine saw around a trade. date = "YYYY-MM-DD"; logged = { fase (1-4), ms ("for" / "against" the trade), dir (1 long, -1 short) }.
  // Two moments count: the last week closed before the trade (prev) and the week the trade fell in (cur), because a phase often
  // changes inside the trade's own week (the 61.8 touch that gives the entry). A tag agrees when it matches either moment.
  // -> null when the candles do not reach the date, else { prev, cur, phases, phaseOk, ms, msOk } (an Ok is null when that tag was not logged)
  function check(bars, out, date, logged) {
    const ts = Date.parse(date + "T12:00:00Z"),
      W = 7 * 864e5;
    let i = -1;
    for (let k = bars.length - 1; k >= 0; k--)
      if (bars[k].t <= ts) {
        i = k;
        break;
      }
    if (isNaN(ts) || i < 0 || ts >= bars[i].t + 2 * W) return null;
    const inWeek = ts < bars[i].t + W, // else the trade's week is not in the candles yet: only the week before it is known
      cur = inWeek ? out[i] : null,
      prev = inWeek ? out[i - 1] || null : out[i];
    const phases = [...new Set([...(prev ? [prev.phase] : []), ...(cur ? cur.changes.concat(cur.phase) : [])])],
      rel = o => (o && o.structure && logged.dir ? (o.structure === logged.dir ? "for" : "against") : null),
      ms = [...new Set([rel(prev), rel(cur)].filter(Boolean))],
      fase = Number(logged.fase);
    return { prev, cur, phases, phaseOk: fase ? phases.includes(fase) : null, ms, msOk: logged.ms && ms.length ? ms.includes(logged.ms) : null };
  }

  return { RULES, DEFAULTS, create, run, check };
})();
if (typeof module !== "undefined" && module.exports) module.exports = PhaseEngine;
