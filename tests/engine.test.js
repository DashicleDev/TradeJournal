// Weekly phase engine tests. Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../js/engine.js");

const W = 7 * 864e5;
const bars = rows => rows.map(([o, h, l, c], i) => ({ t: i * W, o, h, l, c }));

// seeded random walk of weekly candles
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
    out.push({ t: i * W, o, h, l, c });
    p = c;
  }
  return out;
}
const same = (a, b) => assert.deepEqual(JSON.stringify(a), JSON.stringify(b));

// HH, LL, bounce into the 61.8 (phase 2), BOC touch (3), impulsive close (4), new LL (1)
const CASE = bars([
  [108, 109, 107, 108],
  [108, 111, 107.5, 110],
  [110, 110.5, 106, 107], // HH 111 confirmed
  [107, 107.5, 101, 102],
  [102, 104, 100, 103], // LL 100 confirmed: bearish cycle, base 110, BOC 102
  [103, 106.5, 102.5, 106], // 61.8 level 106.18 hit: phase 2
  [106, 106.2, 101.5, 102], // BOC 102 touched: phase 3
  [102, 102.5, 95, 96], // impulsive close below the BOC: phase 4
  [96, 97, 94, 96.5], // against-colour candle after a new low: new LL, phase 1
]);

test("hand case: phases 1 -> 2 -> 3 -> 4 -> 1", () => {
  const o = E.run(CASE, { avgLen: 3 });
  assert.deepEqual(o.map(x => x.phase), [0, 0, 1, 1, 1, 2, 3, 4, 1]);
  assert.equal(o[2].swing, 1);
  assert.equal(o[4].swing, -1);
  assert.equal(o[4].dir, -1);
  assert.equal(o[4].ext, 100);
  assert.equal(o[4].base, 110);
  assert.equal(o[4].boc, 102);
  assert.ok(Math.abs(o[5].lvl - 106.18) < 1e-9);
  assert.equal(o[8].swing, -1);
  assert.equal(o[8].trend, -1);
  assert.equal(o[8].ext, 94);
  assert.equal(o[8].base, 106);
});

test("phase 4 only on a closed bar", () => {
  const e = E.create({ avgLen: 3 });
  CASE.slice(0, 7).forEach(b => e.step(b));
  assert.equal(e.step(CASE[7], false).phase, 3); // open bar: stays in phase 3
  assert.equal(e.step(CASE[7], true).phase, 4); // same bar closed: phase 4
});

test("open bar does not change the state", () => {
  const b = walk(300, 7);
  const ref = E.run(b);
  const e = E.create();
  const out = b.map((x, i) => {
    if (i % 3 === 0) e.step({ ...x, c: x.o, h: x.h + 0.05, l: x.l - 0.05 }, false); // a different open-bar tick first
    return e.step(x);
  });
  same(out, ref);
});

test("no look-ahead: later bars never change earlier output", () => {
  for (const seed of [1, 2, 3]) {
    const b = walk(250, seed),
      full = E.run(b);
    for (const k of [20, 77, 150, 249]) same(E.run(b.slice(0, k)), full.slice(0, k));
  }
});

test("deterministic", () => same(E.run(walk(400, 9)), E.run(walk(400, 9))));

test("invariants on random data", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const o = E.run(walk(400, seed));
    let started = false;
    for (const x of o) {
      assert.ok([0, 1, 2, 3, 4].includes(x.phase));
      if (x.dir !== 0) started = true;
      if (started) assert.ok(x.phase >= 1, "phase 0 after the first swing");
      if (x.changes.length) assert.equal(x.changes[x.changes.length - 1], x.phase);
      if (x.swing) assert.equal(x.swing, x.structure);
      if (!Number.isNaN(x.lvl)) {
        const lo = Math.min(x.ext, x.base),
          hi = Math.max(x.ext, x.base);
        assert.ok(x.lvl >= lo - 1e-12 && x.lvl <= hi + 1e-12, "61.8 level between ext and base");
      }
    }
    assert.ok(o.some(x => x.phase === 4) && o.some(x => x.phase === 2), "random data reaches phases 2 and 4");
  }
});

test("rules 2026-12-05(b): flip bar is phase 1, or 4 out of a failed phase 2; a provisional leg can reach phase 4", () => {
  let p4prov = 0,
    brk4 = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const o = E.run(walk(400, seed));
    for (let i = 1; i < o.length; i++) {
      const x = o[i];
      if (x.prov && !x.swing && x.dir !== o[i - 1].dir) {
        // flip bar: phase 1, or phase 4 when it breaks out of phase 2 (rules 2026-12-05b); never 2 or 3
        const pp = o[i - 1].phase;
        assert.deepEqual(x.changes, pp === 2 ? [4] : pp === 3 ? [2, 4] : [1], "flip bar: 4 out of phase 2, 2>4 out of 3, else 1");
        brk4 += x.phase === 4;
      }
      if (x.prov && o[i - 1].prov && x.dir === o[i - 1].dir && x.changes.includes(4)) p4prov++;
    }
  }
  assert.ok(p4prov > 0, "a close beyond the provisional BOC can be phase 4");
  assert.ok(brk4 > 0, "a failed phase 2 shows phase 4");
});

test("MS line legs chain swing to swing", () => {
  for (let seed = 1; seed <= 10; seed++) {
    const o = E.run(walk(400, seed));
    let prev = null,
      n = 0;
    o.forEach((x, i) => {
      if (!x.swing) return assert.equal(x.leg, null);
      const g = x.leg;
      assert.ok(g.to[0] <= i, "swing point not in the future");
      if (prev) assert.deepEqual(g.from, prev.to, "leg starts where the last one ended");
      const up = g.to[1] > (g.mid || g.from || g.to)[1];
      if (g.from) assert.equal(up ? 1 : -1, x.swing, "HH leg goes up, LL leg goes down");
      if (g.mid) assert.ok(g.mid[0] >= g.from[0] && g.mid[0] <= g.to[0], "HL / LH between the swings (can be on the swing candle itself)");
      prev = g;
      n++;
    });
    assert.ok(n > 5);
  }
});

test("rules 2026-12-05c: a second close further past the BOC than the first is phase 4", () => {
  // bearish cycle as in the hand case (BOC 102, 61.8 106.18), at phase 3 after the BOC touch
  const base = CASE.slice(0, 7).map(b => [b.o, b.h, b.l, b.c]);
  const run = rows => E.run(bars([...base, ...rows]));
  // 1st close past the BOC, small: no phase 4
  let o = run([[102, 102.3, 101.4, 101.8]]);
  assert.equal(o[7].phase, 3);
  // 2nd close, further below than the 1st (small candle again): phase 4
  o = run([[102, 102.3, 101.4, 101.8], [101.8, 101.9, 101.3, 101.6]]);
  assert.equal(o[8].phase, 4);
  // 2nd close past the BOC but not further than the 1st: still phase 3
  o = run([[102, 102.3, 101.4, 101.8], [101.8, 102.1, 101.5, 101.9]]);
  assert.equal(o[8].phase, 3);
});

test("rules 2026-12-05e: a week in phase 2/3 that closes beyond the LL / HH is phase 4; a wick is not enough", () => {
  const base = CASE.slice(0, 6).map(b => [b.o, b.h, b.l, b.c]); // bearish cycle in phase 2, LL wick 100, BOC 102
  // small candle that closes below the LL 100: 3 > 4
  const o = E.run(bars([...base, [101, 101.5, 99.5, 99.8]]));
  assert.deepEqual(o[6].changes, [3, 4]);
  assert.equal(o[6].phase, 4);
  // wick below the LL but closes back above the BOC: stays phase 3
  assert.equal(E.run(bars([...base, [104, 104.5, 99.5, 102.5]]))[6].phase, 3);
});

test("rules 2026-12-05f: phase 4 ends at the first against-colour candle, also without a new extreme", () => {
  // 12 quiet weeks (so the average body exists), then the bearish hand case: LL wick 100, BOC 102
  const warm = [...Array(12)].map((_, k) => (k % 2 ? [108, 108.6, 107.6, 108.2] : [108.2, 108.7, 107.7, 108]));
  const rows = [...warm, ...CASE.slice(0, 6).map(b => [b.o, b.h, b.l, b.c]),
    [106, 106.2, 101.5, 105.5], // touches the BOC: 3
    [105.5, 105.6, 100.3, 100.5], // impulsive close below the BOC, above the LL: 4
    [100.5, 101.8, 100.2, 101.5], // blue candle, no new low: ends phase 4
  ];
  const o = E.run(bars(rows));
  assert.deepEqual(o.slice(-3).map(x => x.phase), [3, 4, 1]);
  assert.equal(o.at(-1).ext, 100, "no close beyond the last swing: the fib stays");
  // before: phase 4 only ended after a new extreme beyond the LL wick
});

test("rules 2026-12-05h: a BOS pulls the fib from the new extreme wick to the body of the swing it breaks", () => {
  let flips = 0;
  for (const seed of [3, 7, 11, 21, 42]) {
    const B = walk(500, seed),
      o = E.run(B);
    let lastHHBody = NaN,
      lastLLBody = NaN,
      prevSwing = 0;
    o.forEach(x => {
      if (x.swing === 1 && prevSwing === -1 && !Number.isNaN(lastLLBody)) (flips++, assert.equal(x.base, lastLLBody));
      if (x.swing === -1 && prevSwing === 1 && !Number.isNaN(lastHHBody)) (flips++, assert.equal(x.base, lastHHBody));
      if (x.swing === 1) (lastHHBody = x.boc, (prevSwing = 1));
      if (x.swing === -1) (lastLLBody = x.boc, (prevSwing = -1));
    });
  }
  assert.ok(flips > 10);
});

test("the 100 level (base) comes from a body edge of the candle at baseT", () => {
  for (const seed of [5, 9, 13]) {
    const B = walk(400, seed),
      at = new Map(B.map(b => [b.t, b]));
    E.run(B).forEach(o => {
      if (Number.isNaN(o.base)) return;
      const b = at.get(o.baseT);
      assert.ok(b && (o.base === Math.min(b.o, b.c) || o.base === Math.max(b.o, b.c)));
    });
  }
});

test("baseBos: set on a BOS swing, cleared on a swing in the same direction", () => {
  let bos = 0,
    cont = 0;
  for (const seed of [3, 7, 11]) {
    let prev = 0;
    E.run(walk(500, seed)).forEach(x => {
      if (!x.swing) return;
      if (prev && x.swing !== prev) (bos++, assert.equal(x.baseBos, true));
      if (prev && x.swing === prev && !Number.isNaN(x.base)) (cont++, assert.equal(x.baseBos, false));
      prev = x.swing;
    });
  }
  assert.ok(bos > 5 && cont > 5);
});

// Journal check: the engine around a trade date
test("check: compares logged phase and MS with the week before and the week of the trade", () => {
  const S = Date.parse("2026-01-04T22:00:00Z"), // a Sunday evening: the week of Monday 2026-01-05
    B = [0, 1, 2].map(i => ({ t: S + i * W })),
    O = [
      { phase: 1, changes: [], structure: 1 },
      { phase: 3, changes: [2, 3], structure: 1 },
      { phase: 3, changes: [], structure: -1 },
    ];
  // Wednesday of the second week: phase 1 before it, 2 and 3 inside it
  let r = E.check(B, O, "2026-01-14", { fase: 2, ms: "for", dir: 1 });
  assert.deepEqual(r.phases, [1, 2, 3]);
  assert.equal(r.phaseOk, true);
  assert.equal(r.msOk, true);
  r = E.check(B, O, "2026-01-14", { fase: 4, ms: "for", dir: -1 });
  assert.equal(r.phaseOk, false);
  assert.equal(r.msOk, false);
  // the structure turned in the trade's week: either side agrees
  assert.deepEqual(E.check(B, O, "2026-01-20", { fase: 3, ms: "against", dir: 1 }).ms, ["for", "against"]);
  // a tag that was not logged is not judged
  r = E.check(B, O, "2026-01-14", { dir: 1 });
  assert.equal(r.phaseOk, null);
  assert.equal(r.msOk, null);
  // the week after the last candle: only the week before is known
  r = E.check(B, O, "2026-01-27", { fase: 3, ms: "against", dir: 1 });
  assert.equal(r.cur, null);
  assert.equal(r.phaseOk, true);
  assert.equal(r.msOk, true);
  // outside the candles
  assert.equal(E.check(B, O, "2025-12-30", { fase: 1, dir: 1 }), null);
  assert.equal(E.check(B, O, "2026-03-01", { fase: 1, dir: 1 }), null);
});
