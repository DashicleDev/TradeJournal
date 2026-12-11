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

test("inner: read from every candle, so a small pattern inside a pullback is found", () => {
  // up to 104, a pullback to 100, and inside it: up to 102, a higher low, a close above the 102's wick
  const cl = [100, 102, 104, 103, 100, 101, 100.5, 102, 101.5, 103],
    r = F.run(mk(cl)),
    list = r => r.conts.map(c => [c.kind, c.inner, c.at, c.a.i, c.b.i, c.fs, c.p100]);
  // a first leg may start at a swing low: the low of candle 4, up to 101, a higher low, a close above the 101's wick is
  // a BM too, before the range since candle 4 is closed out of. It is done when the next one takes over
  assert.equal(F.DEFAULTS.innerStart, "swing");
  assert.deepEqual(list(r), [["BM", true, 7, 5, 6, 101, 100.5], ["BM", true, 9, 7, 8, 102, 101.5]]);
  assert.deepEqual(list(F.run(mk(cl), { innerStart: "range" })), [["BM", true, 9, 7, 8, 102, 101.5]]);
  // found by the reads from candle 5 and from candle 6: once
  assert.equal(r.bars[9].live.filter(q => q.k === "c").length, 1);
});

test("inner: a read is not cut off at a new outer high or low", () => {
  const r = F.run(walk(800, 7));
  // the last outer high or low that was set when the pattern became valid
  const last = c => r.points.filter(p => (p.k === "HH" || p.k === "LL") && p.at <= c.at).at(-1);
  const across = r.conts.filter(c => c.inner && last(c) && c.sw.i < last(c).i);
  assert.ok(across.length > 0, "an inner pattern whose first leg starts before that high or low");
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
    // [confirmed at, by what then, the outer BOS that made an SoM one a BOS one]: BOS is the outer structure turning
    first = (cl, som) => (v => [v.at, v.bosAt == null ? v.conf : "SoM", v.bosAt])(F.run(mk(cl), { som }).revs[0]);
  assert.deepEqual([first(same, -1), first(same, 0), first(same, 1)], [[13, "BOS", null], [11, "SoM", 13], [11, "SoM", 13]]);
  assert.deepEqual([first(more, -1), first(more, 0), first(more, 1)], [[14, "BOS", null], [14, "BOS", null], [12, "SoM", 14]]);
  // one confirmed by SoM is a BOS one from the outer break on
  const up = F.run(mk(same));
  assert.deepEqual([up.revs[0].label, up.bars[12].live.find(q => q.k === "r").conf, up.bars[13].live.find(q => q.k === "r").conf, up.bos.map(b => b.i)], ["outer reversal BOS", "SoM", "BOS", [13]]);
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
  assert.deepEqual([up(17).kind, up(17).p, up(17).tapped], ["BOC", 112, false]); // no CS above: the pullback's own BOC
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

test("inner break: close past body, wick past wick, or both; the outer structure stays as it is", () => {
  // up to 104 with a wick to 105, a pullback to 102, then 104.5: above H1's body, under its wick
  const bars = mk([100, 102, 104, 103, 102, 104.5, 104.2, 106]);
  bars[2].h = 105;
  const by = innerBreaks => F.run(bars, { innerBreaks }),
    bm = r => r.conts.filter(c => c.kind === "BM" && c.a.i === 2 && c.b.i === 4).map(c => [c.inner, c.at, c.fs, c.p100]);
  assert.deepEqual(bm(by("cw")), [[false, 7, 104, 102]]); // the close above the 105 wick: the outer BM, found once
  assert.deepEqual(bm(by("cb")), [[true, 5, 104, 102], [false, 7, 104, 102]]); // an inner one from the close above the 104 body
  assert.deepEqual(bm(by("ww")), [[false, 7, 104, 102]]); // no wick above 105 before the outer one
  assert.deepEqual(bm(by("cb+ww")), [[false, 7, 104, 102]]); // both: the close above the body is not enough
  bars[5].h = 105.2; // now a wick past the wick, the close still under it
  assert.deepEqual(bm(by("ww")), [[true, 5, 104, 102], [false, 7, 104, 102]]);
  assert.deepEqual(bm(by("cb+ww")), [[true, 5, 104, 102], [false, 7, 104, 102]]);
  bars[5].c = bars[6].o = 103.9; // the wick still past the wick, the close back under the body
  assert.deepEqual(bm(by("cb")), [[true, 6, 104, 102], [false, 7, 104, 102]]);
  // both, on different candles: the wick past the wick on one, the close past the body on the next
  assert.deepEqual(bm(by("cb+ww")), [[true, 6, 104, 102], [false, 7, 104, 102]]);
  assert.equal(F.DEFAULTS.innerBreaks, "cw");
  // the outer structure and its patterns do not move with the setting
  const w = walk(600, 3),
    base = F.run(w),
    outer = r => [r.bos, r.points, r.conts.filter(c => !c.inner), r.bars.map(x => [x.ms, x.trend, x.fib])],
    revs = r => r.revs.filter(v => !v.inner).map(v => [v.at, v.kind, v.conf, v.head.i, v.zone, v.rs, v.end, v.why]),
    alone = F.run(w, { inner: false });
  for (const k of ["cb", "ww", "cb+ww"]) {
    const r = F.run(w, { innerBreaks: k });
    assert.deepEqual(outer(r), outer(base));
    assert.deepEqual(revs(r), revs(alone)); // the outer reversals: those the outer structure gives by itself
    assert.ok(r.conts.some(c => c.inner) && r.revs.some(v => v.inner));
  }
  // a reversal's confirmation is not the inner rule's: a close above the neck's body, a BOS only when the outer
  // structure has turned to its side at or after the head
  for (const k of ["cw", "cb"]) {
    const r = F.run(w, { innerBreaks: k });
    for (const v of r.revs.filter(v => v.conf === "BOS")) assert.ok(r.bos.some(b => b.dir === v.dir && b.i >= v.head.i && b.i <= (v.bosAt ?? v.at)), `${k}: a BOS reversal at ${v.at} without an outer BOS`);
    assert.ok(r.revs.some(v => v.inner && v.conf === "SoM"));
  }
});

test("inner: the first leg starts at the pullback before it, not where an older read turned", () => {
  // a deep low, a rally to 96, then down in steps: 90, a pullback to 92, 87, a pullback to 89, 85. The second BW is found
  // by a read that turned bearish at 87 (its first leg would start at the 96 top) and by one that follows the steps
  const bars = mk([100, 90, 80, 82, 88, 92, 96, 93, 90, 92, 91, 87, 89, 88.5, 85]),
    bw = F.run(bars).conts.map(c => [c.kind, c.inner, c.sw.i, c.a.i, c.b.i, c.at]);
  assert.deepEqual(bw, [
    ["BW", true, 6, 8, 9, 11], // no pullback before it: from the top
    ["BW", true, 9, 11, 12, 14], // from the pullback high at 92
  ]);
});

test("a left shoulder is its body: highs with the same body are one S1", () => {
  let two = 0;
  for (const innerBreaks of ["cw", "ww", "cb+ww"])
    for (const seed of [3, 7, 11]) {
      const r = F.run(walk(900, seed), { innerBreaks });
      for (const v of r.revs) {
        assert.equal(new Set(v.zones.map(z => z.edge)).size, v.zones.length);
        if (v.zones.length > 1) two++;
      }
    }
  assert.ok(two > 0); // shoulders with different bodies still give more than one S1
});

test("no look-ahead, streaming, and bearish is the exact mirror", () => {
  for (const [seed, innerBreaks] of [[1, "cw"], [7, "cw"], [42, "cw"], [1, "cb"], [7, "ww"], [42, "cb+ww"]]) {
    const bars = walk(400, seed),
      run = (b, o) => F.run(b, { innerBreaks, ...o }),
      full = run(bars);
    assert.ok(full.conts.length > 20 && full.revs.length > 5);
    for (const k of [50, 137, 260, 399]) assert.deepEqual(run(bars.slice(0, k + 1)).bars[k], full.bars[k]);
    const e = F.create({ innerBreaks });
    bars.forEach((b, i) => assert.deepEqual(e.step(b), full.bars[i]));
    // every price negated (high and low swapped): BM <-> BW, IHS <-> HS, the same bars
    const neg = run(bars.map(b => ({ t: b.t, o: -b.o, h: -b.l, l: -b.h, c: -b.c })));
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

test("an IC shoulder is an up candle between two bigger down candles: the one after the low, or the low's own candle", () => {
  const bars = walk(3000, 11),
    r = F.run(bars),
    bd = b => Math.abs(b.c - b.o);
  let own = 0,
    after = 0;
  for (const v of r.revs)
    for (const z of v.zones.filter(z => z.ic)) {
      // the IC's body is the zone; mirrored for an HS
      const j = [z.s, z.s + 1].find(j => bars[j].c === z.edge && bars[j].o === z.wick),
        d = v.dir;
      assert.ok(j != null, "the zone is the body of the shoulder's candle or the one after it");
      assert.ok(d * (bars[j].c - bars[j].o) > 0 && d * (bars[j - 1].c - bars[j - 1].o) < 0 && d * (bars[j + 1].c - bars[j + 1].o) < 0);
      assert.ok(bd(bars[j - 1]) > bd(bars[j]) && bd(bars[j + 1]) > bd(bars[j]));
      j === z.s ? own++ : after++;
    }
  assert.ok(own > 0 && after > 0, `both kinds: ${own} own, ${after} after`);
});

test("a level holds from its touch until a candle closes past it", () => {
  const bars = walk(3000, 5),
    r = F.run(bars);
  let held = 0,
    through = 0;
  r.bars.forEach((s, i) => {
    for (const q of s.live.filter(q => q.k === "c")) {
      const c = r.conts[q.id];
      if (!q.fs) assert.equal(q.fsH, false); // not touched: not holding
      else {
        // holding: no close past the FS from the touching candle on
        let x = false;
        for (let j = c.zoneAt; j <= i; j++) if (c.dir * (bars[j].c - c.fs) < 0) x = true;
        assert.equal(q.fsH, !x);
        x ? through++ : held++;
      }
    }
  });
  assert.ok(held > 0 && through > 0, `both: ${held} held, ${through} closed through`);
});

test("an S1 zone and a fib level hold from their touch until a candle closes past them", () => {
  const bars = walk(3000, 5),
    r = F.run(bars);
  let held = 0,
    through = 0,
    fh = 0,
    fx = 0;
  r.bars.forEach((s, i) => {
    for (const q of s.live.filter(q => q.k === "r")) {
      const v = r.revs[q.id];
      if (!q.s2) assert.equal(q.s2H, false);
      else if (v.zones.every(z => z.at < v.rs)) {
        // (a shoulder added after the touch, also on its candle, can move the zone: the level that was touched is the one that counts)
        let x = false;
        for (let j = v.rs; j <= i; j++) if (v.dir * (bars[j].c - v.zone) < 0) x = true;
        assert.equal(q.s2H, !x);
        x ? through++ : held++;
      }
    }
    if (s.fib && s.fib.state === "waiting") assert.equal(s.fib.x, false);
    if (s.fib && s.fib.state === "active") s.fib.x ? fx++ : fh++;
  });
  assert.ok(held > 0 && through > 0 && fh > 0 && fx > 0, `${held} held, ${through} through, fib ${fh} / ${fx}`);
});

test("a candle known to make its low first: a new action and then a BOC touch leaves the continuation asleep", () => {
  const plain = walk(3000, 5),
    first = plain.map(b => ({ ...b, lf: true })),
    a = F.run(plain),
    b = F.run(first);
  let both = 0;
  // without the order the new action counts last: such a candle is never a BOC touch
  for (const c of a.conts) for (const i of c.actions) assert.ok(!c.bocAt.includes(i));
  for (const c of b.conts.filter(c => c.dir > 0 && c.boc != null))
    for (const i of c.actions) {
      const hi = Math.max(first[i].h, first[i - 1].c);
      if (hi >= c.boc && (c.end == null || i < c.end)) assert.ok(c.bocAt.includes(i), `candle ${i}`), both++;
    }
  assert.ok(both > 0, "some candle does both");
});

test("room: a candle that taps the BOC and makes the new low goes by the order inside it", () => {
  // up to 111, the first down candle sets the HH and its BOC (110); a lower low, then a wick up to the BOC: tapped
  const bars = [
      [100, 101, 99, 100],
      [100, 106, 100, 105],
      [105, 111, 105, 110],
      [110, 110.5, 106, 107],
      [107, 108, 104, 105],
      [105, 110.2, 104.5, 106],
    ].map(([o, h, l, c], i) => ({ t: i * 864e5, o, h, l, c })),
    // the last candle reaches the BOC and makes a new low (102, under 104). Outer only: the inner BW that drop makes is a nearer level
    up = lf => F.run([...bars, { t: 6 * 864e5, o: 106, h: 110.5, l: 102, c: 103, lf }], { inner: false }).bars.map(s => s.room.up && [s.room.up.kind, s.room.up.p, s.room.up.tapped]);
  assert.deepEqual(up(false).slice(3), [["BOC", 110, false], ["BOC", 110, false], ["BOC", 110, true], ["BOC", 110, false]]); // the high first, then the new low: free again
  assert.deepEqual(up(true)[6], ["BOC", 110, true]); // the low first, then the tap
  assert.deepEqual(up(undefined)[6], ["BOC", 110, true]); // the order is not known: tapped
});

test("inner: a first leg from a swing low under a big candle's high (ADP weekly, 2026-04)", () => {
  // a down move, the head candle (high 206.54, low 188.16), a leg up that stays under that high, a leg down, then a
  // close through the leg up's wick: a BM at that close, FS = the leg up's body top, 100 = the leg down's body low
  const bars = [
      [215, 216, 208, 209],
      [209, 210, 197.08, 204.01],
      [203.49, 206.54, 188.16, 188.79],
      [188.26, 202.14, 188.26, 200.47],
      [200.47, 206.1, 194.9, 196.53],
      [195.85, 216.55, 195.7, 214.21],
    ].map(([o, h, l, c], i) => ({ t: i * 6048e5, o, h, l, c })),
    bm = o => F.run(bars, o).conts.filter(c => c.dir > 0).map(c => [c.inner, c.at, c.fs, c.p100, c.a.w]);
  assert.deepEqual(bm({}), [[true, 5, 200.47, 196.53, 206.1]]);
  assert.deepEqual(bm({ innerStart: "range" }), []); // the leg up never closes above the head candle's high
  // the outer structure does not move with it
  const outer = o => (r => [r.bos, r.points, r.conts.filter(c => !c.inner)])(F.run(bars, o));
  assert.deepEqual(outer({}), outer({ innerStart: "range" }));
});
