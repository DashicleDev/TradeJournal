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
 *   Inner: the same rules, but the lookback starts at a leg of the outer structure. Two inner machines: A reads from the
 *   last confirmed outer HH / LL (the leg against the MS), B from the lowest low since that HH (highest high since that
 *   LL; the leg with the MS). Which legs get an inner read is my reading of the Glossary.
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
 *   Neck: the highest body top between shoulder and head. Valid: a close above the neck, with a BOS (the close is also
 *   above the highest wick between shoulder and head) or an SoM: the leg up, from the head to the close above the neck,
 *   took no more candles than the leg before it, down from the neck to the head. Bigger is given by the neck close.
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
 *   before the tap) brings it back; a tapped CS does not hand over to the next one. No CS: room.
 *
 * run(bars, opts) -> { bars, points, bos, conts, revs }
 *   bars[i]: { t, ms, trend, hh, base (the structural level), boc, fib, room: { up, dn }, live }
 *     live: the patterns live at that close: { k: "c" (continuation) | "r" (reversal), id (its place in conts / revs),
 *     dir, inner, awake } with, for a
 *     continuation, fs / 618 / 100 (that level was touched) and, for a reversal, conf and s2
 *   points: the outer highs and lows { i, t, k: "HH"|"HL"|"LL"|"LH", w (wick), b (body edge) }
 *   bos: { i, t, dir (the new MS), lvl }
 *   conts / revs: every pattern, live or ended, in real prices and bar indexes (see contOut / revOut).
 * create(opts) -> { step(bar), result() } feeds candles one at a time.
 * Lookback: opts.from is the candle reading starts at; run's opts.lookback N sets it to the last N candles. Indexes stay
 * those of the full list. For a past candle k, run(bars.slice(0, k + 1), { lookback: N }) is what a chart at k showed.
 */
const FxEngine = (() => {
  const NA = NaN;
  const DEFAULTS = {
    fib: 0.618,
    inner: true, // read inner structure too
    zone: "fs", // continuation zone of interest: "fs" (FS to 100) or "618"
    revZone: "s1", // reversal zone of interest: "s1" (the S1 zone) or "618"
    som: 0, // SoM: candles of the leg up (head to the close above the neck) against the leg down (neck to head): -1 (at least one fewer), 0 (the same), 1 (one more)
    maxRev: 104, // a left shoulder older than this many bars is dropped (0 = no limit)
    from: 0, // the candle reading starts at: earlier ones keep their place but are not read
    lookback: 0, // run() only: read the last N candles, as a chart with "Start N candles back" shows it (0: all history)
  };
  const bt = b => Math.max(b.o, b.c),
    bb = b => Math.min(b.o, b.c);

  // ── structure: one machine. State is kept in its own view: U (prices as they are) while bullish, D (prices negated,
  // high and low swapped) while bearish, so every rule below reads as the bullish one.
  function machine(tag, anchor) {
    return { tag, anchor, d: 0, M: null, sHi: NA, sLo: NA, base: null, hh: null, pend: false, pb: null, upN: 0, dnN: 0, trend: 0, fib: null };
  }
  function mkFib(o, p0, p100, boc, i) {
    const r = p0 - p100;
    return { p0, p100, l618: p0 - o.fib * r, fc27: p0 + 0.27 * r, fc68: p0 + 0.68 * r, boc, state: "waiting", at: i, actAt: null };
  }
  function fibStep(f, b, i) {
    if (f.state === "waiting" && b.l <= f.l618) (f.state = "active"), (f.actAt = i);
    else if (f.state === "active" && i > f.actAt && b.h >= f.boc) f.state = "done";
  }
  // one bar; returns the events of this bar: { k: "start" | "hh" | "bos" | "cont", ... } (levels in the machine's view)
  function mstep(E, m, i) {
    const ev = [],
      u = E.U[i];
    if (m.d === 0) {
      if (i === m.anchor) return (m.sHi = u.h), (m.sLo = u.l), ev;
      if (u.c > m.sHi || u.c < m.sLo) {
        m.d = u.c > m.sHi ? 1 : -1;
        m.M = m.d > 0 ? E.U : E.D;
        // the low the first leg starts from: the lowest low since the anchor
        let w = Infinity,
          wi = m.anchor,
          lb = Infinity;
        for (let j = m.anchor; j <= i; j++) {
          if (m.M[j].l < w) (w = m.M[j].l), (wi = j);
          lb = Math.min(lb, bb(m.M[j]));
        }
        m.base = { w, b: lb, i: wi };
        m.pend = true;
        ev.push({ k: "start" });
      } else (m.sHi = Math.max(m.sHi, u.h)), (m.sLo = Math.min(m.sLo, u.l));
      return ev;
    }
    let M = m.M,
      b = M[i],
      p = M[i - 1];
    // a new HH is set on the first down candle after the run that closed above the last one
    if (m.pend && b.c < p.c) {
      const from = m.hh ? m.pb.i : m.base.i;
      let w = -Infinity,
        wi = from;
      for (let j = from; j <= i; j++) if (M[j].h > w) (w = M[j].h), (wi = j);
      const first = !m.hh,
        hl = first ? null : { ...m.pb };
      if (hl) m.base = hl;
      m.hh = { w, i: wi, bt: p.c };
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
    if (b.c < m.base.w) {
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
      m.base = { w: -tw, b: -tb, i: ti };
      m.hh = m.pb = m.fib = null;
      m.pend = true;
      return ev;
    }
    if (!m.pend) {
      if (b.l < m.pb.w) (m.pb.w = b.l), (m.pb.i = i);
      m.pb.b = Math.min(m.pb.b, bb(b));
      // leg 3: the close above the last HH's wick; the continuation is there from this close
      if (b.c > m.hh.w) (m.pend = true), ev.push({ k: "cont", h1: { ...m.hh }, l1: { ...m.pb }, sw: { ...m.base } });
    }
    if (m.fib) fibStep(m.fib, b, i);
    return ev;
  }

  // ── continuation, in its own view (a BM as is; a BW on the negated candles)
  function contNew(E, m, i, e) {
    const key = m.d + ":" + e.h1.i + ":" + e.l1.i;
    if (E.keys.has(key)) return null;
    E.keys.add(key);
    const M = m.M;
    let top = -Infinity,
      topI = i;
    for (let j = e.l1.i; j <= i; j++) if (M[j].h > top) (top = M[j].h), (topI = j);
    const c = {
      id: E.conts.length, dir: m.d, inner: m.tag !== "O", M, sw: e.sw, h1: e.h1, l1: e.l1, fs: e.h1.bt, p100: e.l1.b, brk: e.l1.w, at: i,
      top, topI, h2: null, boc: NA, fib: null, zoneAt: null, t618: null, t100: null, low4: Infinity,
      actions: [], bocAt: [], fake: [], dormant: false, end: null, why: null,
      cs: { tapped: false, ext: top },
    };
    E.conts.push(c);
    E.liveC.push(c);
    E.lv.push(c);
    return c;
  }
  function contStep(E, c, i) {
    const b = c.M[i],
      p = c.M[i - 1];
    if (!c.h2) {
      if (b.h > c.top) (c.top = b.h), (c.topI = i);
      if (!(b.c < p.c)) return;
      c.h2 = { w: c.top, i: c.topI };
      c.boc = p.c;
      c.fib = mkFib(E.o, c.top, c.p100, c.boc, i);
    }
    if (b.c < c.brk) return (c.end = i), void (c.why = "bos");
    if (b.c > c.h2.w) return (c.end = i), void (c.why = "done");
    if (p.c < c.p100 && p.c >= c.brk && b.c > c.p100) c.fake.push(i);
    if (c.zoneAt == null && b.l <= c.fs) c.zoneAt = i;
    if (c.t618 == null && b.l <= c.fib.l618) c.t618 = i;
    if (c.t100 == null && b.l <= c.p100) c.t100 = i;
    const armed = (E.o.zone === "618" ? c.t618 : c.zoneAt) != null;
    if (b.l < c.low4) {
      c.low4 = b.l;
      if (armed) c.actions.push(i), (c.dormant = false);
    } else if (armed && !c.dormant && b.h >= c.boc) (c.dormant = true), c.bocAt.push(i);
  }

  // ── reversal, in its own view (an IHS as is; an HS on the negated candles). A left shoulder comes from every
  // continuation of the other direction: its H1 there is the shoulder low here.
  function shoulderNew(E, c, i) {
    const M = c.dir > 0 ? E.D : E.U,
      s = c.h1.i,
      st = {
        dir: -c.dir, M, inner: c.inner, s, zb0: -c.h1.bt, zb: -c.h1.bt, zw: -c.h1.w, ic: false,
        hb: Infinity, hbI: -1, hw: Infinity, dbl: false, neck: NA, neckI: -1, neckW: NA, rbt: -Infinity, rbtI: -1, rhi: -Infinity,
      };
    // an IC shoulder: the candle after the low is an up candle between two bigger down candles; the zone is its body
    const q = M[s + 1],
      a = M[s],
      n = M[s + 2],
      bd = x => Math.abs(x.c - x.o);
    if (q && n && q.c > q.o && a.c < a.o && n.c < n.o && bd(a) > bd(q) && bd(n) > bd(q)) (st.ic = true), (st.zb = q.c), (st.zw = q.o);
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
      [st.neck, st.neckI, st.neckW] = [st.rbt, st.rbtI, st.rhi];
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
    if (st.hbI >= 0 && E.lock[st.dir] === st.hb) return false;
    const b = st.M[i];
    if (shoulderBar(st, i) || st.hbI < 0 || !(b.c > st.neck)) return true;
    // SoM: the leg up (head to this close above the neck) against the leg down (neck to head), in candles
    const bos = b.c > st.neckW,
      up = i - st.hbI,
      down = st.hbI - st.neckI,
      som = up <= down + E.o.som;
    if (!bos && !som) return true;
    const zone = { zb: st.zb, zw: st.zw, s: st.s, ic: st.ic, at: i },
      live = E.liveR.find(r => r.dir === st.dir && r.head.b === st.hb); // the same head: by its body, two candles can share it
    if (live) {
      if (!live.zones.some(z => z.s === zone.s)) live.zones.push(zone), (live.zb = Math.max(live.zb, zone.zb));
      return false;
    }
    let top = -Infinity,
      topI = st.hbI;
    for (let j = st.hbI; j <= i; j++) if (st.M[j].h > top) (top = st.M[j].h), (topI = j);
    const r = {
      id: E.revs.length, dir: st.dir, M: st.M, inner: st.inner, conf: bos ? "BOS" : "SoM", zones: [zone], zb: zone.zb,
      head: { i: st.hbI, b: st.hb, w: st.hw }, dbl: st.dbl, neck: st.neck, neckI: st.neckI, at: i, up, down,
      top: { w: top, i: topI }, rs: null, s2low: NA, t618: null, actions: [], bocAt: [], dormant: false, end: null, why: null,
      cs: { tapped: false, ext: top },
    };
    E.revs.push(r);
    E.liveR.push(r);
    E.lv.push(r);
    return false;
  }
  const revFib = (E, r) => mkFib(E.o, r.top.w, r.head.b, r.top.w, r.at);
  function revStep(E, r, i) {
    const b = r.M[i];
    if (b.c < r.head.b) return (r.end = i), void (r.why = "invalid");
    for (const z of r.zones) if (z.hit == null && z.at < i && b.l <= z.zb) z.hit = i;
    if (r.rs == null) {
      if (b.h > r.top.w) r.top = { w: b.h, i };
      const l618 = r.top.w - E.o.fib * (r.top.w - r.head.b);
      if (r.t618 == null && b.l <= l618) r.t618 = i;
      if (E.o.revZone === "618" ? b.l <= l618 : b.l <= r.zb) (r.rs = i), (r.s2low = b.l), r.actions.push(i);
    } else if (b.c > r.top.w) (r.end = i), (r.why = "done");
    else if (b.l < r.s2low) (r.s2low = b.l), r.actions.push(i), (r.dormant = false);
    else if (!r.dormant && b.h >= r.top.w) (r.dormant = true), r.bocAt.push(i);
  }
  // a reversal that ran its course (done / expired) locks its head: no new reversal on the same head
  function revClose(E, r) {
    if (r.why === "done" || r.why === "expired") E.lock[r.dir] = r.head.b;
  }

  // ── room: every pattern is a counter structure for the other side until it is broken. In the pattern's own view the
  // level (FS, or the nearest S1 zone edge) is under price: tapped when a wick comes down to it, armed again when a wick
  // goes above the high before the tap.
  const csP = x => (x.zones ? x.zb : x.fs),
    csDead = (x, b) => (x.zones ? b.c < x.head.b : b.c < x.brk);
  function csStep(x, b) {
    const k = x.cs;
    if (k.tapped && b.h > k.ext) k.tapped = false;
    if (b.h > k.ext) k.ext = b.h;
    if (!k.tapped && b.l <= csP(x)) k.tapped = true;
  }
  // the CS for `side` (1: longs look up, -1: shorts look down): the closest live level of the patterns against it
  function csOf(E, side) {
    let best = null;
    const real = x => x.dir * csP(x);
    for (const x of E.lv) if (x.dir === -side && (!best || side * real(x) < side * real(best))) best = x;
    return best && { p: real(best), tapped: best.cs.tapped, kind: best.zones ? (best.dir > 0 ? "IHS" : "HS") : best.dir > 0 ? "BM" : "BW", inner: best.inner, at: best.at };
  }

  // ── the engine: candles in, structure / patterns / room out
  function create(opts) {
    const o = { ...DEFAULTS, ...(opts || {}) },
      E = { o, U: [], D: [], keys: new Set(), conts: [], liveC: [], revs: [], liveR: [], sts: [], lv: [], lock: {}, out: [], points: [], bos: [] },
      from = Math.max(0, Math.round(o.from) || 0),
      O = machine("O", from);
    let A = null,
      B = null,
      prevC = NA;
    const onEvents = (m, i, evs) => {
      for (const e of evs) {
        if (e.k !== "cont") continue;
        const c = contNew(E, m, i, e);
        if (!c) continue;
        shoulderNew(E, c, i);
        // a BM with its 100 above the neck expires a live IHS (an inner BM only an inner one)
        for (const r of E.liveR) if (r.dir === c.dir && r.end == null && (!c.inner || r.inner) && c.p100 > r.neck) (r.end = i), (r.why = "expired"), revClose(E, r);
        E.liveR = E.liveR.filter(r => r.end == null);
      }
    };
    const restart = (tag, anchor, i) => {
      const m = machine(tag, anchor);
      for (let j = anchor; j <= i; j++) {
        const evs = mstep(E, m, j);
        if (j === i) onEvents(m, i, evs);
      }
      return m;
    };
    function step(bar) {
      const i = E.U.length,
        op = i ? prevC : bar.o,
        u = { t: bar.t, o: op, h: Math.max(bar.h, op), l: Math.min(bar.l, op), c: bar.c };
      prevC = bar.c;
      E.U.push(u);
      E.D.push({ t: u.t, o: -u.o, h: -u.l, l: -u.h, c: -u.c });
      if (i < from) return (E.out[i] = { t: u.t, ms: 0, trend: 0, hh: NA, base: NA, boc: NA, fib: null, room: { up: null, dn: null }, live: [] });
      // patterns already there follow this candle first
      for (const c of E.liveC) contStep(E, c, i);
      E.liveC = E.liveC.filter(c => c.end == null);
      for (const r of E.liveR) {
        revStep(E, r, i);
        if (r.end != null) revClose(E, r);
      }
      E.liveR = E.liveR.filter(r => r.end == null);
      for (let k = E.sts.length - 1; k >= 0; k--) if (!shoulderStep(E, E.sts[k], i)) E.sts.splice(k, 1); // newest first: the nearest shoulder makes the reversal
      E.lv = E.lv.filter(x => {
        const b = x.M[i];
        if (x.at === i) return true;
        if (csDead(x, b)) return false;
        return csStep(x, b), true;
      });
      // then the structure, which can bring new ones
      const evs = mstep(E, O, i);
      for (const e of evs) {
        if (e.k === "bos") E.bos.push({ i, t: u.t, dir: O.d, lvl: e.lvl });
        if (e.k === "hh") {
          const d = e.d,
            pt = (k, x, body) => E.points.push({ i: x.i, t: E.U[x.i].t, k, w: d * x.w, b: d * body, at: i });
          if (e.hl) pt(d > 0 ? "HL" : "LH", e.hl, e.hl.b);
          pt(d > 0 ? "HH" : "LL", e.hh, e.hh.bt);
        }
      }
      onEvents(O, i, evs);
      if (o.inner && O.d !== 0) {
        const hhNow = evs.find(e => e.k === "hh");
        if (hhNow) A = restart("A", hhNow.hh.i, i);
        else if (A) onEvents(A, i, mstep(E, A, i));
        if (!O.pend && O.pb.i === i) B = restart("B", i, i);
        else if (B) onEvents(B, i, mstep(E, B, i));
      }
      const d = O.d,
        f = O.fib;
      E.out.push({
        t: u.t, ms: d, trend: O.trend, hh: O.hh ? d * O.hh.w : NA, base: O.base ? d * O.base.w : NA, boc: O.hh ? d * O.hh.bt : NA,
        fib: f ? { dir: d, p0: d * f.p0, p100: d * f.p100, l618: d * f.l618, fc27: d * f.fc27, fc68: d * f.fc68, boc: d * f.boc, state: f.state } : null,
        room: { up: csOf(E, 1), dn: csOf(E, -1) },
        // the patterns live at this close. awake: not put to sleep by a BOC touch
        live: [
          ...E.liveC.map(c => ({ k: "c", id: c.id, dir: c.dir, inner: c.inner, fs: c.zoneAt != null, 618: c.t618 != null, 100: c.t100 != null, awake: !c.dormant })),
          ...E.liveR.map(r => ({ k: "r", id: r.id, dir: r.dir, inner: r.inner, conf: r.conf, s2: r.rs != null, awake: !r.dormant })),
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
        sw: { i: c.sw.i, w: d * c.sw.w }, a: { i: c.h1.i, w: d * c.h1.w, p: d * c.h1.bt }, b: { i: c.l1.i, w: d * c.l1.w, p: d * c.l1.b },
        c: c.h2 ? { i: c.h2.i, w: d * c.h2.w } : null,
        fs: d * c.fs, p100: d * c.p100, brk: d * c.brk, boc: c.h2 ? d * c.boc : NA,
        fib: f ? { p0: d * f.p0, p100: d * f.p100, l618: d * f.l618, fc27: d * f.fc27, fc68: d * f.fc68 } : null,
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
        head: { i: r.head.i, p: d * r.head.b, w: d * r.head.w }, dbl: r.dbl, neck: d * r.neck, neckI: r.neckI, up: r.up, down: r.down, // candles: head to the close above the neck, neck to head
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
