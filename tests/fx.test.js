// Forex engine tests (js/fx.js, built from the Glossary). Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../js/fx.js");

// closes -> no-gap candles, every wick 0.2 past the body
const mk = cl => cl.map((c, i) => ({ t: i * 864e5, o: i ? cl[i - 1] : c, h: Math.max(i ? cl[i - 1] : c, c) + 0.2, l: Math.min(i ? cl[i - 1] : c, c) - 0.2, c }));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
function walk(n, seed) {
  let x = seed >>> 0 || 1,
    p = 1.1;
  const r = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = p,
      c = o + (r() - 0.5) * 0.03,
      h = Math.max(o, c) + r() * 0.01,
      l = Math.min(o, c) - r() * 0.01;
    out.push({ t: i * 864e5, o, h, l, c });
    p = c;
  }
  return out;
}

// up to 104, 108, 112 with pullbacks, a break down to 92 with one bounce, then back up
const A = [100, 102, 104, 103, 101, 102, 106, 108, 107, 105, 103, 104, 110, 112, 111, 109, 108, 104, 100, 96, 98, 95, 92, 94, 97, 99, 98, 101, 104];

test("structure: highs and lows, BOS, trend", () => {
  const r = F.run(mk(A));
  assert.deepEqual(
    r.points.map(p => [p.k, p.i, p.w, p.b]),
    [["HH", 2, 104.2, 104], ["HL", 4, 100.8, 101], ["HH", 7, 108.2, 108], ["HL", 10, 102.8, 103], ["HH", 13, 112.2, 112], ["LL", 19, 95.8, 96], ["LH", 20, 98.2, 98], ["LL", 22, 91.8, 92], ["HH", 25, 99.2, 99]],
  );
  // a high is only set on the first down candle after it
  assert.deepEqual(r.points.map(p => p.at), [3, 8, 8, 14, 14, 20, 23, 23, 26]);
  // BOS: the first close below the last HL's wick, then the first close above the last LH's wick
  assert.deepEqual(r.bos.map(b => [b.i, b.dir, b.lvl]), [[18, -1, 102.8], [25, 1, 98.2]]);
  assert.deepEqual([r.bars[17].ms, r.bars[18].ms, r.bars[24].ms, r.bars[25].ms], [1, -1, -1, 1]);
  // trend: the last time there were 2 in a row; a BOS alone does not turn it
  assert.deepEqual([r.bars[7].trend, r.bars[8].trend, r.bars[22].trend, r.bars[23].trend, r.bars[28].trend], [0, 1, 1, -1, -1]);
  // BOC: the body top of the first down candle after the HH
  assert.equal(r.bars[8].boc, 108);
});

test("continuation: valid on the leg-3 close, levels, replaced, BOS", () => {
  const r = F.run(mk(A)),
    [m1, m2, w, m3] = r.conts.filter(c => !c.inner);
  assert.deepEqual([m1.kind, m1.at, m1.a.i, m1.b.i, m1.fs, m1.p100, m1.brk], ["BM", 6, 2, 4, 104, 101, 100.8]);
  assert.deepEqual([m1.c.i, m1.c.w, m1.boc], [7, 108.2, 108]); // H2 and the BOC come with the first down candle
  near(m1.fib.l618, 108.2 - 0.618 * 7.2);
  near(m1.fib.fc27, 108.2 + 0.27 * 7.2);
  near(m1.fib.fc68, 108.2 + 0.68 * 7.2);
  assert.deepEqual([m1.zoneAt, m1.end, m1.why], [10, 12, "done"]); // leg 5 closes above H2's wick: the next one takes over
  assert.deepEqual([m2.at, m2.a.i, m2.b.i, m2.actions, m2.end, m2.why], [12, 7, 10, [16, 17], 18, "bos"]);
  assert.deepEqual([w.kind, w.at, w.a.w, w.fs, w.p100, w.brk, w.boc, w.end, w.why], ["BW", 21, 95.8, 96, 98, 98.2, 92, 25, "bos"]);
  assert.deepEqual([m3.kind, m3.at, m3.state], ["BM", 27, "run"]);
  assert.equal(r.conts.filter(c => !c.inner && c.end == null).length, 1); // only the newest one is live
});

test("continuation: zone, BOC touch, new action, fakeout", () => {
  //            H1        L1   leg 3      H2   zone   BOC    deeper  under 100  back   leg 5
  const r = F.run(mk([100, 104, 102, 101, 105, 107, 106, 103.5, 106.9, 103, 100.9, 102, 108])),
    m = r.conts[0];
  assert.deepEqual([m.at, m.fs, m.p100, m.brk, m.boc], [4, 104, 101, 100.8, 107]);
  assert.deepEqual([m.zoneAt, m.t618, m.t100], [7, 7, 10]);
  assert.deepEqual(m.bocAt, [8]); // a touch of the BOC after the zone: dormant
  assert.deepEqual(m.actions, [7, 9, 10]); // every deeper wick of leg 4 is a new action; the one at 9 makes it valid again
  assert.deepEqual(m.fake, [11]); // closed between the 100 and L1's wick, next close back above the 100
  assert.deepEqual([m.end, m.why], [12, "done"]);
  // state as it stood on the way
  const at = n => F.run(mk([100, 104, 102, 101, 105, 107, 106, 103.5, 106.9, 103, 100.9, 102, 108].slice(0, n + 1))).conts[0].state;
  assert.deepEqual([at(5), at(6), at(7), at(8), at(9)], ["run", "wait", "live", "dormant", "live"]);
  // the same in the candles' own snapshots: the outer BM as it stood at each close
  const lv = i => r.bars[i].live.find(q => q.k === "c" && q.dir === 1 && !q.inner);
  assert.deepEqual([lv(3), lv(4).fs, lv(7).fs, lv(7).awake, lv(8).awake, lv(9).awake, lv(9)[100], lv(10)[100], lv(12).fs], [undefined, false, true, true, false, true, false, true, false]);
  // the small BW inside leg 4 is inner, and cannot end the outer BM
  const w = r.conts[1];
  assert.deepEqual([w.kind, w.inner, w.at, w.a.i, w.b.i], ["BW", true, 9, 7, 8]);
});

test("reversal: IHS on a BW with a BOS, S2, done; HS expires", () => {
  const r = F.run(mk(A)),
    [hs, ihs] = r.revs;
  // HS: S1 = H1 of the last BM, head = the highest body, neck = the lowest body bottom between them
  assert.deepEqual([hs.kind, hs.label, hs.at, hs.head.i, hs.head.p, hs.neck], ["HS", "outer reversal BOS", 18, 13, 112, 103]);
  assert.deepEqual(hs.zones.map(z => [z.s, z.edge, z.wick]), [[7, 108, 108.2], [2, 104, 104.2]]); // the older BM's H1 adds a zone
  assert.deepEqual([hs.end, hs.why], [21, "expired"]); // a BW appears with its 100 below the neck
  assert.deepEqual([ihs.kind, ihs.label, ihs.at, ihs.head.i, ihs.head.p, ihs.neck], ["IHS", "outer reversal BOS", 25, 22, 92, 98]);
  // an IC shoulder: the zone is the IC's whole body
  assert.deepEqual(ihs.zones.map(z => [z.s, z.ic, z.wick, z.edge]), [[19, true, 96, 98]]);
  assert.deepEqual([ihs.rs, ihs.top.w, ihs.boc, ihs.end, ihs.why], [26, 99.2, 99.2, 27, "done"]); // after S2, a close above the new high
  near(ihs.fib.l618, 99.2 - 0.618 * 7.2); // the new high's wick (0) to the head's body (100)
  const bm = r.conts.at(-1); // the BM it forms takes over: H1 = the new high, L1 = S2
  assert.deepEqual([bm.kind, bm.at, bm.a.i, bm.b.i], ["BM", 27, 25, 26]);
});

test("reversal: SoM without a BOS, and the BW's fakeout", () => {
  //                 L1        H1   leg 3         head  fast up   back  S2     above the new high
  const cl = [120, 116, 117, 118, 114, 113, 112, 111, 115, 118.1, 117, 116.2, 118.5],
    r = F.run(mk(cl)),
    ihs = r.revs[0],
    w = r.conts[0];
  // the close is above the neck (H1's body top) but under H1's wick: no BOS; up in 2 candles, down in 4: SoM
  assert.deepEqual([ihs.label, ihs.at, ihs.neck, ihs.head.i, ihs.head.p], ["outer reversal SoM", 9, 118, 7, 111]);
  assert.equal(r.bars[9].ms, -1); // the outer MS is still bearish
  assert.deepEqual(w.fake, [10]);
  assert.deepEqual([ihs.zone, ihs.rs, ihs.end, ihs.why], [116, 11, 12, "done"]);
  assert.deepEqual(r.bos.map(b => [b.i, b.dir]), [[12, 1]]);
  assert.deepEqual([ihs.up, ihs.down], [2, 4]);
  // opts.som: how many candles the move up may take against the move down (4 here); the default is the same number
  assert.equal(F.DEFAULTS.som, 0);
  const same = [120, 116, 117, 118, 114, 113, 112, 111, 113, 115, 117, 118.1, 117, 118.5], // up in 4
    more = [120, 116, 117, 118, 114, 113, 112, 111, 112, 113, 114, 115, 118.1, 117, 118.5], // up in 5
    first = (cl, som) => (v => [v.label, v.at])(F.run(mk(cl), { som }).revs[0]);
  assert.deepEqual([first(same, -1), first(same, 0), first(same, 1)], [["outer reversal BOS", 13], ["outer reversal SoM", 11], ["outer reversal SoM", 11]]);
  assert.deepEqual([first(more, -1), first(more, 0), first(more, 1)], [["outer reversal BOS", 14], ["outer reversal BOS", 14], ["outer reversal SoM", 12]]);
});

test("reversal: double head", () => {
  // head at 7 (body close 111). Candle 8 opens there, so its wick under 111 does not count; candle 9's does
  const run = c9 => F.run(mk([120, 116, 117, 118, 114, 113, 112, 111, 112.5, c9, 115, 118.1, 117])).revs[0];
  assert.deepEqual([run(111.1).dbl, run(111.1).head.i, run(111.1).head.p], [true, 7, 111]); // wick to 110.9, close above 111
  assert.equal(run(111.3).dbl, false); // wick to 111.1: not under the body close
  assert.deepEqual([run(110.9).dbl, run(110.9).head.i], [false, 9]); // a close under it is a new head
});

test("reversal: a close under the head's body is invalid; BOC touch and new action after S2", () => {
  const base = [120, 116, 117, 118, 114, 113, 112, 111, 115, 118.1, 117, 116.2];
  const bad = F.run(mk([...base, 113, 110.5])).revs[0];
  assert.deepEqual([bad.end, bad.why], [13, "invalid"]);
  // after S2 (11): a wick to the new high (118.3) without a close above it, then a wick under S2's low
  const r = F.run(mk([...base, 118.2, 117, 115.5])).revs[0];
  assert.deepEqual([r.rs, r.bocAt, r.actions], [11, [12], [11, 14]]);
  assert.equal(F.run(mk([...base, 118.2])).revs[0].state, "dormant");
  assert.equal(r.state, "live");
});

test("fib: follows the outer MS, active on the 61.8, done on the BOC", () => {
  const r = F.run(mk([100, 104, 102, 101, 105, 107, 106, 103.5, 106.9, 103])),
    f = r.bars[6].fib;
  assert.deepEqual([f.dir, f.p0, f.p100, f.boc, f.state], [1, 107.2, 101, 107, "waiting"]); // HH wick to its HL's body
  assert.deepEqual([r.bars[7].fib.state, r.bars[8].fib.state], ["active", "done"]);
  // after a BOS the first LL's 100 is the body top of the last HH
  const a = F.run(mk(A));
  assert.equal(a.bars[18].fib, null);
  assert.deepEqual([a.bars[20].fib.dir, a.bars[20].fib.p0, a.bars[20].fib.p100], [-1, 95.8, 112]);
});

test("room: the closest structure against, tapped, back on a new action", () => {
  const r = F.run(mk(A)),
    up = i => r.bars[i].room.up;
  assert.equal(up(17), null); // nothing above: room
  assert.deepEqual([up(18).kind, up(18).p, up(18).tapped], ["HS", 104, false]); // the HS's nearest S1 zone
  assert.deepEqual([up(21).kind, up(21).p, up(21).tapped], ["BW", 96, false]); // the BW's FS is closer
  assert.equal(up(24).tapped, true); // a wick reached it
  assert.deepEqual([up(25).kind, up(25).tapped], ["HS", false]); // the BW is broken: the next one up
  // tapped, then a wick under the low before the tap: the room is back; the tap does not hand over to the next CS
  const cl = [120, 116, 118, 114, 112, 116.5, 115, 111];
  const b = F.run(mk(cl)).bars.map(x => x.room.up);
  assert.deepEqual([b[3].kind, b[3].p, b[3].tapped, b[5].tapped, b[6].tapped, b[7].tapped], ["BW", 116, false, true, true, false]);
});

test("lookback: reads the last N candles only, indexes stay those of the full list", () => {
  const bars = walk(400, 3),
    N = 120,
    off = bars.length - N,
    a = F.run(bars, { lookback: N }),
    b = F.run(bars.slice(off));
  const cs = (q, o) => q && { ...q, at: q.at - o },
    snap = (x, o) => ({ ...x, room: { up: cs(x.room.up, o), dn: cs(x.room.dn, o) } });
  assert.deepEqual(a.bars.slice(off).map(x => snap(x, off)), b.bars.map(x => snap(x, 0)));
  assert.ok(a.bars.slice(0, off).every(x => x.ms === 0 && !x.fib && !x.room.up && !x.room.dn && !x.live.length));
  assert.ok(b.conts.length > 5 && b.revs.length > 1);
  assert.deepEqual(a.points.map(p => [p.i - off, p.k, p.w]), b.points.map(p => [p.i, p.k, p.w]));
  assert.deepEqual(a.conts.map(c => [c.at - off, c.kind, c.inner, c.fs, c.a.i - off, c.why]), b.conts.map(c => [c.at, c.kind, c.inner, c.fs, c.a.i, c.why]));
  assert.deepEqual(a.revs.map(v => [v.at - off, v.label, v.head.i - off, v.zone, v.why]), b.revs.map(v => [v.at, v.label, v.head.i, v.zone, v.why]));
  assert.deepEqual(F.run(bars, { lookback: 0 }), F.run(bars));
  assert.deepEqual(F.run(bars, { from: off }), a);
});

test("no look-ahead, streaming, and bearish is the exact mirror", () => {
  for (const seed of [1, 7, 42]) {
    const bars = walk(400, seed),
      full = F.run(bars);
    assert.ok(full.conts.length > 20 && full.revs.length > 5);
    for (const k of [50, 137, 260, 399]) assert.deepEqual(F.run(bars.slice(0, k + 1)).bars[k], full.bars[k]);
    const e = F.create();
    bars.forEach((b, i) => assert.deepEqual(e.step(b), full.bars[i]));
    // every price negated (high and low swapped): BM <-> BW, IHS <-> HS, the same bars
    const neg = F.run(bars.map(b => ({ t: b.t, o: -b.o, h: -b.l, l: -b.h, c: -b.c })));
    assert.deepEqual(neg.bos.map(b => [b.i, b.dir]), full.bos.map(b => [b.i, -b.dir]));
    assert.deepEqual(neg.points.map(p => [p.i, p.k]), full.points.map(p => [p.i, { HH: "LL", LL: "HH", HL: "LH", LH: "HL" }[p.k]]));
    assert.deepEqual(neg.conts.map(c => [c.at, -c.dir, c.inner, -c.fs, c.end, c.why, c.actions.length]), full.conts.map(c => [c.at, c.dir, c.inner, c.fs, c.end, c.why, c.actions.length]));
    assert.deepEqual(neg.revs.map(c => [c.at, -c.dir, c.label, -c.zone, c.rs, c.end, c.why]), full.revs.map(c => [c.at, c.dir, c.label, c.zone, c.rs, c.end, c.why]));
    for (const c of full.conts) {
      if (c.end != null) assert.ok(["bos", "done"].includes(c.why));
      assert.ok(c.dir * (c.fs - c.p100) > 0 && c.dir * (c.p100 - c.brk) >= 0); // FS beyond the 100, the 100 at or inside L1's wick
    }
    for (const v of full.revs) assert.ok(v.dir * (v.neck - v.head.p) > 0 && v.zones.every(z => v.dir * (z.edge - v.head.p) > 0));
  }
});
