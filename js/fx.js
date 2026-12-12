/* Forex engine: built from the Glossary of the definitions doc (2026-12-09), not a port of the older engines.
 * Pure and deterministic, fed closed candles one at a time, no look-ahead. Browser (global FxEngine) and Node (tests).
 * Bars: { t (ms), o, h, l, c }, one timeframe per engine. Read as no-gap candles: each opens at the previous close, so
 * a candle's colour is its close against the previous close and a body edge is a close.
 *
 * STRUCTURE (one "machine"; the outer one reads all history)
 *   Bullish MS: HHs and HLs. A new HH needs a close above the last HH's wick; it is set on the first down candle after
 *   that run (its wick: the highest high of the leg). The HL is the lowest low between two HHs (wick, and lowest body).
 *   BOS: the first close below the last HL's wick turns the MS bearish (after a BOS, before the first HL: the low the
 *   break came from). Bearish is the mirror. Trend: the last time there were 2 HHs or 2 LLs in a row.
 *   BOC: the first down candle after a new HH, at its body top (bearish: first up candle after a new LL, body bottom).
 *   Inner: the same rules, read from every candle: each candle starts its own read, which runs on with no cut-off at
 *   an outer HH / LL, and a pattern more than one read finds counts once (user, 2026-12-11: "work backwards from every
 *   candle"; two fixed starting points before that found about half as many). Reads that come to stand the same are
 *   merged, so only a few dozen run at a time.
 *
 * CONTINUATION (BM; BW is the mirror). a = H1, b = L1, c = H2.
 *   Valid: leg 3 closes above H1's wick (H2 need not be confirmed). FS = H1's body top, 100 = L1's body low.
 *   H2 and its BOC are set on the first down candle; fib: H2's wick (0) to L1's body (100), with 61.8, -27 FC, -68 FC.
 *   Zone of interest: FS to 100 (opts.zone "618": from the 61.8). New action: a wick lower than leg 4's lowest wick so
 *   far, once in the zone. Fakeout: a close between the 100 and L1's wick, and the next close back above the 100.
 *   Ends: a close below L1's wick (BOS); a touch of the BOC after the zone, until a new action (dormant); a close above
 *   H2's wick (done: the next continuation takes over). An inner pattern never ends an outer one.
 *
 * REVERSAL (IHS; HS is the mirror)
 *   Left shoulder (S1): L1 of an outer or inner BW. Head: the lowest body after it, under the shoulder's body.
 *   Neck: the highest body top between shoulder and head. Valid (user, 2026-12-10): always a close above the neck, with
 *   a BOS or an SoM. BOS is only ever the outer structure's: the outer MS has turned to the reversal's side at or
 *   after the head (on this candle counts). SoM: the leg up, from the head to the close above the neck, took no more
 *   candles than the leg before it, down from the neck to the head. With the outer MS already on its side before the
 *   head (a pullback) there is no BOS to come: it needs the SoM. One confirmed by SoM becomes BOS (bosAt) when the
 *   outer structure turns while it is live. The inner break rule has no say in this.
 *   opts.som -1 / 0 / 1 sets how many candles the leg up may take against the leg down: at least one fewer, the same
 *   (the default), one more.
 *   Double head: before the neck breaks for the first time, a later wick (not the candle right after the head) under
 *   the head's body close with no close under it.
 *   S1 zone: the shoulder's body low to its wick (an IC shoulder: the IC's whole body). More shoulders of the same head
 *   add zones as their necks break. Fib: the wick of the new high after the head (0) to the head's body (100).
 *   S2: the first wick into the zone of interest (the nearest S1 zone; opts.revZone "618": the 61.8). The new high is
 *   fixed then: it is the BOC. New action: a wick lower than S2's lowest wick so far.
 *   Ends: a close under the head's body (invalid); a touch of the BOC after S2, until a new action (dormant); a close
 *   above the new high's wick after S2 (done: the BM it forms takes over); a BM appearing with its 100 above the neck
 *   (expired). No fakeout.
 *
 * FIB (per machine): set on each new HH (0 = its wick, 100 = the body low of the HL it came from; after a BOS the body
 *   low of the last LL). State: waiting -> active on a touch of the 61.8 -> done on a touch of the BOC; a BOS drops it.
 *
 * ROOM: the CS for longs is the closest structure above: the FS of a BW or the S1 zone of an HS (shorts: FS of a BM,
 *   S1 zone of an IHS), outer or inner, for as long as that pattern has not been broken (BW: a close above H1's wick;
 *   HS: a close above the head): a broken one is a reversal on that timeframe, no longer against the trade.
 *   Tapped: a wick reaches it; room is gone (filled). A new action (a wick beyond the extreme
 *   before the tap) brings it back; a tapped CS does not hand over to the next one. The BOC of the outer
 *   structure's own pullback is a room level too (same tap and new action): the nearer of it and the CS counts.
 *   Neither: room. A candle that both taps a level and makes the new action: the order inside it decides (lf, from a
 *   lower timeframe): tap first, then the new action: free; the other way round, or not known: tapped.
 *
 * run(bars, opts) -> { bars, points, bos, conts, revs }
 *   bars[i]: { t, ms, trend, hh, base (the structural level: its wick; baseB: its body), boc, fib, room: { up, dn }, live }
 *     live: the patterns live at that close: { k: "c" (continuation) | "r" (reversal), id (its place in conts / revs),
 *     dir, inner, awake } with, for a
 *     continuation, fs / 618 / 100 (that level was touched) and, for a reversal, conf and s2
 *   points: the outer highs and lows { i, t, k: "HH"|"HL"|"LL"|"LH", w (wick), b (body edge) }
 *   bos: { i, t, dir (the new MS), lvl }
 *   conts / revs: every pattern, live or ended, in real prices and bar indexes (see contOut / revOut).
 * WHAT BREAKS A LEVEL (user, 2026-12-11). Every high and low has a wick and a body. The outer structure and its
 *   patterns always go by "cw": a body close past the wick, the rules above. The inner reads go by opts.innerBreaks:
 *   "cw" too, or "cb": a body close past the body close (the highest or lowest body), "ww": a wick past the wick,
 *   "cb+ww": once both have happened, on one candle or different ones. Patterns by those are always inner. The rule decides when a read starts, a continuation becomes
 *   valid (H1), a BOS (the structural level, L1), a replacement (H2) and a reversal's end (the top). Not touched by it:
 *   a reversal's confirmation (the close above the neck's body, the outer BOS),
 *   when a high is set (first down candle), the head (bodies; a close under its body is invalid), SoM, and touches.
 * WHERE AN INNER FIRST LEG STARTS (user, 2026-12-10, opts.innerStart). The outer structure, and an inner read by
 *   "range", start once a candle closes out of the range since the read's candle. By "swing" (the default) an inner
 *   read also starts at a swing low (a low no higher than the candle before and after it) when the next candle closes
 *   up, and mirrored at a swing high: the candle of the low is left out of the leg's high, which came before its low.
 * create(opts) -> { step(bar), result() } feeds candles one at a time.
 * Lookback: opts.from is the candle reading starts at; run's opts.lookback N sets it to the last N candles. Indexes stay
 * those of the full list. For a past candle k, run(bars.slice(0, k + 1), { lookback: N }) is what a chart at k showed.
 */
const FxEngine = (() => {
  const NA = NaN;
  const DEFAULTS = {
    fib: 0.618,
    inner: true, // read inner structure too
    // what breaks a level in the inner reads (a high or low has a wick and a body): "cw" a body close past the wick, as
    // the outer structure always does, "cb" a body close past the body close, "ww" a wick past the wick; joined with
    // "+" once both have happened ("cb+ww")
    innerBreaks: "cw",
    // where an inner read's first leg may start (user, 2026-12-10): "swing": at any swing low (high), from the next
    // candle's close in its direction; "range": only once a candle closes out of the range since the read's candle
    innerStart: "swing",
    zone: "fs", // continuation zone of interest: "fs" (FS to 100) or "618"
    revZone: "s1", // reversal zone of interest: "s1" (the S1 zone) or "618"
    som: 0, // SoM: candles of the leg up (head to the close above the neck) against the leg down (neck to head): -1 (at least one fewer), 0 (the same), 1 (one more)
    roomBack: 0, // only the newest this many outer structures can be a counter structure for room, the newest being 1 (user, 2026-12-12: "the structure is too many structures back"); 0 = all of them
    maxRev: 104, // a left shoulder older than this many bars is dropped (0 = no limit)
    from: 0, // the candle reading starts at: earlier ones keep their place but are not read
    lookback: 0, // run() only: read the last N candles, as a chart with "Start N candles back" shows it (0: all history)
  };
  const bt = b => Math.max(b.o, b.c),
    bb = b => Math.min(b.o, b.c);
  // a break rule: is a level above (up) or below (dn) broken by this candle; wick and body are the level's two prices
  const rule = s => {
    const k = new Set(String(s).split("+")),
      [cb, ww] = ["cb", "ww"].map(x => k.has(x));
    return {
      own: cb || ww, // not the outer rule: its patterns are counted apart from the outer ones
      // "cb+ww": once both have happened, on one candle or on different ones, in either order. lv is the level's own
      // object, which remembers the half that already happened (uc / uw upward, dc / dw downward)
      up: (b, wick, body, lv) => {
        if (!cb || !ww) return cb ? b.c > body : ww ? b.h > wick : b.c > wick;
        if (b.c > body) lv.uc = true;
        if (b.h > wick) lv.uw = true;
        return !!(lv.uc && lv.uw);
      },
      dn: (b, wick, body, lv) => {
        if (!cb || !ww) return cb ? b.c < body : ww ? b.l < wick : b.c < wick;
        if (b.c < body) lv.dc = true;
        if (b.l < wick) lv.dw = true;
        return !!(lv.dc && lv.dw);
      },
    };
  };

  // ── structure: one machine. State is kept in its own view: U (prices as they are) while bullish, D (prices negated,
  // high and low swapped) while bearish, so every rule below reads as the bullish one.
  function machine(tag, anchor, br) {
    return { tag, anchor, br, d: 0, M: null, sHi: NA, sLo: NA, sHb: NA, sLb: NA, base: null, hh: null, pend: false, pb: null, upN: 0, dnN: 0, trend: 0, fib: null };
  }
  function mkFib(o, p0, p100, boc, i) {
    const r = p0 - p100;
    return { p0, p100, l618: p0 - o.fib * r, fc27: p0 + 0.27 * r, fc68: p0 + 0.68 * r, boc, state: "waiting", at: i, actAt: null };
  }
  function fibStep(f, b, i) {
    if (f.state === "waiting" && b.l <= f.l618) (f.state = "active"), (f.actAt = i);
    else if (f.state === "active" && i > f.actAt && b.h >= f.boc) f.state = "done";
    if (f.state === "active" && b.c < f.l618) f.x = true; // closed through the level (the touching candle's close counts)
  }
  // one bar; returns the events of this bar: { k: "start" | "hh" | "bos" | "cont", ... } (levels in the machine's view)
  function mstep(E, m, i) {
    const ev = [],
      u = E.U[i];
    if (m.d === 0) {
      if (i === m.anchor) return (m.sHi = u.h), (m.sLo = u.l), (m.sHb = bt(u)), (m.sLb = bb(u)), ev;
      let own = false; // started on its low's own candle (below): this candle is read on as the first down candle
      // an inner read from a swing low (a low no higher than the candle before and after it): its first leg starts
      // there when the next candle closes up, without a close above that candle's own high, which came before its low
      // (a swing high the same, mirrored). ADP weekly 2026-04: head candle, leg up, leg down, close through = a BM
      if (m.tag !== "O" && E.o.innerStart === "swing" && i === m.anchor + 1 && m.anchor > 0) {
        const a = E.U[m.anchor],
          q = E.U[m.anchor - 1],
          d = a.l <= q.l && a.l <= u.l && u.c > a.c ? 1 : a.h >= q.h && a.h >= u.h && u.c < a.c ? -1 : 0;
        if (d) {
          m.d = d;
          m.M = d > 0 ? E.U : E.D;
          m.base = { w: m.M[m.anchor].l, b: bb(m.M[m.anchor]), i: m.anchor, o: true, sw: true }; // sw: its own high is not part of the leg
          m.pend = true;
          ev.push({ k: "start" });
          return ev;
        }
        // the swing low's own candle is the leg (user, 2026-12-11; AAPL weekly 2025-04-07: the low candle closes up,
        // the next one closes down, the one after closes through = a BM): it closed up and this candle closes down.
        // The read starts on the low with that candle's high in the leg, and this candle is the first down candle,
        // which sets the HH below
        const d2 = a.l <= q.l && a.l <= u.l && a.c > q.c && u.c < a.c ? 1 : a.h >= q.h && a.h >= u.h && a.c < q.c && u.c > a.c ? -1 : 0;
        if (d2) {
          own = true;
          m.d = d2;
          m.M = d2 > 0 ? E.U : E.D;
          m.base = { w: m.M[m.anchor].l, b: bb(m.M[m.anchor]), i: m.anchor, o: true };
          m.pend = true;
          ev.push({ k: "start" });
        }
      }
      const up = !own && m.br.up(u, m.sHi, m.sHb, {}), // the range grows with every candle: nothing to remember
        dn = !own && m.br.dn(u, m.sLo, m.sLb, {});
      if (own) {
        // started on its low's own candle: read on as a running structure
      } else if (up || dn) {
        m.d = up && dn ? (u.c >= u.o ? 1 : -1) : up ? 1 : -1; // a wick past both ends: the side it closed to
        m.M = m.d > 0 ? E.U : E.D;
        // the low the first leg starts from: the lowest low since the anchor
        let w = Infinity,
          wi = m.anchor,
          lb = Infinity;
        for (let j = m.anchor; j <= i; j++) {
          if (m.M[j].l < w) (w = m.M[j].l), (wi = j);
          lb = Math.min(lb, bb(m.M[j]));
        }
        m.base = { w, b: lb, i: wi, o: true }; // o: where the read started, not a pullback
        m.pend = true;
        ev.push({ k: "start" });
      } else (m.sHi = Math.max(m.sHi, u.h)), (m.sLo = Math.min(m.sLo, u.l)), (m.sHb = Math.max(m.sHb, bt(u))), (m.sLb = Math.min(m.sLb, bb(u)));
      if (!own) return ev;
    }
    let M = m.M,
      b = M[i],
      p = M[i - 1];
    // a new HH is set on the first down candle after the run that closed above the last one
    if (m.pend && b.c < p.c) {
      const from = m.hh ? m.pb.i : m.base.i + (m.base.sw ? 1 : 0);
      let w = -Infinity,
        wi = from,
        top = -Infinity;
      for (let j = from; j <= i; j++) {
        if (M[j].h > w) (w = M[j].h), (wi = j);
        top = Math.max(top, bt(M[j]));
      }
      const first = !m.hh,
        hl = first ? null : { ...m.pb };
      if (hl) m.base = hl;
      // its wick, its highest body, and the BOC: the first down candle's body top. cs: the BOC as room for the
      // structure's own side while the pullback runs (tapped by a wick up to it, free again on a low under the lowest
      // one before the tap), from the candle after this one
      m.hh = { w, i: wi, bt: top, boc: p.c, at: i, cs: { tapped: false, lo: b.l } };
      m.pend = false;
      m.pb = { w: b.l, b: bb(b), i };
      if (m.d > 0) (m.upN++), (m.dnN = 0);
      else (m.dnN++), (m.upN = 0);
      if (m.upN >= 2) m.trend = 1;
      if (m.dnN >= 2) m.trend = -1;
      m.fib = mkFib(E.o, w, m.base.b, p.c, i);
      ev.push({ k: "hh", d: m.d, hh: { ...m.hh }, first, hl });
    }
    // BOS: a close below the structural level turns the MS
    if (m.br.dn(b, m.base.w, m.base.b, m.base)) {
      let tw = -Infinity,
        ti = m.base.i,
        tb = -Infinity;
      for (let j = m.base.i; j <= i; j++) {
        if (M[j].h > tw) (tw = M[j].h), (ti = j);
        tb = Math.max(tb, bt(M[j]));
      }
      ev.push({ k: "bos", lvl: m.d * m.base.w });
      m.d = -m.d;
      m.M = m.d > 0 ? E.U : E.D;
      m.base = { w: -tw, b: -tb, i: ti, o: true };
      m.hh = m.pb = m.fib = null;
      m.pend = true;
      return ev;
    }
    if (!m.pend) {
      if (i > m.hh.at) {
        const k = m.hh.cs;
        // a candle that both reaches the BOC and makes the new low: the order inside it decides (lf, from a lower
        // timeframe). High first, then the low: the new action came after the tap, so free. Not known: tapped
        const low = b.l < k.lo,
          hit = b.h >= m.hh.boc;
        if (low && hit) k.tapped = b.lf !== false;
        else if (low) k.tapped = false;
        else if (hit) k.tapped = true;
        if (low) k.lo = b.l;
      }
      if (b.l < m.pb.w) (m.pb.w = b.l), (m.pb.i = i);
      m.pb.b = Math.min(m.pb.b, bb(b));
      // leg 3: the close above the last HH's wick; the continuation is there from this close
      if (m.br.up(b, m.hh.w, m.hh.bt, m.hh)) (m.pend = true), ev.push({ k: "cont", h1: { ...m.hh }, l1: { ...m.pb }, sw: { ...m.base } });
    }
    if (m.fib) fibStep(m.fib, b, i);
    return ev;
  }

  // ── continuation, in its own view (a BM as is; a BW on the negated candles)
  function contNew(E, m, i, e) {
    // found once. Reads by a rule of their own are counted apart, as that rule can find a pattern before the outer
    // structure does; one the outer structure already has is not found again
    const k0 = m.d + ":" + e.h1.i + ":" + e.l1.i,
      key = (m.br.own ? "i" : "") + k0;
    const was = E.keys.get(key) || E.keys.get(k0);
    if (was) {
      // inner reads that find it on the same candle: its first leg starts at the pullback before it, when a read has
      // one, and not at the point where an older read happened to start or turn
      if (was.inner && m.tag !== "O" && was.at === i && was.br === m.br && !e.sw.o && (was.sw.o || e.sw.i > was.sw.i)) was.sw = e.sw;
      return null;
    }
    const M = m.M;
    let top = -Infinity,
      topI = i,
      topB = -Infinity;
    for (let j = e.l1.i; j <= i; j++) {
      if (M[j].h > top) (top = M[j].h), (topI = j);
      topB = Math.max(topB, bt(M[j]));
    }
    const c = {
      id: E.conts.length, dir: m.d, inner: m.tag !== "O", M, br: m.br, sw: e.sw, h1: e.h1, l1: e.l1, fs: e.h1.bt, p100: e.l1.b, brk: e.l1.w, at: i,
      top, topI, topB, h2: null, boc: NA, fib: null, zoneAt: null, t618: null, t100: null, low4: Infinity,
      actions: [], bocAt: [], fake: [], dormant: false, end: null, why: null,
      cs: { tapped: false, ext: top },
    };
    E.keys.set(key, c);
    E.conts.push(c);
    E.liveC.push(c);
    (c.n = c.inner ? E.outer : ++E.outer), E.lv.push(c); // n: the outer structures made so far, itself included when it is one
    return c;
  }
  function contStep(E, c, i) {
    const b = c.M[i],
      p = c.M[i - 1];
    if (!c.h2) {
      if (b.h > c.top) (c.top = b.h), (c.topI = i);
      if (!(b.c < p.c)) return void (c.topB = Math.max(c.topB, bt(b)));
      c.h2 = { w: c.top, i: c.topI, b: Math.max(c.topB, bt(b)) };
      c.boc = p.c;
      c.fib = mkFib(E.o, c.top, c.p100, c.boc, i);
    }
    if (c.br.dn(b, c.brk, c.p100, c.l1)) return (c.end = i), void (c.why = "bos");
    if (c.br.up(b, c.h2.w, c.h2.b, c.h2)) return (c.end = i), void (c.why = "done");
    if (p.c < c.p100 && p.c >= c.brk && b.c > c.p100) c.fake.push(i);
    if (c.zoneAt == null && b.l <= c.fs) c.zoneAt = i;
    if (c.t618 == null && b.l <= c.fib.l618) c.t618 = i;
    if (c.t100 == null && b.l <= c.p100) c.t100 = i;
    // a level holds from its touch until a candle closes past it (the touching candle's own close counts)
    if (c.zoneAt != null && b.c < c.fs) c.fsX = true;
    if (c.t100 != null && b.c < c.p100) c.x100 = true;
    const armed = (E.o.zone === "618" ? c.t618 : c.zoneAt) != null;
    // a candle that makes a new low and also reaches the BOC: the new action counts last (awake), unless the candle is
    // known to have made its low first (lf): then the BOC touch came after it (user, 2026-12-11: ADP 6M, 2nd half 2015)
    const act = b.l < c.low4;
    if (act) {
      c.low4 = b.l;
      if (armed) c.actions.push(i), (c.dormant = false);
    }
    if (armed && !c.dormant && b.h >= c.boc && (!act || b.lf)) (c.dormant = true), c.bocAt.push(i);
  }

  // ── reversal, in its own view (an IHS as is; an HS on the negated candles). A left shoulder comes from every
  // continuation of the other direction: its H1 there is the shoulder low here.
  function shoulderNew(E, c, i) {
    const M = c.dir > 0 ? E.D : E.U,
      s = c.h1.i,
      st = {
        dir: -c.dir, M, br: c.br, inner: c.inner, s, zb0: -c.h1.bt, zb: -c.h1.bt, zw: -c.h1.w, ic: false,
        hb: Infinity, hbI: -1, hw: Infinity, dbl: false, neck: NA, neckI: -1, neckW: NA, rbt: -Infinity, rbtI: -1, rhi: -Infinity,
      };
    // an IC shoulder: an up candle between two bigger down candles; the zone is its body. It is the candle after the
    // low, or the candle of the low itself when its own wick made it (user, 2026-12-11)
    const bd = x => Math.abs(x.c - x.o),
      ic = j => (q => !!q && !!M[j - 1] && !!M[j + 1] && q.c > q.o && M[j - 1].c < M[j - 1].o && M[j + 1].c < M[j + 1].o && bd(M[j - 1]) > bd(q) && bd(M[j + 1]) > bd(q))(M[j]),
      q = ic(s) ? M[s] : ic(s + 1) ? M[s + 1] : null;
    if (q) (st.ic = true), (st.zb = q.c), (st.zw = q.o);
    for (let j = s + 1; j <= i; j++) shoulderBar(st, j);
    E.sts.push(st);
  }
  // the head (lowest body under the shoulder's body) and its neck follow the candles; true when the head moved
  function shoulderBar(st, j) {
    const b = st.M[j],
      lo = bb(b);
    let moved = false;
    if (lo < st.hb && lo < st.zb0 && st.rbtI >= 0) {
      [st.hb, st.hbI, st.hw, st.dbl, st.nb] = [lo, j, b.l, false, false];
      [st.neck, st.neckI, st.neckW, st.nk] = [st.rbt, st.rbtI, st.rhi, {}]; // nk: what the new neck remembers of its break
      moved = true;
    } else if (st.hbI >= 0) {
      if (b.l < st.hw) st.hw = b.l;
      // double head: a wick under the head's body close, before the neck breaks; the candle right after the head opens
      // at that close, so it does not count
      if (!st.nb && j > st.hbI + 1 && b.l < st.hb) st.dbl = true;
      if (b.c > st.neck) st.nb = true;
    }
    if (bt(b) > st.rbt) (st.rbt = bt(b)), (st.rbtI = j);
    if (b.h > st.rhi) st.rhi = b.h;
    return moved;
  }
  function shoulderStep(E, st, i) {
    if (E.o.maxRev > 0 && i - st.s > E.o.maxRev) return false;
    if (st.hbI >= 0 && E.lock[lockKey(st)] === st.hb) return false;
    const b = st.M[i];
    if (shoulderBar(st, i) || st.hbI < 0) return true;
    st.sI = i; // followed this candle: shoulderConfirm reads it once the outer structure has had this candle
    return true;
  }
  // is the reversal confirmed by this candle; false: the state is done. Run after the outer structure's step, so an
  // outer BOS of this very candle counts
  function shoulderConfirm(E, st, i) {
    const b = st.M[i];
    if (st.sI !== i || st.hbI < 0 || !(b.c > st.neck)) return true; // always: a close above the neck's body
    // BOS: the outer structure turned to this side at or after the head. SoM: the leg up (head to this close) against
    // the leg down (neck to head), in candles
    const last = E.bos[E.bos.length - 1],
      bos = !!last && last.dir === st.dir && last.i >= st.hbI;
    if (!bos && !(i - st.hbI <= st.hbI - st.neckI + E.o.som)) return true;
    return revMake(E, st, i, bos);
  }
  // the reversal of a shoulder state, confirmed at candle i; false: the state is done
  function revMake(E, st, i, bos) {
    const up = i - st.hbI,
      down = st.hbI - st.neckI;
    const zone = { zb: st.zb, zw: st.zw, s: st.s, ss: [st.s], ic: st.ic, at: i },
      live = E.liveR.find(r => r.dir === st.dir && r.br === st.br && r.head.b === st.hb); // the same head: by its body, two candles can share it
    if (live) {
      // a shoulder is its body: another high with the same body is the same S1, from the earlier one, with the wider wick
      const z = live.zones.find(z => z.ss.includes(zone.s) || z.zb === zone.zb);
      if (!z) live.zones.push(zone), (live.zb = Math.max(live.zb, zone.zb));
      else if (!z.ss.includes(zone.s)) z.ss.push(zone.s), (z.zw = Math.min(z.zw, zone.zw)), (z.s = Math.min(z.s, zone.s));
      return false;
    }
    let top = -Infinity,
      topI = st.hbI,
      topB = -Infinity;
    for (let j = st.hbI; j <= i; j++) {
      if (st.M[j].h > top) (top = st.M[j].h), (topI = j);
      topB = Math.max(topB, bt(st.M[j]));
    }
    const r = {
      id: E.revs.length, dir: st.dir, M: st.M, br: st.br, inner: st.inner, conf: bos ? "BOS" : "SoM", zones: [zone], zb: zone.zb,
      head: { i: st.hbI, b: st.hb, w: st.hw }, dbl: st.dbl, neck: st.neck, neckI: st.neckI, at: i, up, down,
      top: { w: top, i: topI, b: topB }, rs: null, s2low: NA, t618: null, actions: [], bocAt: [], dormant: false, end: null, why: null,
      cs: { tapped: false, ext: top },
    };
    E.revs.push(r);
    E.liveR.push(r);
    (r.n = r.inner ? E.outer : ++E.outer), E.lv.push(r);
    return false;
  }
  const revFib = (E, r) => mkFib(E.o, r.top.w, r.head.b, r.top.w, r.at);
  function revStep(E, r, i) {
    const b = r.M[i];
    if (b.c < r.head.b) return (r.end = i), void (r.why = "invalid");
    for (const z of r.zones) if (z.hit == null && z.at < i && b.l <= z.zb) z.hit = i;
    if (r.rs == null) {
      if (b.h > r.top.w) r.top = { w: b.h, i, b: r.top.b };
      r.top.b = Math.max(r.top.b, bt(b));
      const l618 = r.top.w - E.o.fib * (r.top.w - r.head.b);
      if (r.t618 == null && b.l <= l618) r.t618 = i;
      if (E.o.revZone === "618" ? b.l <= l618 : b.l <= r.zb) (r.rs = i), (r.s2low = b.l), r.actions.push(i), (r.zl = E.o.revZone === "618" ? l618 : r.zb);
      if (r.rs != null && b.c < r.zl) r.zx = true; // the zone holds from its touch until a candle closes past it
    } else if (b.c < r.zl && ((r.zx = true), false)) {
    } else if (r.br.up(b, r.top.w, r.top.b, r.top)) (r.end = i), (r.why = "done");
    else if (b.l < r.s2low) (r.s2low = b.l), r.actions.push(i), (r.dormant = !!b.lf && b.h >= r.top.w), r.dormant && r.bocAt.push(i); // low first, then the BOC: asleep
    else if (!r.dormant && b.h >= r.top.w) (r.dormant = true), r.bocAt.push(i);
  }
  // a reversal that ran its course (done / expired) locks its head: no new reversal on the same head
  function revClose(E, r) {
    if (r.why === "done" || r.why === "expired") E.lock[lockKey(r)] = r.head.b;
  }
  // reversals by a rule of their own are kept apart from the outer structure's: their own heads, locks and expiry
  const lockKey = x => (x.br.own ? "i" : "") + x.dir;

  // ── room: every pattern is a counter structure for the other side until it is broken. In the pattern's own view the
  // level (FS, or the nearest S1 zone edge) is under price: tapped when a wick comes down to it, armed again when a wick
  // goes above the high before the tap.
  const csP = x => (x.zones ? x.zb : x.fs),
    csDead = (x, b) => (x.zones ? b.c < x.head.b : x.br.dn(b, x.brk, x.p100, x.l1));
  function csStep(x, b) {
    const k = x.cs;
    // both in one candle: the order inside it decides (lf). Low first, then the new high: free. Not known: tapped
    const high = b.h > k.ext,
      hit = b.l <= csP(x);
    if (high && hit) k.tapped = b.lf !== true;
    else if (high) k.tapped = false;
    else if (hit) k.tapped = true;
    if (high) k.ext = b.h;
  }
  const old = (E, x) => E.o.roomBack > 0 && E.outer - x.n >= E.o.roomBack; // only the newest roomBack outer structures count: the newest is 1
  // the CS for `side` (1: longs look up, -1: shorts look down): the closest live level of the patterns against it
  function csOf(E, side) {
    let best = null;
    const real = x => x.dir * csP(x);
    for (const x of E.lv) if (x.dir === -side && !old(E, x) && (!best || side * real(x) < side * real(best))) best = x;
    return best && { p: real(best), tapped: best.cs.tapped, kind: best.zones ? (best.dir > 0 ? "IHS" : "HS") : best.dir > 0 ? "BM" : "BW", inner: best.inner, at: best.at };
  }

  // ── the engine: candles in, structure / patterns / room out
  function create(opts) {
    const o = { ...DEFAULTS, ...(opts || {}) },
      E = { o, U: [], D: [], keys: new Map(), conts: [], liveC: [], revs: [], liveR: [], sts: [], lv: [], outer: 0, lock: {}, out: [], points: [], bos: [] },
      CW = rule("cw"),
      IB = rule(o.innerBreaks).own ? rule(o.innerBreaks) : CW,
      from = Math.max(0, Math.round(o.from) || 0),
      O = machine("O", from, CW);
    let I = [], // the inner reads: one from every candle
      prevC = NA;
    const onEvents = (m, i, evs) => {
      for (const e of evs) {
        if (e.k !== "cont") continue;
        const c = contNew(E, m, i, e);
        if (!c) continue;
        shoulderNew(E, c, i);
        // a BM with its 100 above the neck expires a live IHS (an inner BM only an inner one)
        for (const r of E.liveR) if (r.dir === c.dir && r.end == null && (!c.inner || r.inner) && (!c.br.own || r.br === c.br) && c.p100 > r.neck) (r.end = i), (r.why = "expired"), revClose(E, r);
        E.liveR = E.liveR.filter(r => r.end == null);
      }
    };
    function step(bar) {
      const i = E.U.length,
        op = i ? prevC : bar.o,
        // lf (optional): inside this candle the low came before the high, known from a lower timeframe
        u = { t: bar.t, o: op, h: Math.max(bar.h, op), l: Math.min(bar.l, op), c: bar.c, lf: bar.lf };
      prevC = bar.c;
      E.U.push(u);
      E.D.push({ t: u.t, o: -u.o, h: -u.l, l: -u.h, c: -u.c, lf: bar.lf == null ? undefined : !bar.lf });
      if (i < from) return (E.out[i] = { t: u.t, ms: 0, trend: 0, hh: NA, base: NA, boc: NA, fib: null, room: { up: null, dn: null }, live: [] });
      // patterns already there follow this candle first
      for (const c of E.liveC) contStep(E, c, i);
      E.liveC = E.liveC.filter(c => c.end == null);
      for (const r of E.liveR) {
        revStep(E, r, i);
        if (r.end != null) revClose(E, r);
      }
      E.liveR = E.liveR.filter(r => r.end == null);
      for (let k = E.sts.length - 1; k >= 0; k--) if (!shoulderStep(E, E.sts[k], i)) E.sts.splice(k, 1);
      E.lv = E.lv.filter(x => {
        const b = x.M[i];
        if (x.at === i) return true;
        if (csDead(x, b)) return false;
        return csStep(x, b), true;
      });
      // then the structure, which can bring new ones
      const evs = mstep(E, O, i);
      for (const e of evs) {
        if (e.k === "bos") {
          E.bos.push({ i, t: u.t, dir: O.d, lvl: e.lvl });
          // the outer structure turned: a live reversal on that side confirmed by SoM is a BOS one from here
          for (const r of E.liveR) if (r.dir === O.d && r.conf === "SoM") (r.conf = "BOS"), (r.bosAt = i);
        }
        if (e.k === "hh") {
          const d = e.d,
            pt = (k, x, bd) => E.points.push({ i: x.i, t: E.U[x.i].t, k, w: d * x.w, b: d * bd, at: i });
          if (e.hl) pt(d > 0 ? "HL" : "LH", e.hl, e.hl.b);
          pt(d > 0 ? "HH" : "LL", e.hh, e.hh.bt);
        }
      }
      for (let k = E.sts.length - 1; k >= 0; k--) if (!shoulderConfirm(E, E.sts[k], i)) E.sts.splice(k, 1); // newest first: the nearest shoulder makes the reversal
      onEvents(O, i, evs);
      if (o.inner) {
        for (const m of I) onEvents(m, i, mstep(E, m, i)); // the oldest first: a pattern more than one read finds counts once
        // reads that have come to stand the same (same last high, low and base) go on the same from here: one is kept
        const kept = [],
          half = x => (x ? (x.uc ? 1 : 0) | (x.uw ? 2 : 0) | (x.dc ? 4 : 0) | (x.dw ? 8 : 0) : -1), // as a number: this runs for every pair of reads at every candle
          same = (a, b) => (a ? a.i : -1) === (b ? b.i : -1) && (!a || a.b === b.b) && half(a) === half(b);
        I = I.filter(m => {
          if (m.d === 0) return true;
          for (const q of kept) if (q.d === m.d && q.pend === m.pend && same(q.base, m.base) && same(q.pb, m.pb) && (q.hh ? q.hh.i : -1) === (m.hh ? m.hh.i : -1) && (!q.hh || q.hh.bt === m.hh.bt) && half(q.hh) === half(m.hh)) return false;
          return kept.push(m), true;
        });
        const m = machine("I", i, IB);
        mstep(E, m, i);
        I.push(m);
      }
      const d = O.d,
        f = O.fib,
        bocRoom = side => (d === side && O.hh && !O.pend ? { p: d * O.hh.boc, tapped: O.hh.cs.tapped, kind: "BOC", inner: false, at: O.hh.at } : null);
      // the CS of both sides in one pass over the live levels (csOf, for each side): this runs at every candle
      let csUp = null,
        csDn = null,
        pUp = 0,
        pDn = 0;
      for (const x of E.lv) {
        if (old(E, x)) continue; // too many structures back: no room level any more
        const p = x.dir * (x.zones ? x.zb : x.fs);
        if (x.dir < 0) (!csUp || p < pUp) && ((csUp = x), (pUp = p));
        else (!csDn || p > pDn) && ((csDn = x), (pDn = p));
      }
      const csGive = (best, p) => best && { p, tapped: best.cs.tapped, kind: best.zones ? (best.dir > 0 ? "IHS" : "HS") : best.dir > 0 ? "BM" : "BW", inner: best.inner, at: best.at },
        near = side => ((a, b) => (a && b ? (side * b.p < side * a.p ? b : a) : a || b))(side > 0 ? csGive(csUp, pUp) : csGive(csDn, pDn), bocRoom(side));
      E.out.push({
        t: u.t, ms: d, trend: O.trend, hh: O.hh ? d * O.hh.w : NA, base: O.base ? d * O.base.w : NA, baseB: O.base ? d * O.base.b : NA, boc: O.hh ? d * O.hh.boc : NA,
        fib: f ? { dir: d, p0: d * f.p0, p100: d * f.p100, l618: d * f.l618, fc27: d * f.fc27, fc68: d * f.fc68, boc: d * f.boc, state: f.state, x: !!f.x } : null,
        // the BOC of the outer structure's own pullback is a room level too (user, 2026-12-11): the nearer of it and
        // the CS counts; no BOC once the pullback is over (a close past the HH)
        room: { up: near(1), dn: near(-1) },
        // zp: the zones' prices by their touch fact (for a candle still open, which the engine does not read)
        // the patterns live at this close. fsH / 100H / s2H (and the fib's x: closed through): the level was touched and no candle has closed past it. awake: not put to sleep by a BOC touch. ta / tb (H1 and L1 of a BM) and th (the
        // head): the times of its candles, which name the same pattern in a read that started somewhere else
        live: [
          ...E.liveC.map(c => ({ k: "c", id: c.id, dir: c.dir, inner: c.inner, ta: E.U[c.h1.i].t, tb: E.U[c.l1.i].t, fs: c.zoneAt != null, 618: c.t618 != null, 100: c.t100 != null, fsH: c.zoneAt != null && !c.fsX, "100H": c.t100 != null && !c.x100, awake: !c.dormant, leg: c.at - c.l1.i, size: c.at - c.sw.i /* all three legs, from where leg 1 starts (user, 2026-12-12) */, zp: { fs: c.dir * c.fs, 100: c.dir * c.p100 } })),
          ...E.liveR.map(r => ({ k: "r", id: r.id, dir: r.dir, inner: r.inner, th: E.U[r.head.i].t, conf: r.conf, s2: r.rs != null, s2H: r.rs != null && !r.zx, awake: !r.dormant, leg: r.up, size: r.up + r.down, zp: { s2: r.dir * (r.rs != null ? r.zl : E.o.revZone === "618" ? r.top.w - E.o.fib * (r.top.w - r.head.b) : r.zb) } })),
        ],
      });
      return E.out[i];
    }
    // patterns in real prices. a / b / c: H1, L1, H2 of a BM (L1, H1, L2 of a BW); w wick, p body edge
    const T = i => (i == null ? null : E.U[i].t);
    const contOut = c => {
      const d = c.dir,
        f = c.fib;
      return {
        kind: d > 0 ? "BM" : "BW", dir: d, inner: c.inner, at: c.at, atT: T(c.at),
        sw: { i: c.sw.i, w: d * c.sw.w, p: d * c.sw.b }, a: { i: c.h1.i, w: d * c.h1.w, p: d * c.h1.bt }, b: { i: c.l1.i, w: d * c.l1.w, p: d * c.l1.b },
        c: c.h2 ? { i: c.h2.i, w: d * c.h2.w } : null,
        fs: d * c.fs, p100: d * c.p100, brk: d * c.brk, boc: c.h2 ? d * c.boc : NA,
        fib: f ? { p0: d * f.p0, p100: d * f.p100, l618: d * f.l618, fc27: d * f.fc27, fc68: d * f.fc68, at: f.at } : null, // at: the candle that fixed the new high
        zoneAt: c.zoneAt, t618: c.t618, t100: c.t100, actions: c.actions, bocAt: c.bocAt, fake: c.fake,
        state: c.end != null ? "ended" : !c.h2 ? "run" : c.dormant ? "dormant" : c.actions.length ? "live" : "wait",
        end: c.end, endT: T(c.end), why: c.why,
      };
    };
    const revOut = r => {
      const d = r.dir,
        f = revFib(E, r);
      return {
        kind: d > 0 ? "IHS" : "HS", dir: d, inner: r.inner, conf: r.conf, label: (r.inner ? "inner" : "outer") + " reversal " + r.conf, at: r.at, atT: T(r.at),
        zones: r.zones.map(z => ({ edge: d * z.zb, wick: d * z.zw, s: z.s, ic: z.ic, at: z.at, hit: z.hit ?? null })), zone: d * r.zb,
        head: { i: r.head.i, p: d * r.head.b, w: d * r.head.w }, dbl: r.dbl, neck: d * r.neck, neckI: r.neckI, bosAt: r.bosAt ?? null, up: r.up, down: r.down, // candles: head to the close above the neck, neck to head
        top: { i: r.top.i, w: d * r.top.w }, boc: r.rs != null ? d * r.top.w : NA,
        fib: { p0: d * f.p0, p100: d * f.p100, l618: d * f.l618, fc27: d * f.fc27, fc68: d * f.fc68 },
        rs: r.rs, t618: r.t618, actions: r.actions, bocAt: r.bocAt,
        state: r.end != null ? "ended" : r.dormant ? "dormant" : r.rs != null ? "live" : "wait",
        end: r.end, endT: T(r.end), why: r.why,
      };
    };
    const result = () => ({ bars: E.out, points: E.points, bos: E.bos, conts: E.conts.map(contOut), revs: E.revs.map(revOut) });
    return { step, result };
  }
  function run(bars, opts) {
    const look = Math.round((opts || {}).lookback) || 0,
      e = create(look > 0 ? { ...opts, from: Math.max(Math.round(opts.from) || 0, bars.length - look) } : opts);
    for (const b of bars) e.step(b);
    return e.result();
  }
  return { DEFAULTS, create, run };
})();
if (typeof module !== "undefined" && module.exports) module.exports = FxEngine;
