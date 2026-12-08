// Fib engine tests. Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../js/fib.js");
const E = require("../js/engine.js");

const W = 7 * 864e5;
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

test("outer: on every confirmed swing the fib is the Blueprint's", () => {
  for (const seed of [1, 7, 42, 99]) {
    const bars = walk(400, seed),
      e = E.run(bars),
      f = F.run(bars);
    let n = 0;
    e.forEach((x, i) => {
      if (!x.swing) return;
      n++;
      for (const k of ["dir", "ext", "base", "baseT", "baseBos", "boc", "bocT", "lvl"]) assert.equal(f[i][k], x[k], `seed ${seed} bar ${i} ${k}`);
    });
    assert.ok(n > 10);
  }
});

test("outer: provisional legs match the Blueprint's", () => {
  const bars = walk(400, 3),
    e = E.run(bars),
    f = F.run(bars);
  e.forEach((x, i) => assert.equal(f[i].prov, x.prov, `bar ${i}`));
});

test("outer: touched follows the Blueprint's phase 2", () => {
  // the FC lines: Blueprint shows them from phase 2 / 3 until the BOC changes; Fib from the 61.8 touch until the fib moves
  const bars = walk(400, 5),
    e = E.run(bars),
    f = F.run(bars);
  let agree = 0;
  e.forEach((x, i) => (x.phase === 2 && f[i].touched ? agree++ : 0));
  assert.ok(agree > 0);
  e.forEach((x, i) => x.phase === 2 && !x.prov && f[i].ext === x.ext && assert.ok(f[i].touched, `bar ${i}`));
});

test("inner: last leg between two turns of the close line", () => {
  const c = [1, 2, 3, 2, 1.5, 2.5];
  const bars = c.map((v, i) => ({ t: i * W, o: v, h: v + 0.1, l: v - 0.1, c: v }));
  const f = F.run(bars, { inner: true });
  assert.ok(Number.isNaN(f[3].lvl)); // first turn (3): no leg yet
  // turn at 1.5 (bar 4), seen on bar 5: leg 3 -> 1.5, bearish
  assert.equal(f[5].dir, -1);
  assert.equal(f[5].ext, 1.5);
  assert.equal(f[5].base, 3);
  assert.ok(Math.abs(f[5].lvl - (1.5 + 0.618 * 1.5)) < 1e-9);
  assert.equal(f[5].touched, true); // close 2.5 is past the 61.8 (2.427)
});

test("inner: a wick touches the 61.8, no close needed", () => {
  // same leg 3 -> 1.5 (bearish, 61.8 = 2.427); bar 5 closes at 2.3 under it, its wick reaches 2.45
  const c = [1, 2, 3, 2, 1.5, 2.3];
  const bars = c.map((v, i) => ({ t: i * W, o: v, h: v + (i === 5 ? 0.15 : 0.05), l: v - 0.05, c: v }));
  const f = F.run(bars, { inner: true });
  assert.ok(f[5].lvl > 2.3 && f[5].lvl < 2.45);
  assert.equal(f[5].touched, true);
  const g = F.run(bars.map(b => ({ ...b, h: b.c + 0.05 })), { inner: true }); // no wick up to it: not touched
  assert.equal(g[5].touched, false);
});

test("open bar does not change the state", () => {
  const bars = walk(120, 11),
    e = F.create();
  bars.slice(0, -1).forEach(b => e.step(b));
  const a = e.step(bars.at(-1), false),
    b = e.step(bars.at(-1), false);
  assert.deepEqual(a, b);
});
