/* Strategy runner for the Lab. Generic: a strategy is a card (indicators with conditions, and a trade whose entry,
   stop, take profit and break-even sit on the indicators' key levels). No strategy lives in this file. Pure functions; browser global
   Backtest, and module.exports for Node tests.
   Candles: H1 rows [t, o, h, l, c] (oldest first); H4, D1 and W1 are built from H1 with New York 17:00
   day and week boundaries (like TradingView forex). Weekly history before the first H1 week comes from W1 rows.
   No look-ahead: a condition on a higher timeframe uses that timeframe's bar as it stands at the H1 close
   (the open bar evaluated like the indicator's live bar); orders use the levels as they stood at the previous H1 close. */
const Backtest = (() => {
  const PE = typeof PhaseEngine !== "undefined" ? PhaseEngine : require("./engine.js");
  const FE = typeof FibEngine !== "undefined" ? FibEngine : require("./fib.js");
  const H = 36e5,
    D = 24 * H;
  // months [first, end) of a part of the year: "" whole year, "h1".."h2", "q1".."q4", "0".."11" one month
  const subMonths = m => {
    const n = +String(m).slice(1);
    return !m ? [0, 12] : m[0] === "h" ? [(n - 1) * 6, n * 6] : m[0] === "q" ? [(n - 1) * 3, n * 3] : [+m, +m + 1];
  };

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

  // ---- indicators. Every indicator declares its filters and its key levels:
  //  filters: facts with a fixed set of values (vals; none ticked = any), e.g. the phase;
  //  levels:  prices that entries, stops, targets and break-even can use, and that are filters too: "active" or
  //           "inactive" (= any other LEVEL_STATES state); "any" or unset = any.
  // A strategy turns indicators on and sets conditions: card.crit = [{ type, on, when: { key: value } }], all must hold.
  const LEVEL_STATES = ["none", "waiting", "active", "done"];
  const MS_TFS = [["W1", "Weekly"], ["D1", "Daily"], ["H4", "4H"], ["H1", "1H"]];
  const IND = {
    blueprint: {
      name: "Blueprint",
      tf: "W1",
      filters: [{ k: "phase", label: "Phase", vals: [1, 2, 3, 4] }],
      levels: [
        { k: "61.8", label: "61.8" },
        { k: "100", label: "100" },
        { k: "boc", label: "BOC" },
        { k: "fc1", label: "−27 FC" },
        { k: "fc2", label: "−68 FC" },
      ],
    },
    patterns: {
      name: "Patterns",
      tf: "W1",
      anyTf: true, // runs on the timeframe the strategy picks (crit.tf)
      off: true, // new and older strategies start with it switched off
      filters: [
        { k: "pat", label: "Pattern", vals: ["BM", "BW"] },
        // the trade's direction against the pattern's: With = BM long, BW short (user, 2026-12-05)
        { k: "side", label: "Trade direction", vals: ["With", "Against"] },
      ],
      levels: [
        { k: "fs", label: "FS" },
        { k: "100", label: "100" },
      ],
    },
    // Fib per timeframe (the Fib indicator, js/fib.js): the current leg's levels, outer or inner swings (crit rows
    // { tf, src }). Levels only (stop, take profit, break-even, entry); the weekly fib of the Blueprint stays "blueprint".
    fib: {
      name: "Fib",
      tf: "D1",
      anyTf: true,
      off: true,
      filters: [],
      levels: [
        { k: "61.8", label: "61.8" },
        { k: "100", label: "100" },
        { k: "boc", label: "BOC" },
        { k: "fc1", label: "−27 FC" },
        { k: "fc2", label: "−68 FC" },
      ],
    },
    // Market structure per timeframe (user, 2026-12-05): the same swings the Blueprint and Patterns build on, as its
    // own indicator for filters. Facts per timeframe: structure (last HH / LL) and trend (2 HH / 2 LL in a row), "With"
    // or "Against" the trade's direction (trend also "Neutral"). Pine twin: Documents\Trading\market_structure.pine.
    structure: {
      name: "Market Structure",
      tf: "W1",
      off: true,
      filters: MS_TFS.flatMap(([tf, n]) => [
        { k: `s:${tf}`, label: `${n} structure`, vals: ["With", "Against"] },
        { k: `t:${tf}`, label: `${n} trend`, vals: ["With", "Against", "Neutral"] },
      ]),
      levels: [],
    },
  };
  // the Blueprint's levels for one state: boc, 61.8, 100 (none while the base comes from a BOS), ext (0 = extreme wick),
  // fc1 / fc2 (I.fcA / I.fcB percent past the extreme wick); none at all without a confirmed cycle
  function levelsOf(o, I = {}) {
    if (!o || !o.dir || o.prov || Number.isNaN(o.ext) || Number.isNaN(o.base)) return null;
    const fc = p => o.ext + ((o.dir * p) / 100) * Math.abs(o.ext - o.base);
    return { boc: o.boc, 61.8: o.lvl, 100: o.baseBos ? NaN : o.base, ext: o.ext, fc1: fc(I.fcA ?? 27), fc2: fc(I.fcB ?? 68) };
  }
  // Level lifecycle (user, 2026-12-05), the same for every level: waiting until price touches it, then active until
  // price touches the BOC; a later touch makes it active again. A BOS moves the fib: its levels start again as waiting.
  // The BOC itself stays active once touched. One H1 bar [t, o, h, l, c] through the levels as they stood before it (L);
  // inside the bar the path is assumed prev close, open, low, high, close (up bar) or open, high, low (down bar).
  // Other indicators pass their own levels and the level that plays the BOC's part (reset).
  function levelStep(mem, key, L, bar, prevC, levels = IND.blueprint.levels, reset = "boc") {
    if (key !== mem.key) (mem.key = key), (mem.st = {});
    const [, op, hi, lo, cl] = bar,
      path = [prevC ?? op, op, ...(cl >= op ? [lo, hi] : [hi, lo]), cl],
      at = p => {
        if (!Number.isFinite(p)) return -1;
        for (let k = 0; k + 1 < path.length; k++) if (Math.min(path[k], path[k + 1]) <= p && p <= Math.max(path[k], path[k + 1])) return k;
        return -1;
      },
      tB = L ? at(L[reset]) : -1;
    for (const { k } of levels) {
      const v = L ? L[k] : NaN;
      if (!Number.isFinite(v)) {
        mem.st[k] = { v: NaN, s: "none" };
        continue;
      }
      let x = mem.st[k];
      if (!x || x.v !== v) x = mem.st[k] = { v, s: "waiting" };
      const tv = at(v);
      if (k === reset) tv >= 0 && (x.s = "active");
      else if (tv >= 0) x.s = tB >= tv ? "done" : "active"; // touched, then the BOC in the same bar (or same leg): done
      else if (tB >= 0 && x.s === "active") x.s = "done";
    }
    return mem;
  }
  const bpKey = o => (o && o.dir ? `${o.dir}|${o.ext}|${o.base}` : null);
  // the level states for state o: from mem when it tracks o's fib, else o's fib is new (nothing touched yet)
  function levelStates(mem, o, I) {
    if (mem.key === bpKey(o) && mem.st) return Object.fromEntries(Object.entries(mem.st).map(([k, x]) => [k, x.s]));
    const L = levelsOf(o, I);
    return Object.fromEntries(IND.blueprint.levels.map(({ k }) => [k, L && Number.isFinite(L[k]) ? "waiting" : "none"]));
  }
  // Patterns, so far BM / BW (user, 2026-12-05): a 5-leg continuation from the MS swings, on any timeframe. Bullish M:
  // leg 1 up to H1 (HH), leg 2 down to L1 (the HL), leg 3 closes above H1's wick: from that close the BM is there, also
  // before the new HH (H2) confirms. Leg 4 should pull back to the First Structure (H1's body top) or the 100 (L1's body
  // low); leg 5 runs past H2. A BW is the mirror. Gone on a BOS (a close beyond L1's wick, or an opposite swing); the
  // next continuation replaces it. Its levels: active once touched, done when price gets back to the leg 3 extreme (top).
  // One closed bar of the pattern's timeframe: bars = every bar the engine has seen (its bar indexes), out = its output.
  function bmStep(m, bars, out) {
    const b = bars[bars.length - 1],
      L = out.leg,
      p = m.pat,
      body = (x, d) => (d > 0 ? Math.max(x.o, x.c) : Math.min(x.o, x.c)),
      make = (d, h, l, lw, top) => ({ dir: d, h1: h, fs: body(bars[h], d), 100: body(bars[l], -d), brk: lw, top, live: !Number.isFinite(top), key: `${d}|${bars[h].t}` }); // keyed by H1's time: the same pattern across lookback windows
    if (out.swing) {
      if (!L || !L.from || !L.mid) return void (m.pat = null); // a BOS swing, or no HL / LH between the two swings
      const d = out.swing;
      if (p && p.dir === d && p.h1 === L.from[0]) (p.top = L.to[1]), (p.live = false); // H2 confirmed: the same pattern
      else m.pat = make(d, L.from[0], L.mid[0], L.mid[1], L.to[1]);
      return m;
    }
    if (p && p.dir * (b.c - p.brk) < 0) return void (m.pat = null);
    const d = out.structure;
    if (d && out.piv && out.run && d * (b.c - out.piv[1]) > 0 && !(p && p.dir === d && p.h1 === out.piv[0])) m.pat = make(d, out.piv[0], out.run[0], out.run[1], NaN);
    const q = m.pat;
    if (q && q.live) q.top = q.dir > 0 ? Math.max(Number.isFinite(q.top) ? q.top : -Infinity, b.h) : Math.min(Number.isFinite(q.top) ? q.top : Infinity, b.l); // leg 3 so far
    return m;
  }
  // Patterns on the inner structure = the line chart (crit.src "line"; "ms" or unset = outer, the market structure): swings
  // from the close line alone, so smaller patterns inside the outer structure count too. A swing is the last close before
  // the line turns (a doji close changes nothing). A close beyond a swing high H1 that no close had passed yet is leg 3 of a
  // BM when the swing low before H1 (L0) is below the lowest close since H1 (L1): FS = H1's close, 100 = L1's close; gone on a
  // close below L1; H2 = the high where the line turns after that. BW is the mirror. One close passing several swings that
  // each make a pattern: the oldest (biggest) counts. The latest 50 unbroken swings are kept.
  function lineStep(m, bars) {
    const n = bars.length - 1,
      b = bars[n],
      c = b.c,
      L = m.ln || (m.ln = { run: 0, last: null, pv: [] });
    let pv = null;
    if (n > 0) {
      const d = Math.sign(c - bars[n - 1].c);
      if (d) {
        if (L.run && d !== L.run) {
          pv = { i: n - 1, c: bars[n - 1].c, k: L.run, q: L.last, x: null }; // q: the swing before it, x: the opposite extreme close since
          L.last = { i: pv.i, c: pv.c };
          L.pv.push(pv);
          if (L.pv.length > 50) L.pv.shift();
        }
        L.run = d;
      }
    }
    let best = null;
    L.pv = L.pv.filter(P => {
      if (P.k * (c - P.c) <= 0) return true;
      if (!best && P.q && P.x && P.k * (P.x.c - P.q.c) > 0) best = P;
      return false; // passed: no longer a swing to break
    });
    for (const P of L.pv) if (!P.x || P.k * (P.x.c - c) > 0) P.x = { i: n, c };
    let p = m.pat;
    if (p && p.live && pv && pv.k === p.dir) (p.live = false), (p.top = pv.c); // H2
    if (p && p.dir * (c - p.brk) < 0) p = m.pat = null;
    if (best) p = m.pat = { dir: best.k, h1: best.i, l1: best.x.i, l0: best.q.i, fs: best.c, 100: best.x.c, brk: best.x.c, top: NaN, live: true, key: `L${best.k}|${bars[best.i].t}` };
    if (p && p.live) p.top = p.dir > 0 ? Math.max(Number.isFinite(p.top) ? p.top : -Infinity, c) : Math.min(Number.isFinite(p.top) ? p.top : Infinity, c); // leg 3 so far
    return m;
  }
  // the Patterns facts for criteria: pattern and level states (a pattern that just appeared: nothing touched yet)
  function bmFacts(P) {
    const p = P.m.pat;
    if (!p) return { pat: null };
    const st = P.lv.key === p.key ? P.lv.st : {};
    return { pat: p.dir > 0 ? "BM" : "BW", ...Object.fromEntries(IND.patterns.levels.map(({ k }) => [k, st[k] ? st[k].s : "waiting"])) };
  }
  // do the facts meet one indicator's conditions?
  function meets(type, when, facts) {
    const w = when || {};
    for (const f of IND[type].filters) if (w[f.k] && w[f.k].length && !w[f.k].includes(facts[f.k])) return false;
    // key levels: all of them must match, or (when.lvMode "any") at least one
    const lv = IND[type].levels.filter(l => w[l.k] && w[l.k] !== "any"),
      ok = l => (f => (w[l.k] === "inactive" ? f !== "active" : f === w[l.k]))(facts[l.k] || "none");
    return !lv.length || (w.lvMode === "any" ? lv.some(ok) : lv.every(ok));
  }

  // run one card on one pair. data = { h1: rows, w1: rows }. Returns { trades, skipped }
  function run(card, data, opts = {}) {
    const h1 = data.h1,
      ind = card.ind || {},
      eOpts = { ...(opts.engine || {}), ...Object.fromEntries(["pcColor", "avgLen", "bodyMult", "distMult"].filter(k => ind[k] != null).map(k => [k, ind[k]])) },
      lookback = ind.lookback > 0 ? ind.lookback : card.lookback > 0 ? card.lookback : 0;
    if (!h1 || h1.length < 50) return { trades: [], skipped: { noData: 1 } };
    // Patterns per timeframe (crit.rows: [{ tf, src, look, when }], one criterion each). Older cards: tf / src / look /
    // when on the criterion itself.
    const rowsOf = c => ((c.type === "patterns" || c.type === "fib") && c.rows ? c.rows.map(r => ({ type: c.type, on: c.on, ...r })) : [c]),
      pRows = (p => (p ? rowsOf(p) : []))((card.crit || []).find(c => c.type === "patterns")),
      fRows = (p => (p ? rowsOf(p) : []))((card.crit || []).find(c => c.type === "fib")),
      pc = pRows[0] || {},
      // each Patterns timeframe is its own setup with its own levels: "patterns@D1"; plain "patterns" (older cards) = the first
      patId = tf => `patterns@${tf}`,
      norm = id => (id === "patterns" ? patId(pc.tf || IND.patterns.tf) : id);
    const steps = card.steps || [],
      // a level as "indicator:key"; a bare key (older cards) belongs to the Blueprint, or to Patterns on a card of the former Patterns model
      refOf = k => {
        const x = String(k),
          j = x.indexOf(":");
        return j > 0 ? [norm(x.slice(0, j)), x.slice(j + 1)] : [norm(card.entry.trigger === "pattern" ? "patterns" : "blueprint"), x];
      },
      X0 = card.exit || {},
      S0 = card.stop || {},
      market = card.entry.type === "market",
      eRefs = market ? [] : (card.entry.levels || [61.8, 100]).map(refOf),
      tpRef = X0.target !== "r" ? refOf(X0.target || (card.entry.trigger === "pattern" ? "top" : "fc1")) : null,
      slRef = (S0.kind || "rr") === "level" ? refOf(S0.level || "100") : null,
      beMode = X0.beMode || (X0.be != null ? "r" : "off"),
      beRef = beMode === "level" ? refOf(X0.beLevel || (card.entry.trigger === "pattern" ? "top" : "boc")) : null,
      anchor = norm(card.entry.src || (card.entry.trigger === "pattern" ? "patterns" : "blueprint")), // a market entry: one trade per setup of this indicator
      uses = new Set([...eRefs, tpRef, slRef, beRef].filter(Boolean).map(r => r[0]).concat(market ? [anchor] : [])),
      crit = (card.crit || []).filter(c => c.on !== false && IND[c.type]).flatMap(rowsOf),
      patTfs = [...uses].filter(k => k.startsWith("patterns@")).map(k => k.slice(9)), // Patterns timeframes whose levels trades use
      fibTfs = [...uses].filter(k => k.startsWith("fib@")).map(k => k.slice(4)), // Fib timeframes whose levels trades use
      bpOn = crit.some(c => c.type === "blueprint"),
      msC = crit.find(c => c.type === "structure"),
      msTfs = msC ? MS_TFS.map(([tf]) => tf).filter(tf => Object.keys(msC.when || {}).some(k => k.endsWith(":" + tf) && msC.when[k].length)) : [],
      bpNeed = bpOn || uses.has("blueprint") || card.dirFrom === "ms" || card.entry.in618 || (steps[0] && steps[0].phase && steps[0].phase.length),
      tfs = [...new Set([...steps.map(s => s.tf), ...(card.entry.tf ? [card.entry.tf] : []), ...(bpNeed ? ["W1"] : []), ...crit.map(c => c.tf || IND[c.type].tf), ...patTfs, ...fibTfs, ...msTfs])];
    const st = {},
      pt = {}; // Patterns per timeframe: its own engine (no lookback), the bars it has seen, the pattern, its level lifecycle
    for (const c of [...crit.filter(c => c.type === "patterns"), ...patTfs.map(tf => pRows.find(r => (r.tf || IND.patterns.tf) === tf) || { tf })])
      pt[c.tf || IND.patterns.tf] = pt[c.tf || IND.patterns.tf] || { e: PE.create(eOpts), line: c.src === "line", look: c.src !== "line" && c.look > 0 ? c.look : 0, bars: [], m: { pat: null }, lv: { key: null, st: {} } };
    const ms = Object.fromEntries(msTfs.map(tf => [tf, { e: PE.create(eOpts), last: null }])); // Market Structure: its own engine per timeframe, all history
    // Fib: its own engine per timeframe, all history, the row's swings
    const ft = Object.fromEntries(fibTfs.map(tf => [tf, { e: FE.create({ ...(eOpts.pcColor != null ? { pcColor: eOpts.pcColor } : {}), inner: (fRows.find(r => r.tf === tf) || {}).src === "line" }), last: null }]));
    const patStep = (P, b) => (P.bars.push(b), P.line ? lineStep(P.m, P.bars) : P.look ? patLook(P) : bmStep(P.m, P.bars, P.e.step(b)));
    for (const tf of tfs) {
      const { bars, bucket } = tf === "H1" ? { bars: h1.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] })), bucket: h1.map((_, i) => i) } : resample(h1, tf);
      const e = PE.create(eOpts);
      // the first bucket is usually partial (data starts mid-week / mid-day): ignore its bars before the next bucket
      const first = tf === "H1" ? 0 : bucket.indexOf(1);
      const pre = [];
      if (tf === "W1" && data.w1) for (const r of data.w1) if (r[0] < bars[1].t - D) pre.push({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] });
      pre.forEach(b => e.step(b));
      st[tf] = { bars, bucket, e, first, last: null, part: null, pre };
      if (pt[tf]) for (const b of pre) patStep(pt[tf], b);
      if (ms[tf]) for (const b of pre) ms[tf].last = ms[tf].e.step(b);
      if (ft[tf]) for (const b of pre) ft[tf].last = ft[tf].e.step(b);
    }
    const from = card.from ? Date.parse(card.from) : -Infinity,
      to = card.to ? Date.parse(card.to) + D : Infinity,
      P = card.period && card.period.years && card.period.years.length ? card.period : null,
      [mA, mB] = P ? subMonths(P.sub) : [0, 12],
      // outside From / To, or (with a period) outside its ticked years and months
      out = t => {
        if (t < from || t >= to) return true;
        if (!P) return false;
        const d = new Date(t),
          mo = d.getUTCMonth();
        return !P.years.includes(d.getUTCFullYear()) || mo < mA || mo >= mB;
      };
    const trades = [],
      skipped = { open: 0, noStop: 0, badStop: 0, filtered: 0, lowR: 0 };
    let busyUntil = -1; // index of the H1 bar where the open position ends (one position at a time)
    const busy = i => !card.entry.overlap && i < busyUntil; // entry.overlap: a new trade may open while another is still open
    // per indicator the setup (fib, pattern) its entry levels wait on; used: setups that had their trade
    const trk = Object.fromEntries([...uses].map(k => [k, { key: null, levels: [], done: false, used: new Set() }]));
    const lv = { key: null, st: {} }; // the Blueprint's level lifecycle, up to the last H1 close
    let bp = null; // the Blueprint's state at the last H1 close

    for (let i = 0; i < h1.length; i++) {
      const r = h1[i];
      if (i > 0) levelBar(i, r); // orders on the levels as they stood at the previous H1 close
      if (bpOn && i > 0) levelStep(lv, bpKey(bp), levelsOf(bp, card.ind), r, h1[i - 1][4]);
      if (i > 0) for (const P of Object.values(pt)) levelStep(P.lv, P.m.pat && P.m.pat.key, P.m.pat, r, h1[i - 1][4], IND.patterns.levels, "top");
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
          if (pt[tf]) patStep(pt[tf], bar);
          if (ms[tf]) ms[tf].last = ms[tf].e.step(bar);
          if (ft[tf]) ft[tf].last = ft[tf].e.step(bar);
        }
      }
      if (bpNeed) bp = i + 1 < h1.length && st.W1.part ? stateAt(st.W1) : null;
    }
    return { trades, skipped };

    // Outer patterns with a candle lookback (crit.look, like the Blueprint's): at every closed candle the market structure
    // starts again with the candle after the first of the last `look` candles (the indicator's "Start N candles back" on
    // a chart at that moment); the pattern is the one that window shows now. A few candles before it give the candle colour.
    function patLook(P) {
      const n = P.bars.length,
        w0 = Math.max(0, n - P.look),
        k0 = Math.max(0, w0 - 10),
        e = PE.create({ ...eOpts, start: P.bars[w0].t }),
        m = { pat: null },
        acc = [];
      for (let k = k0; k < n; k++) acc.push(P.bars[k]), bmStep(m, acc, e.step(P.bars[k]));
      P.m.pat = m.pat;
    }
    // the Patterns facts per timeframe, for the trade list
    function bmCtx() {
      const e = Object.entries(pt);
      return e.length ? { patterns: Object.fromEntries(e.map(([tf, P]) => [tf, bmFacts(P)])) } : {};
    }
    // every switched-on indicator's conditions, on its state now (o: the Blueprint) and the level lifecycle.
    // Patterns switched on needs a pattern there.
    function critOk(o, dir) {
      return crit.every(c =>
        c.type === "patterns"
          ? (f => !!f.pat && meets("patterns", c.when, { ...f, side: !dir ? "None" : (f.pat === "BM" ? 1 : -1) === dir ? "With" : "Against" }))(bmFacts(pt[c.tf || IND.patterns.tf]))
          : c.type === "structure"
            ? meets("structure", c.when, msFacts(dir))
            : !!o && meets(c.type, c.when, { phase: o.phase, ...levelStates(lv, o, card.ind) })
      );
    }
    // Market Structure per timeframe now: the last closed bar, or the open bar evaluated live (like the Blueprint)
    function msNow(tf) {
      const s = st[tf],
        M = ms[tf];
      return s.justClosed || !s.part ? M.last : M.e.step({ t: s.part.t, o: s.part.o, h: s.part.h, l: s.part.l, c: s.part.c }, false);
    }
    // its facts for a trade in direction dir: structure / trend With or Against it (trend Neutral before 2 in a row)
    function msFacts(dir) {
      const f = {};
      for (const tf of msTfs) {
        const o = msNow(tf),
          rel = v => (!o || !v || !dir ? "None" : v === dir ? "With" : "Against");
        f["s:" + tf] = rel(o && o.structure);
        f["t:" + tf] = o && !o.trend ? "Neutral" : rel(o && o.trend);
      }
      return f;
    }

    // Level trades: every part of the trade sits on key levels of the indicators, as they stood at the previous H1 close.
    // Blueprint: boc, 61.8, 100 (none while the base comes from a BOS), ext (0 = extreme wick), fc1 / fc2 (−27 / −68 FC).
    // Patterns: the BM / BW of its settings (timeframe, swings, lookback): fs, 100, top (the leg 3 high / low so far, H2 once
    // confirmed). Levels are "indicator:key".
    // Entry, card.entry.type:
    //  "level" (default): a limit at the first of the chosen levels price reaches, below price for a long, above it for a
    //     short; levels already on the wrong side when their setup appeared get no order; a gap fills at the open. One trade
    //     per setup of the entry level's indicator (fib, pattern). Several levels reached in one bar: nearest the previous
    //     close first;
    //  "market": at the open of the first H1 bar after a close where every criterion holds; one trade per setup of
    //     card.entry.src.
    // Direction: with the take profit on a level, towards it; with a take profit in R, card.entry.side "with" the setup
    // (the fib's cycle, BM long / BW short) or "against" it.
    // Stop: sized so the target is exit.rr R ("rr"), beyond a level plus buffer pips ("level") or fixed pips ("pips").
    // Target: a level, or exit.r R ("r"). Break-even: off, at exit.be R, or when price reaches a level between entry and target.
    // Stop touched in the entry bar = loss (flagged when the target is touched too); a target in the entry bar is not counted.
    // A level used by a trade whose indicator has no setup now (no fib, no pattern) is missing: no trade.
    function setupOf(k) {
      if (k.startsWith("fib@")) {
        const tf = k.slice(4),
          s = st[tf],
          F = ft[tf],
          o = s.justClosed || !s.part ? F.last : F.e.step({ t: s.part.t, o: s.part.o, h: s.part.h, l: s.part.l, c: s.part.c }, false);
        if (!o || !o.dir || o.prov || Number.isNaN(o.ext) || Number.isNaN(o.base) || Number.isNaN(o.lvl)) return null;
        return { key: `F${o.dir}|${o.ext}|${o.base}`, dir: o.dir, L: levelsOf(o, card.ind), o };
      }
      if (k.startsWith("patterns@")) {
        const P = pt[k.slice(9)],
          p = P && P.m.pat;
        return p ? { key: p.key, dir: p.dir, L: { fs: p.fs, 100: p[100], top: p.top } } : null;
      }
      const o = bp;
      if (!o || !o.dir || o.prov || Number.isNaN(o.ext) || Number.isNaN(o.base) || Number.isNaN(o.lvl)) return null;
      return { key: `${o.dir}|${o.ext}|${o.base}`, dir: o.dir, L: levelsOf(o, card.ind), o };
    }
    function levelBar(i, r) {
      const S = Object.fromEntries([...uses].map(k => [k, setupOf(k)])),
        at = ([k, l]) => (S[k] ? S[k].L[l] : NaN),
        // card.dirFrom "ms": the weekly market structure sets the direction; a setup the other way gets no order
        msDir = () => (bp && bp.structure) || 0,
        dirTo = (from, a) => (card.dirFrom === "ms" ? (msDir() === a.dir ? a.dir : 0) : tpRef ? Math.sign(at(tpRef) - from) || 0 : card.entry.side === "against" ? -a.dir : a.dir), // NaN take profit: 0, no trade
        ph = (steps[0] && steps[0].phase) || [],
        ctxBad = d => (ph.length && (!bp || !ph.includes(bp.phase))) || (card.dirFrom === "ms" && msDir() !== d) || !critOk(bp, d),
        // card.entry.in618: a weekly pattern's FS only counts while it lies within the Blueprint's 61.8 zone (61.8 to the fib base)
        notIn618 = h => card.entry.in618 && h.ind === "patterns@W1" && h.k === "fs" && !(bp && Math.min(bp.lvl, bp.base) <= h.v && h.v <= Math.max(bp.lvl, bp.base)),
        perLevel = !!card.entry.perLevel; // a trade per level of a setup (FS and 100 each), not one per setup
      for (const k of uses) {
        const a = S[k],
          T = trk[k];
        if (!a || a.key === T.key) continue;
        T.key = a.key;
        T.done = !perLevel && T.used.has(a.key); // the live bar can change a setup and change it back: still one trade per setup
        T.levels = eRefs
          .filter(x => x[0] === k && !(perLevel && T.used.has(`${a.key}|${x[1]}`)))
          .map(x => ({ k: x[1], v: a.L[x[1]], d: Number.isFinite(a.L[x[1]]) ? dirTo(a.L[x[1]], a) : 0 }))
          .filter(x => Number.isFinite(x.v) && x.d && x.d * (r[1] - x.v) > 0);
      }
      if (market) {
        const a = S[anchor],
          T = trk[anchor];
        // waits (no count) until the criteria hold and no position is open
        if (!a || T.done || out(r[0]) || busy(i)) return;
        const dir = dirTo(r[1], a);
        if (!dir || ctxBad(dir)) return;
        T.done = true;
        T.used.add(a.key);
        return open(i, r, S, at, anchor, "market", r[1], dir);
      }
      const prevC = i > 0 ? h1[i - 1][4] : r[1],
        hits = [];
      for (const k of uses) {
        const T = trk[k];
        if (!S[k] || T.done || !T.levels.length) continue;
        const hs = T.levels.filter(x => (x.d > 0 ? r[3] <= x.v : r[2] >= x.v)).sort((a, b) => Math.abs(prevC - a.v) - Math.abs(prevC - b.v));
        if (!hs.length) continue;
        if (perLevel) {
          for (const h of hs) T.used.add(`${S[k].key}|${h.k}`), hits.push({ ...h, ind: k });
          T.levels = T.levels.filter(x => !hs.includes(x));
        } else {
          T.done = true;
          T.used.add(S[k].key);
          hits.push({ ...hs[0], ind: k });
        }
      }
      hits.sort((a, b) => Math.abs(prevC - a.v) - Math.abs(prevC - b.v));
      for (const h of hits) {
        if (out(r[0])) return;
        if (ctxBad(h.d) || notIn618(h)) {
          skipped.filtered++;
          continue;
        }
        if (busy(i)) {
          skipped.open++;
          continue;
        }
        open(i, r, S, at, h.ind, h.k, h.d > 0 ? Math.min(r[1], h.v) : Math.max(r[1], h.v), h.d);
      }
    }
    function open(i, r, S, at, src, level, entry, dir) {
      const X = X0,
        pip = pipOf(entry);
      let target = tpRef ? at(tpRef) : null,
        stop;
      if ((S0.kind || "rr") === "rr") stop = Number.isFinite(target) ? entry - (target - entry) / (X.rr || 3) : NaN; // target - entry already carries the direction
      else if (S0.kind === "pips") stop = entry - dir * (S0.pips || 0) * pip;
      else stop = at(slRef) - dir * (S0.buffer || 0) * pip;
      if (!tpRef) target = entry + dir * (X.r || 2) * Math.abs(entry - stop);
      if (!Number.isFinite(stop)) return void skipped.noStop++;
      if (!Number.isFinite(target) || dir * (entry - stop) <= 0 || dir * (target - entry) <= 0) return void skipped.badStop++;
      const risk = Math.abs(entry - stop),
        reward = Math.abs(target - entry) / risk;
      if (X.minR > 0 && reward < X.minR) return void skipped.lowR++;
      let beLvl = beMode === "r" && X.be > 0 ? entry + dir * X.be * risk : beRef ? at(beRef) : null;
      if (!Number.isFinite(beLvl) || dir * (beLvl - entry) <= 0 || dir * (target - beLvl) <= 0) beLvl = null;
      const B = bp,
        Lb = S.blueprint && S.blueprint.L,
        pk = src.startsWith("patterns@") ? src : [...uses].find(k => k.startsWith("patterns@") && S[k]),
        Lp = pk && S[pk] && S[pk].L,
        ctx = [{ ...(B ? { phase: B.phase, dir: B.dir, structure: B.structure, trend: B.trend } : {}), ...(bpOn && B ? { lv: levelStates(lv, B, card.ind) } : {}), ...bmCtx(), ...(msTfs.length ? { ms: msFacts(dir) } : {}) }],
        lvAt = {
          level,
          src,
          ...(Lb ? { l618: S.blueprint.o.lvl, l100: Lb[100], lbase: S.blueprint.o.base, boc: Lb.boc, ext: Lb.ext, fc1: Lb.fc1, fc2: Lb.fc2 } : {}),
          ...(Lp ? { psrc: pk, fs: Lp.fs, p100: Lp[100], top: Lp.top } : {}),
          beLvl,
          reward,
        };
      if (dir > 0 ? r[3] <= stop : r[2] >= stop) {
        busyUntil = Math.max(busyUntil, i + 1);
        trades.push({ t: r[0], dir, entry, stop, target, exitT: r[0], exit: stop, how: "sl", r: -1, amb: dir > 0 ? r[2] >= target : r[3] <= target, j: i + 1, ctx, ...lvAt });
        return;
      }
      const x = simulate(h1, i + 1, dir, entry, stop, target, beLvl);
      busyUntil = Math.max(busyUntil, x.j);
      trades.push({ t: r[0], dir, entry, stop, target, ...x, ctx, ...lvAt });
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

  return { TFS, KEY, IND, LEVEL_STATES, levelsOf, levelStep, bmStep, lineStep, meets, subMonths, nyOffset, resample, simulate, run, summary, pipOf };
})();
if (typeof module !== "undefined" && module.exports) module.exports = Backtest;
