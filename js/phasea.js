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
  // closed candles). It turns on the BOS itself (user, 2026-12-08: "weekly turned bearish on the BOS but the LL just
  // hasn't been confirmed yet"): from the close under the last HL / LL, or above the last LH / HH, not only once the
  // new swing is confirmed (the engine's msEarly). Per timeframe, as spans in time:
  // ms(weekly, monthly) -> { "12M" | "6M" | "3M" | "M" | "W": [{ dir (1 | -1), from, to (Infinity = now) }] }
  const MS_TF = { "12M": mo => months(mo, 12), "6M": mo => months(mo, 6), "3M": mo => months(mo, 3), M: mo => months(mo, 1), W: (mo, wk) => weeks(wk) };
  function ms(wk, mo) {
    const out = {};
    for (const [tf, get] of Object.entries(MS_TF)) {
      const bars = get(mo, wk),
        dirs = PE.run(bars).msEarly,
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
  // result is out.live (out.liveTap: the week that tapped it); out.taps: the same for every closed candle while it ran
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
      ref = Infinity, // the current move's lowest point: the lowest close since the last higher swing high
      refK = -1, // its candle
      hi = -Infinity; // the last swing high's close
    // traced back from that low: only the structures before it (a bounce after it is the current move, not a leg back)
    const pick = (lo = ref, loK = refK) =>
      pv
        .filter(q => q.k < loK && q.away)
        .slice(-legs)
        .filter(q => q.p > lo)
        .reduce((m, q) => (!m || q.p < m.p ? q : m), null);
    // a candle while it runs, the candles before it closed: the CS from those, tapped by its wick (its weeks in ws, in
    // order). tapT: the week that tapped it (null: not tapped, or tapped before). down: its own close counts too (the
    // running candle now; a closed one's close is not known while it runs)
    const view = (live, ws, n, down) => {
      const last = bars[n - 1].c,
        cs = down && run === 1 && last > hi && live.c < last ? pick(live.c, n) : pick(),
        q = cs && { ...cs };
      let tapT = null;
      if (q?.away)
        for (const s of ws?.length ? ws : [live]) {
          const was = q.tapped;
          step(q, s);
          if (q.tapped && !was) tapT = s.t;
        }
      return { cs: cs && { p: cs.p, t: cs.t, tapped: !!q.tapped }, room: !cs || !q.tapped, tapT: q?.tapped ? tapT : null };
    };
    out.taps = []; // per candle: the week its wick tapped the CS while it ran (room is gone from then, not from its close)
    bars.forEach((b, i) => {
      out.taps.push(i ? view(b, subs?.[i], i, false).tapT : null);
      const p = bars[i - 1],
        dd = p ? Math.sign(b.c - p.c) : 0;
      if (dd) {
        if (run && dd !== run) {
          pv.push({ p: p.c, t: p.t, k: i - 1, bot: Math.min(p.o, p.c), away: false, tapped: false });
          // a higher swing high (the bullish scenario) starts a new move down: its low is traced from here (user,
          // 2026-12-07: a pullback from the top has that top as its CS, not the structures before the older swing
          // low). A lower high is a bounce inside the move: its low and its CS stay (user, 2026-12-07: a dip after
          // tapping the CS must not hand the CS to the next structure up)
          if (run === 1) {
            if (p.c > hi) (ref = Infinity), (refK = -1);
            hi = p.c;
          }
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
    // the running candle pulling back (under the last close after a rise to a higher high: that close is the top): its
    // close is the low the CS is traced from, so a structure under it is not in the way up (user, 2026-12-07: the CS
    // can't be under the pullback's lowest close). A running candle under the move's low traces nothing new: the
    // structures it would leave are only known at its close (user, 2026-12-07, SLM: an open 3M candle under the low
    // made a 2022 structure the CS)
    if (live && bars.length) {
      const { tapT, ...v } = view(live, subs?.live, bars.length, true);
      (out.live = v), (out.liveTap = tapT);
    }
    return out;
  }
  const ROOM_TF = { "3M": MS_TF["3M"], M: MS_TF.M };
  // room(weekly, monthly, legs) -> { "3M" | "M": { spans: [{ dir (1 room, -1 none), from, to }], now: counter's last } }
  function room(wk, mo, legs) {
    const out = {};
    for (const [tf, get] of Object.entries(ROOM_TF)) out[tf] = roomOn(get(mo, wk), wk, legs);
    return out;
  }
  // the same for any candles (each with its end; bars.live: the running one, if any) and the finer candles inside them
  // (the Forex Lab: daily candles, 4H inside) -> { spans, csAt, now }
  function roomOn(bars, wk, legs) {
    {
      const // the finer candles inside each candle (the running one too), in one pass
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
      // a tap inside a candle counts from its week on (user, 2026-12-07: TMUS, the monthly CS tapped in November was
      // only known at the month's close), the rest at the candle's close
      bars.forEach((b, i) => {
        if (cs.taps[i] != null) put(-1, cs.taps[i]);
        put(cs[i].room ? 1 : -1, b.end);
      });
      // the running candle (a tap in it counts now): from its week, else from the candle's start
      if (cs.live) put(cs.live.room ? 1 : -1, !cs.live.room && cs.liveTap != null ? cs.liveTap : bars.live.t);
      // the CS over time: from each candle's end (the running one: its start), the end of the CS's candle and its price
      // (null: none)
      const endT = new Map(bars.map(b => [b.t, b.end])),
        csAt = bars.map((b, i) => ({ t: b.end, end: cs[i].cs ? endT.get(cs[i].cs.t) : null, p: cs[i].cs?.p ?? null }));
      if (cs.live) csAt.push({ t: bars.live.t, end: cs.live.cs ? endT.get(cs.live.cs.t) : null, p: cs.live.cs?.p ?? null });
      return { spans, csAt, now: cs.live || cs[cs.length - 1] || null };
    }
  }
  // Weekly patterns (user, 2026-12-07; Phase A's weekly step), inner and outer swings alike: a BM while it is live
  // (from the week it appears until it ends), an IHS while it is live (from the first break until it completes or is
  // invalidated). It has to form at the zone (user, 2026-12-07): its low (BM: L1, IHS: the head) in the period, which
  // narrow checks through `low`. weekly(weekly, kinds ["BM", "IHS"]) -> [{ dir: 1, from, to (Infinity = now), low (its
  // low week's start), kind, lvls: where a limit sits, from when [{ t, p }]: a BM's FS, an IHS's S1 (the body edge of each
  // shoulder zone, from the week it is there), max (user, 2026-12-09, as the Forex Lab's 4H max size: only its last
  // leg counts): a number, or { BM, IHS } (0 = any): the most weeks a BM may take from L1 to the week it appears, an IHS
  // from its head to the week of its first break; max.IHSlive (user, 2026-12-09: an entry seven months after the head
  // is "way too long"): the most weeks an IHS counts for after its first break (0 = until it completes or fails); ro: the IHS options (PatternsEngine: kinks, kinkPace,
  // pullbacks); to draw it: a BM's pts [[week, price]: start, H1, L1, top], an IHS's head
  // [week, price] and zones [{ t (the shoulder candle), zb, zw }] }], by from
  const wkRuns = new WeakMap(); // weekly candles -> the pattern runs per settings: asked for again with other kinds
  function weekly(wk, kinds, max = 0, ro = {}) {
    const bars = weeks(wk),
      at = k => (k == null ? Infinity : bars[k].end),
      out = [],
      runs = wkRuns.get(wk) || (wkRuns.set(wk, {}), wkRuns.get(wk));
    for (const inner of [false, true]) {
      const r = (runs[`${inner}:${JSON.stringify(ro)}`] ||= PE.run(bars, { inner, ...ro })),
        mB = +(max?.BM ?? max) || 0,
        mI = +(max?.IHS ?? max) || 0,
        mL = +max?.IHSlive || 0;
      if (kinds.includes("BM")) for (const p of [...r.live, ...r.ended]) if (p.dir === 1 && (!mB || p.at - p.l1 <= mB)) out.push({ dir: 1, kind: "BM", from: at(p.at), to: at(p.end), low: bars[p.l1].t, k: p.at, lvls: [{ t: at(p.at), p: p.fs }], pts: [[p.st, p.sw], [p.h1, p.h1w], [p.l1, p.p100], [p.topT, p.top]].map(([k, v]) => [bars[k].t, v]) });
      if (kinds.includes("IHS")) for (const x of [...r.revs, ...r.revDone]) if (x.k === -1 && (!mI || x.at - x.headT <= mI)) out.push({ dir: 1, kind: "IHS", from: at(x.at), to: at(mL && x.at + mL < bars.length ? Math.min(x.end ?? Infinity, x.at + mL) : x.end), low: bars[x.headT].t, k: x.at, lvls: x.zones.map(z => ({ t: at(z.at), p: z.zb })), head: [bars[x.headT].t, x.head], zones: x.zones.map(z => ({ t: bars[z.s1T].t, zb: z.zb, zw: z.zw })) });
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
  // with room on: a weekly pattern dies once room is lost after its low (user, 2026-12-07, DLHC: the flow is 6M BM FS / 100, room 3M, room M,
  // then a weekly pattern, invalid once the room gets filled; only after price trades lower does room come back, and
  // then a new weekly pattern has to form there). So when room comes back, the old pattern stays dead.
  const roomLost = (r, t) => r.spans.find(q => q.dir === -1 && q.from > t)?.from ?? Infinity;
  const afterCS = (ws, rooms) =>
    ws
      .map(s => ({ ...s, to: Math.min(s.to ?? Infinity, ...rooms.map(r => roomLost(r, s.low))) }))
      .filter(s => s.from < s.to); // (no check that its low came after the CS: user, 2026-12-07, and it changed no trade)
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

  // the BOC of a timeframe's own structure over time (user, 2026-12-07, a take-profit level): while its MS is bullish,
  // the body top of the candle that made the high: the highest high of the leg up, from the low before the last
  // confirmed HH (the lowest low since the HH before it) up to this candle, so a higher one before it is confirmed
  // counts (user, 2026-12-07, TSLA 3M 2022). bocs(monthly, n months) -> [{ t (from that candle's close), p (null: MS
  // not bullish) }]
  function bocs(mo, n) {
    const bars = months(mo, n),
      r = PE.run(bars);
    let dir = 0;
    return bars.map((b, i) => {
      if (r.ms[i]) dir = r.ms[i];
      const hs = dir === 1 ? r.hhs.filter(h => h.at <= i) : [],
        hh = hs[hs.length - 1];
      if (!hh) return { t: b.end, p: null };
      let lo = hs.length > 1 ? hs[hs.length - 2].t : 0;
      for (let j = lo + 1; j <= hh.t; j++) if (bars[j].l < bars[lo].l) lo = j;
      let k = lo;
      for (let j = lo + 1; j <= i; j++) if (bars[j].h > bars[k].h) k = j;
      return { t: b.end, p: bocOf(bars, k) };
    });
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
  //   BM: each 6M BM (closed 6M candles) from the close of the 6M candle that makes it (leg 3 closing above H1) until
  //   it ends (its BOS, the next HH replacing it, or the next BM forming from its top; the end of that 6M candle), open
  //   while it is live.
  //   + a variant (FS, 100), each on its own: within the BM, from the first weekly touch of that level after the BM is
  //   seen, until a 6M close under the level or a weekly touch of the BOC (body top of the BM's top 6M candle; after the
  //   touch only, the top is still forming before it), or the BM's end.
  // periods(weekly, monthly, { inner, lvls: [] (BM) | ["FS", "100"] }) -> [{ key, lvl, price, from, to, why, boc, seenK, six, bm }],
  // newest first; to = Infinity: valid now
  const periods = (wk, mo, o) => periodsOn(sixMonths(mo), wk, o);
  // the same rules on any pair of timeframes (the Forex Lab: a weekly continuation, touches on the 4H): six = the
  // pattern's closed candles (each with its end; .live = the running one, if any), wk = the candles a touch is read
  // on. tf names the pattern's timeframe in `why`, sub = one touch candle's length, slack = how far a touch candle
  // may start before the pattern candle it is in (a week starts before the 1st of the month)
  // lvls may hold "FIB" too (user, 2026-12-08: how far the correction has to come), with fib = 0-100: a level of the
  // pattern like the FS and the 100, under the same rules. 0 = the top as it stood at the touch (the body close the
  // rules above take as the top), 100 = the pattern's 100; its price is set at the touch, per pullback
  // zone: the fib level opens the whole zone under it, so a close under it does not end the period
  function periodsOn(six, wk, { inner = false, lvls = [], fib = 0, zone = false, tf = "6M", sub = 7 * 864e5, slack = 3 * 864e5, wick3 = false, reBoc = false } = {}) {
    const r = PE.run(six, { inner, wick3 }),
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
      // from the close that makes it (user, 2026-12-07: not from leg 1, so no entries in leg 2 before it is there)
      if (!lvls.length && seen < bmEnd) out.push({ key: `BM@${start}`, lvl: "BM", price: null, from: seen, to: bmEnd, why: endWhy ? `${tf} BM ended (${endWhy})` : "", boc, seenK: p.at, six, bm });
      // the 6M candles with the running one, for a top made in it
      const S = six.live ? [...six, six.live] : six,
        l1T = six[p.l1].t;
      // FS periods are worked out with the 100 too: a 100 period that an FS one turned into carries on its start (below)
      for (const lvl of lvls.includes("100") && !lvls.includes("FS") ? ["FS", ...lvls] : lvls) {
        let price = lvl === "FS" ? p.fs : p.p100;
        // the fib level with the top as it stands at touch candle j (the same top as below)
        const fibAt = j => {
          let kT = -1,
            top = -Infinity;
          for (let k = p.l1; k < six.length && endOf(k) <= wk[j].t; k++) if (kT < 0 || six[k].c > six[kT].c) kT = k;
          if (kT >= 0) top = six[kT].c;
          else for (let q = j; q >= 0 && wk[q].t >= l1T - sub; q--) if (wk[q].c > top) top = wk[q].c;
          return top - (fib / 100) * (top - p.p100);
        };
        // one period per pullback to the level: from a weekly touch, with the top as it stood then (below); a weekly close above that top ends it (user, 2026-12-07: the pullback is over, leg 3 goes
        // on), and the next touch starts another
        let i = wk.findIndex(w => w.t >= seen);
        while (i >= 0 && i < wk.length) {
          const t0 = lvl === "FIB" ? wk.findIndex((w, j) => j >= i && (w.t >= bmEnd || w.l <= fibAt(j))) : wk.findIndex((w, j) => j >= i && w.l <= price);
          if (t0 < 0) break;
          const from = wk[t0].t;
          if (from >= bmEnd) break;
          if (lvl === "FIB") price = fibAt(t0);
          let top = -Infinity,
            topW = null;
          // the top is a 6M body close (user, 2026-12-07), as a structure is: the highest close of the 6M candles since
          // L1 closed by the touch (none yet: the highest weekly close)
          let kTop = -1;
          for (let k = p.l1; k < six.length && endOf(k) <= from; k++) if (kTop < 0 || six[k].c > six[kTop].c) kTop = k;
          if (kTop >= 0) (top = six[kTop].c), (topW = { t: endOf(kTop) - sub }); // its last week: where it closed
          else {
            for (let j = 0; j <= t0; j++) if (wk[j].t >= l1T - sub && wk[j].c > top) (top = wk[j].c), (topW = wk[j]);
            kTop = Math.max(p.l1, S.findLastIndex(b => b.t <= topW.t + slack));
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
              // reBoc (the Forex Lab; user's trades, 2026-12-08, AUDJPY 2026-09: a 100 trade on plan two weeks after
              // an earlier pullback to it had reached the BOC): that pullback is over, the next touch starts another
              (to = w.t), (why = "BOC touch"), reBoc && (next = j);
              break;
            }
            if (w.c > top) {
              (to = w.t), (why = "new high"), (next = j);
              break;
            }
          }
          for (let k = p.at + 1; k < six.length; k++)
            if (endOf(k) > from && six[k].c < price && !(zone && lvl === "FIB")) {
              if (endOf(k) < to) (to = endOf(k)), (why = `${tf} close under ${lvl}`), (next = -1);
              break;
            }
          if (bmEnd < to) (to = bmEnd), (why = `${tf} BM ended (${endWhy})`), (next = -1);
          // the chart draws the BM whole (its own top); the BOC starts at this period's top candle
          const seg = { ...bm, boc: bocK, bocT, bocAt: S[kTop].t, topP: top, topW: topW.t };
          if (to > from) out.push({ key: `${lvl}@${from}`, lvl, price, from, to, why, boc: bocK, seenK: p.at, six, bm: seg });
          i = next;
        }
      }
    }
    // the 100 tap doesn't restart the pullback (user, 2026-12-07, NAMS: a weekly IHS formed in the FS period stays valid
    // when price taps the 100): a 100 period that an FS period of the same BM turned into ("100 touch") keeps that FS
    // period's start, so a weekly pattern formed since then still counts for it
    for (const q of out)
      if (q.lvl === "100") {
        const f = out.find(x => x.lvl === "FS" && x.seenK === q.seenK && x.why === "100 touch" && x.to === q.from);
        if (f) q.start = f.start ?? f.from;
      }
    return out.filter(q => q.lvl !== "FS" || lvls.includes("FS")).sort((a, b) => b.from - a.from); // the FS ones worked out for a 100 only go
  }

  // Backtest entries (user, 2026-12-07), apart from the filters: the periods the filters leave say when a setup is
  // valid, the entry what triggers the buy inside that time. All limits, the ones in `on` (the first one filled counts):
  //   "FS" / "100": the period's own 6M level, on a touch
  //   "IHS": the S1 of a weekly IHS (the nearest shoulder zone's body edge), "BM": the FS of a weekly BM; while the
  //   pattern is live, its low inside the period. spans: weekly()'s
  // Stop loss: stop "pat" (the low of the weekly pattern entered on: the IHS head / the BM's L1 wick; a 6M level entry
  // has none and runs without a stop) | "low" (the period's lowest low in the weeks before the entry; none in the
  // period's first week) | "100" / "start" (the 6M BM's 100 / the low its leg 1 started from) | "pct" (pct % under the
  // entry) | "" (none). buf: % under a level stop (not under "pct"), so a wick just through it doesn't count. trig: "touch" (out at the stop
  // straight away) | "close" (a weekly close under it, out at that close) | "m" / "3m" / "6m" (a close of that
  // candle under it, out at that close; six: those candles, months()'s).
  // One trade at a time per period. After a stop-out the period can be entered again if price goes lower (user,
  // 2026-12-07): on a weekly pattern seen after the stop, its low under that stop.
  // Take profit (user, 2026-12-07): a share of the position sold at each key level, the levels as they stand in the
  // entry week. tp: [{ k, f (the share, 0-1) }], k: "BOC6" (the period's 6M BOC) | "FC27" (the -27 of the fib from the
  // BM's high, its top's (H2's) wick as it stood before the entry week: the highest weekly wick since L1, to its 100) | any key of lv (levels from
  // outside as steps in time [{ t, p }]: the M / 3M CS (room()'s csAt), the 3M BOC (bocs())). A level at or under the
  // entry price is passed: its share goes to the next level up. A level that isn't there (p null) sells nothing.
  // Sold on a weekly wick to the level (a week opening above it: at its open), from the week after the entry, in the
  // weeks before the stop takes the rest out.
  // be (user, 2026-12-07: "i normally now go break even at M CS"): a key level (as tp's k); once a week's high reaches
  // it (as it stood in the entry week, above the entry), the stop is at the entry price, always on a touch (from the
  // week after: the order inside a week is not known).
  // On the entry: beAt { k, px } (the level), be (the week it was reached); stopped out after it: why "be".
  // minRatio (user, 2026-12-07): a fill is only taken when its potential gain (to the levels, weighted by their share)
  // is at least this many times its potential loss (to the stop); without a stop or a level above it there is no
  // ratio, so no trade. The limit stays: a later week can still fill it.
  // minUp (user, 2026-12-07): the same, on the potential gain alone: at least this many % above the entry (no level
  // above it: no trade). minUpTop (user, 2026-12-08: "% to highest tp point"): measured to the highest level instead
  // of the weighted average. minRatioTop: the same for the ratio.
  // mkt (user, 2026-12-08: "market order at open"): no limit, `on` is not used. One buy per period, as the setup
  // appears: at the open of the first week after the candle that starts the period (a level period: the week after
  // its touch week, so that week's low is there for the "low" stop; a BM period: the week after the close that makes
  // it). kind "MKT". Not taken there (minUp, minRatio, the stop): no trade in that period.
  // next (user, 2026-12-09: the Screener lists what can be entered now): one more week is added after the last one, at
  // the last close, in which every limit live then counts as filled (at the limit, or at that close if it is under
  // it). An entry in it has next: true and is not traded on: the entry open now, with its stop and levels (tps), after
  // the same checks as any other (the stop, ok, minUp, minRatio)
  // ok (user, 2026-12-09: filters on the stock as it stood at the entry): (hit { t, px }) -> false: not taken, as minUp
  // trail (user, 2026-12-08: "weekly trailing stop ... let me tick a level where it applies"): "entry" or a key level
  // (as be's). From the week that level is reached (as it stood in the entry week, above the entry; "entry": at once)
  // the stop follows the weekly structure up: under the low before each weekly HH confirmed since (its wick, or with
  // trailBody its candle's body; trailBuf: % under it, its own, not buf), lows made from the entry week on, never down. It takes over once it is above the stop in force (the first stop, or the
  // entry price after break even), with the stop's own timing (trig). On the entry: trAt { k, px }, tr (the week it
  // started), trSl (its last level, while it was the stop in force); out on it: why "trail".
  // entries(weekly, periods, { on, spans, stop, pct, buf, trig, six, tp, lv }) -> [{ key, lvl, kind, t (the week), px,
  // sl (null: no stop), xt, xp, why: "stop" (stopped out) | "tp" (all sold at the levels; xt, xp: the last sale),
  // parts: [{ k, t, px, f }] (the sales, if any), rem (the share left after them), tps: [{ k, px, f }] (the levels) }], oldest first. A week opening under
  // the limit fills at its open; a stop gapped through fills at the open too.
  function entries(wk, ps, { on = [], spans = [], stop = "", pct = 0, buf = 0, trig = "touch", six = [], tp = [], lv = {}, minRatio = 0, minUp = 0, minUpTop = false, minRatioTop = false, ok = null, be = "", mkt = false, trail = "", trailBody = false, trailBuf = 0, next = false } = {}) {
    if (next && wk.length) wk = (c => [...wk, { t: wk[wk.length - 1].t + 7 * 864e5, o: c, h: c, l: c, c, next: true }])(wk[wk.length - 1].c);
    const out = [],
      idx = new Map(wk.map((w, i) => [w.t, i])),
      lowP = s => wk[idx.get(s.low)]?.l,
      stepAt = (s, t) => {
        let v = null;
        for (const c of s || []) {
          if (c.t > t) break;
          v = c.p;
        }
        return v;
      };
    // a key level's price for an entry in week j (null: not there)
    // p.ups (optional): the periods of the BM a level up that p runs in (the 6M BM's around a 3M one). Its levels are
    // options too (user, 2026-12-08): on "UFS" / "U100", stop "U100" / "Ustart", tp and be "UBOC" / "UFC27"
    const upAt = (p, t) => p.ups?.find(u => u.from <= t && t < u.to) ?? p.ups?.[0];
    const lvlPx = (k, p, hit, j) => {
      if (k === "UBOC" || k === "UFC27") return (u => (u ? lvlPx(k === "UBOC" ? "BOC6" : "FC27", u, hit, j) : null))(upAt(p, hit.t));
      if (k === "BOC6") return p.boc ?? null;
      if (k !== "FC27") return stepAt(lv[k], hit.t);
      // the fib from the BM's high (its top, H2's wick) to its 100 (user, 2026-12-07: not H1), the top as it stood: the
      // highest weekly wick from L1's 6M candle to the week before the entry (a later top is not known yet)
      const l1T = p.bm?.pts?.[2]?.[0];
      let h2 = -Infinity;
      for (let k = j - 1; k >= 0 && wk[k].t >= l1T; k--) h2 = Math.max(h2, wk[k].h);
      return p.bm?.p100 != null && h2 > p.bm.p100 ? h2 + 0.27 * (h2 - p.bm.p100) : null;
    };
    // the take-profit levels of an entry in week j, lowest first, the passed ones' shares moved up
    const targets = (p, hit, j) => {
      let carry = 0;
      const tg = [];
      for (const g of tp
        .filter(g => g.f > 0)
        .map(g => ({ k: g.k, f: g.f, px: lvlPx(g.k, p, hit, j) }))
        .filter(g => g.px != null)
        .sort((a, b) => a.px - b.px)) {
        if (g.px <= hit.px) carry += g.f;
        else tg.push({ ...g, f: g.f + carry }), (carry = 0);
      }
      return tg;
    };
    // the weekly swing lows a trailing stop steps up to: { t: known from (the close confirming the HH after it), lt: the low's week, p }
    let lows = [];
    if (trail) {
      const W = weeks(wk),
        r = PE.run(W);
      lows = r.hhs
        .map(h => {
          const q = r.msLine.findIndex(m => m.i === h.t && m.p === h.p),
            lo = q > 0 ? r.msLine[q - 1] : null;
          return lo && { t: W[h.at].end, lt: W[lo.i].t, p: (trailBody ? Math.min(W[lo.i].o, W[lo.i].c) : lo.p) * (1 - trailBuf / 100) };
        })
        .filter(Boolean);
    }
    for (const p of [...ps].sort((a, b) => a.from - b.from)) {
      const start = p.start ?? p.from,
        // the limits live in this period: { kind, from, to, at: the level at a time, s: its weekly pattern }
        lims = [];
      if (on.includes(p.lvl) && p.price != null) lims.push({ kind: p.lvl, from: p.from, to: p.to, at: () => p.price });
      for (const u of p.ups || []) if (on.includes("U" + u.lvl) && u.price != null) lims.push({ kind: "U" + u.lvl, from: Math.max(u.from, p.from), to: Math.min(u.to, p.to), at: () => u.price });
      for (const s of spans)
        if (on.includes(s.kind) && !(s.low < start) && s.from < p.to && s.to > p.from)
          lims.push({ kind: s.kind, from: Math.max(s.from, p.from), to: Math.min(s.to, p.to), at: t => s.lvls.reduce((m, l) => (l.t <= t ? Math.max(m, l.p) : m), -Infinity), s });
      if (mkt) lims.splice(0, lims.length, { kind: "MKT", from: p.price != null ? p.from + 1 : p.from, to: p.to, at: () => Infinity });
      let under = null; // after a stop-out: { t, p } only a pattern seen after t with its low under p
      for (let j = wk.findIndex(w => w.t >= p.from); j >= 0 && j < wk.length && wk[j].t < p.to; j++) {
        const w = wk[j];
        let hit = null,
          hs = null;
        for (const L of lims) {
          if (under && !(L.s && L.s.from > under.t && lowP(L.s) < under.p)) continue;
          const lim = L.at(w.t);
          if (w.t >= L.from && w.t < L.to && (w.next || w.l <= lim) && (!hit || Math.min(w.o, lim) > hit.px)) (hit = { key: p.key, lvl: p.lvl, kind: L.kind, t: w.t, px: Math.min(w.o, lim), sl: null }), (hs = L.s);
        }
        if (!hit) continue;
        if (mkt) lims.length = 0; // the one buy of this period
        if (hs) hit.pat = hs; // the weekly pattern entered on
        let lvl = null;
        if (stop === "pat") lvl = hs ? (lowP(hs) ?? null) : null;
        else if (stop === "100") lvl = p.bm?.p100 ?? null;
        else if (stop === "start") lvl = p.bm?.pts?.[0]?.[1] ?? null;
        else if (stop === "U100") lvl = upAt(p, hit.t)?.bm?.p100 ?? null;
        else if (stop === "Ustart") lvl = upAt(p, hit.t)?.bm?.pts?.[0]?.[1] ?? null;
        else if (stop === "low") for (let k = j - 1; k >= 0 && wk[k].t >= start; k--) lvl = Math.min(lvl ?? Infinity, wk[k].l);
        hit.sl = stop === "pct" ? (pct > 0 ? hit.px * (1 - pct / 100) : null) : lvl == null ? null : lvl * (1 - buf / 100);
        // opened under its own stop: no trade. A stop at the entry itself (a limit at the 100 with the stop at the 100)
        // is one on a close under it, not on a touch (user, 2026-12-08)
        if (hit.sl != null && (trig === "touch" ? !(hit.sl < hit.px) : hit.sl > hit.px)) continue;
        if (ok && !ok(hit)) continue;
        const tg = targets(p, hit, j);
        if (minUp > 0) {
          const tf = tg.reduce((m, g) => m + g.f, 0);
          if (!tf || ((minUpTop ? Math.max(...tg.map(g => g.px)) : tg.reduce((m, g) => m + g.f * g.px, 0) / tf) / hit.px - 1) * 100 < minUp) continue;
        }
        if (minRatio > 0) {
          const tf = tg.reduce((m, g) => m + g.f, 0);
          if (hit.sl == null || !tf || ((minRatioTop ? Math.max(...tg.map(g => g.px)) : tg.reduce((m, g) => m + g.f * g.px, 0) / tf) - hit.px) / (hit.px - hit.sl) < minRatio) continue;
        }
        out.push(hit);
        if (tg.length) hit.tps = tg.map(g => ({ ...g })); // the levels it aims for, for whoever draws it
        if (w.next) {
          hit.next = true;
          break;
        }
        const bePx = be ? lvlPx(be, p, hit, j) : null,
          parts = [],
          candle = trig !== "touch" && trig !== "close";
        if (bePx > hit.px) hit.beAt = { k: be, px: bePx };
        const trPx = trail && trail !== "entry" ? lvlPx(trail, p, hit, j) : null;
        if (trail === "entry" || trPx > hit.px) hit.trAt = { k: trail, px: trail === "entry" ? hit.px : trPx };
        if (trail === "entry") hit.tr = hit.t;
        // week by week from the entry: the stop first (a touch, a weekly close: the order inside a week is not known,
        // so the worse one), then the levels reached (not in the entry week: its high may be from before the fill),
        // then a candle's close under the stop (its last week: the close comes after everything in it)
        let x = null,
          sl = hit.sl,
          rem = 1,
          ts = null, // the trailing stop's level, once there is one
          trl = false; // it is the stop in force
        for (let k = j; k < wk.length && rem > 1e-9 && (sl != null || tg.length || hit.beAt || hit.trAt); k++) {
          const b = wk[k];
          if (hit.tr != null) {
            for (const q of lows) if (q.t <= b.t && q.lt >= hit.t) ts = Math.max(ts ?? -Infinity, q.p);
            if (ts != null && ts > (hit.be != null ? hit.px : (sl ?? -Infinity))) (sl = ts), (trl = true);
          }
          // at break even: always on a touch (user, 2026-12-07), whatever the stop's own timing
          if (hit.be != null && !trl) {
            if (b.l <= hit.px) {
              x = { xt: b.t, xp: Math.min(b.o, hit.px) };
              break;
            }
          } else if (sl != null && !candle && (trig === "touch" ? b.l <= sl : b.c < sl)) {
            x = { xt: b.t, xp: trig === "touch" ? Math.min(k === j ? hit.px : b.o, sl) : b.c };
            break;
          }
          if (k > j) {
            while (tg.length && rem > 1e-9 && b.h >= tg[0].px) {
              const g = tg.shift(),
                f = Math.min(g.f, rem);
              parts.push({ k: g.k, t: b.t, px: Math.max(b.o, g.px), f });
              rem -= f;
            }
            // break even: the level reached, the stop is at the entry from here on
            // (a trailing stop already above the entry stays the stop)
            if (hit.beAt && hit.be == null && b.h >= hit.beAt.px) {
              hit.be = b.t;
              if (!(trl && sl > hit.px)) (sl = null), (trl = false);
            }
            if (hit.trAt && hit.tr == null && b.h >= hit.trAt.px) hit.tr = b.t;
          }
          if (sl != null && candle && rem > 1e-9) {
            const c = six.find(q => q.end > b.t && q.end <= (wk[k + 1]?.t ?? Infinity));
            if (c && c.c < sl) {
              x = { xt: c.end, xp: c.c };
              break;
            }
          }
        }
        if (trl) hit.trSl = sl; // where the trailing stop stood last, for whoever draws it
        if (parts.length) (hit.parts = parts), (hit.rem = rem > 1e-9 ? rem : 0);
        if (hit.rem === 0) {
          Object.assign(hit, { xt: parts[parts.length - 1].t, xp: parts[parts.length - 1].px, why: "tp" });
          break;
        }
        if (!x) break;
        Object.assign(hit, x, { why: trl ? "trail" : hit.be ? "be" : "stop" });
        under = { t: x.xt, p: hit.sl };
        while (j + 1 < wk.length && wk[j + 1].t <= x.xt) j++;
      }
    }
    return out;
  }

  // Capital (user, 2026-12-07): the entries of all tickers taken in time order with one account, as whole shares.
  // portfolio(entries [{ tk, t, px, xt?, xp? }], { capital, maxPer (amount per position), maxOpen (positions at once,
  // 0 = no limit) }) -> { rows: [{ ...entry, sh, cost, skip }], cash }
  //   skip: "" (taken) | "held" (the ticker is already in the account) | "full" (maxOpen reached) | "cash" (not enough
  //   for one share). An entry with an exit (xt, xp) gives its money back from then on (a take-profit sale, parts, its
  //   share of it), and frees its place; without one it stays open, and cash is what is left after the last entry. Entries of the same week go by ticker.
  // over (user, 2026-12-07): how far (a fraction) the position may go over maxPer to buy one share more than fits (also
  // the first one), as long as the cash covers it. A skip: "held", "full", "cash" (the cash doesn't buy a share) or
  // "small" (the position size doesn't buy one)
  // Whole shares sold too (user, 2026-12-07): each level sells its share of the position rounded to whole shares (the
  // rounding carried over, so they add up); a taken row's parts get n (shares) and f = n / sh, its rem the shares left
  // over sh, and out (if the entry has one, with now) follows.
  // add (user, 2026-12-08: "if we added like 100 every month"): { amt, every (ms), to } money put in at each `every`
  // after the first entry, up to `to` (now); pct: the max per position as a share of the money put in so far (the
  // capital and what was added) in place of maxPer. -> also added (the total) and from (the first entry: the count's start)
  // rnd (user, 2026-12-08: "test that taken order is not lucky"): a random function; entries of the same week then go
  // in random order, not by ticker
  function portfolio(entries, { capital = 0, maxPer = Infinity, maxOpen = 0, over = 0, add = null, pct = 0, rnd = null } = {}) {
    let cash = capital,
      added = 0,
      nAdd = 0;
    const open = [],
      due = [], // money coming back: the take-profit sales and the exit { t, amt }
      rows = [],
      sorted = rnd
        ? entries
            .map(e => [e, rnd()])
            .sort((a, b) => a[0].t - b[0].t || a[1] - b[1])
            .map(x => x[0])
        : [...entries].sort((a, b) => a.t - b.t || (a.tk < b.tk ? -1 : 1)),
      from = sorted[0]?.t,
      dep = t => {
        const n = add ? Math.max(0, Math.floor((t - from) / add.every)) : 0;
        if (n > nAdd) (cash += (n - nAdd) * add.amt), (added += (n - nAdd) * add.amt), (nAdd = n);
      };
    for (const e of sorted) {
      dep(e.t);
      if (pct > 0) maxPer = pct * (capital + added);
      for (let k = due.length - 1; k >= 0; k--) if (due[k].t <= e.t) (cash += due[k].amt), due.splice(k, 1);
      for (let k = open.length - 1; k >= 0; k--) if (open[k].xt != null && open[k].xt <= e.t) open.splice(k, 1);
      let sh = Math.floor(Math.min(maxPer, cash) / e.px);
      if (over > 0 && (sh + 1) * e.px <= Math.min(maxPer * (1 + over), cash)) sh++;
      const skip = open.some(q => q.tk === e.tk) ? "held" : maxOpen && open.length >= maxOpen ? "full" : sh >= 1 ? "" : cash >= e.px ? "small" : "cash",
        row = { ...e, sh: skip ? 0 : sh, cost: skip ? 0 : sh * e.px, skip };
      if (!skip && e.parts) {
        let cum = 0,
          done = 0;
        row.parts = e.parts.map(q => {
          const n = Math.round(sh * (cum += q.f)) - done;
          done += n;
          return { ...q, n, f: n / sh };
        });
        row.rem = (sh - done) / sh;
        if (e.out != null) row.out = row.parts.reduce((m, q) => m + q.f * q.px, 0) + row.rem * (e.xt != null ? e.xp : e.now);
      }
      if (!skip) {
        (cash -= row.cost), open.push(row);
        for (const q of row.parts || []) due.push({ t: q.t, amt: sh * q.f * q.px });
        if (e.xt != null) due.push({ t: e.xt, amt: sh * (row.rem ?? 1) * e.xp });
      }
      rows.push(row);
    }
    for (const q of due) cash += q.amt; // sold after the last entry
    if (add && sorted.length) dep(add.to ?? Date.now());
    return { rows, cash, added, from };
  }

  return { run, sixMonths, months, periods, periodsOn, ms, msNow, narrow, counter, room, roomOn, weekly, afterCS, bocs, entries, portfolio };
})();
if (typeof module !== "undefined") module.exports = PhaseA;
