// Strategy runner tests. Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../js/backtest.js");
const H = 36e5;

// seeded random walk of H1 candles, Sunday 22:00 UTC (winter) onwards, weekends skipped like forex
function h1walk(weeks, seed, start = Date.UTC(2023, 0, 1, 22)) {
  let x = seed >>> 0 || 1,
    p = 1.1;
  const r = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const out = [];
  for (let w = 0; w < weeks; w++)
    for (let k = 0; k < 120; k++) {
      const t = start + w * 7 * 24 * H + k * H,
        o = p,
        c = o + (r() - 0.5) * 0.004,
        hi = Math.max(o, c) + r() * 0.0015,
        lo = Math.min(o, c) - r() * 0.0015;
      out.push([t, o, hi, lo, c]);
      p = c;
    }
  return out;
}

test("New York boundaries: winter and summer weeks start Sunday 17:00 NY", () => {
  assert.equal(B.nyOffset(Date.UTC(2025, 0, 15)), -5 * H);
  assert.equal(B.nyOffset(Date.UTC(2025, 6, 15)), -4 * H);
  // Sunday 22:00 UTC (winter) and Sunday 21:00 UTC (summer) open a new week, the hour before does not
  for (const t of [Date.UTC(2025, 0, 12, 22), Date.UTC(2025, 6, 13, 21)]) {
    assert.notEqual(B.KEY.W1(t), B.KEY.W1(t - H));
    assert.equal(B.KEY.W1(t), B.KEY.W1(t + 4 * 24 * H));
  }
  // a day runs 17:00 to 17:00 NY: 6 H4 bars
  const t0 = Date.UTC(2025, 0, 13, 22);
  assert.equal(new Set([...Array(24)].map((_, k) => B.KEY.H4(t0 + k * H))).size, 6);
  assert.equal(new Set([...Array(24)].map((_, k) => B.KEY.D1(t0 + k * H))).size, 1);
});

test("resample builds OHLC per bucket", () => {
  const h1 = h1walk(3, 4);
  const { bars, bucket } = B.resample(h1, "W1");
  assert.equal(bars.length, 3);
  const w0 = h1.filter((_, i) => bucket[i] === 0);
  assert.equal(w0.length, 120);
  assert.equal(bars[0].o, w0[0][1]);
  assert.equal(bars[0].c, w0[119][4]);
  assert.equal(bars[0].h, Math.max(...w0.map(r => r[2])));
  assert.equal(bars[0].l, Math.min(...w0.map(r => r[3])));
  assert.equal(B.resample(h1, "D1").bars.length, 15);
  assert.equal(B.resample(h1, "H4").bars.length, 90);
});

test("simulate: target, stop, break-even, ambiguity, open", () => {
  const row = (k, h, l, c = (h + l) / 2) => [k * H, c, h, l, c];
  // long, entry 1.0, stop 0.99, target 1.02, BE at +1R (1.01)
  assert.deepEqual(B.simulate([row(0, 1.005, 0.995), row(1, 1.021, 1.0)], 0, 1, 1, 0.99, 1.02, null).how, "tp");
  assert.equal(B.simulate([row(0, 1.005, 0.989)], 0, 1, 1, 0.99, 1.02, null).r, -1);
  const be = B.simulate([row(0, 1.011, 1.0), row(1, 1.009, 0.999)], 0, 1, 1, 0.99, 1.02, 1.01); // break-even price (1R)
  assert.equal(be.how, "be");
  assert.equal(be.r, 0);
  const amb = B.simulate([row(0, 1.03, 0.98)], 0, 1, 1, 0.99, 1.02, null);
  assert.equal(amb.how, "sl");
  assert.equal(amb.amb, true);
  const sh = B.simulate([row(0, 1.0, 0.979)], 0, -1, 1, 1.01, 0.98, null);
  assert.equal(sh.how, "tp");
  assert.ok(Math.abs(sh.r - 2) < 1e-9);
  assert.equal(B.simulate([row(0, 1.005, 0.995)], 0, 1, 1, 0.99, 1.02, null).how, "open");
});

const CARD = {
  side: "phase",
  steps: [{ tf: "W1", phase: [1, 2, 3, 4], structure: "any", trend: "any" }],
  entry: { tf: "H4", trigger: "swing" },
  stop: { kind: "structure", buffer: 2 },
  exit: { r: 2, be: 1 },
};

test("runner makes trades with consistent R", () => {
  const h1 = h1walk(80, 11);
  const { trades } = B.run(CARD, { h1 });
  assert.ok(trades.length > 5, "some trades on 80 weeks of random data");
  for (const t of trades) {
    assert.ok(t.dir * (t.entry - t.stop) > 0, "stop on the losing side");
    assert.ok(Math.abs(Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop) - 2) < 1e-9);
    if (t.how === "tp") assert.ok(Math.abs(t.r - 2) < 1e-9);
    if (t.how === "sl") assert.equal(t.r, -1);
    if (t.how === "be") assert.equal(t.r, 0);
  }
  for (let k = 1; k < trades.length; k++) assert.ok(trades[k].t > trades[k - 1].exitT, "one position at a time");
  const s = B.summary(trades);
  assert.equal(s.wins + s.losses + s.be, s.n);
});

test("runner: no look-ahead (closed trades unchanged when later data is cut off)", () => {
  const h1 = h1walk(80, 12),
    full = B.run(CARD, { h1 }).trades;
  for (const cut of [3000, 6000, 8000]) {
    const T = h1[cut][0],
      part = B.run(CARD, { h1: h1.slice(0, cut) }).trades;
    const a = full.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H);
    assert.deepEqual(part.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H), a);
  }
});

test("runner: side filter", () => {
  const h1 = h1walk(80, 13);
  const longs = B.run({ ...CARD, side: "long" }, { h1 }).trades;
  assert.ok(longs.every(t => t.dir === 1));
  const both = B.run({ ...CARD, side: "both", steps: [] }, { h1 }).trades;
  assert.ok(both.some(t => t.dir === 1) && both.some(t => t.dir === -1));
});

test("fib model: one trade per fib, entry at 61.8 or 100, target on the FC at exactly the chosen R", () => {
  const h1 = h1walk(260, 7);
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } };
  const { trades } = B.run(card, { h1 });
  assert.ok(trades.length > 0, "some trades");
  for (const t of trades) {
    assert.ok(Math.abs(Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop) - 3) < 1e-9);
    assert.ok(t.dir * (t.target - t.entry) > 0 && t.dir * (t.entry - t.stop) > 0);
    if (t.how === "tp") assert.ok(Math.abs(t.r - 3) < 1e-9);
  }
  // same input, same trades
  assert.deepEqual(B.run(card, { h1 }).trades, trades);
  // shorts trade too (a sign slip once skipped every short as "stop on the wrong side")
  const all = [7, 11, 13, 21, 33].flatMap(s => B.run(card, { h1: h1walk(260, s) }).trades);
  assert.ok(all.some(t => t.dir === -1) && all.some(t => t.dir === 1), "longs and shorts");
});

test("phase lookback: no look-ahead, and a lookback longer than the history equals no lookback", () => {
  const h1 = h1walk(200, 11);
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } };
  const all = B.run(card, { h1 }).trades;
  assert.deepEqual(B.run({ ...card, lookback: 10000 }, { h1 }).trades, all);
  const lb = { ...card, lookback: 30 };
  const full = B.run(lb, { h1 }).trades,
    cut = B.run(lb, { h1: h1.slice(0, 120 * 150) }).trades;
  // trades closed before the cut are the same with or without the later candles
  const end = h1[120 * 150 - 1][0];
  const done = ts => ts.filter(t => t.exitT && t.exitT < end - 7 * 24 * H);
  assert.deepEqual(done(cut), done(full).filter(t => done(cut).length && t.t <= done(cut).at(-1).t));
});

test("fib model levels: stop beyond the 100, target on a level or in R, break-even at a level, phase filter", () => {
  const h1 = h1walk(260, 7);
  const base = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8] }, ind: { fcA: 27, fcB: 68 } };
  const lv = B.run({ ...base, stop: { kind: "level", level: "100", buffer: 0 }, exit: { target: "fc2", beMode: "level", beLevel: "ext" } }, { h1 }).trades;
  assert.ok(lv.length > 0);
  for (const t of lv) {
    assert.ok(Math.abs(t.stop - t.l100) < 1e-12 && Math.abs(t.target - t.fc2) < 1e-12);
    if (t.beLvl != null) assert.ok(Math.abs(t.beLvl - t.ext) < 1e-12);
  }
  const rr = B.run({ ...base, stop: { kind: "pips", pips: 20 }, exit: { target: "r", r: 2 } }, { h1 }).trades;
  for (const t of rr) assert.ok(Math.abs(Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop) - 2) < 1e-9);
  const p1 = B.run({ ...base, steps: [{ tf: "W1", phase: [1] }], stop: { kind: "rr" }, exit: { target: "fc1", rr: 3 } }, { h1 }).trades;
  assert.ok(p1.every(t => t.ctx[0].phase === 1));
});

test("fib model: no 100 level (entry or stop) while the base comes from a BOS", () => {
  for (const seed of [3, 7, 11, 19, 23]) {
    const h1 = h1walk(260, seed);
    const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, stop: { kind: "level", level: "100", buffer: 2 }, exit: { target: "fc1" }, ind: { fcA: 27, fcB: 68 } };
    const { trades, skipped } = B.run(card, { h1 });
    for (const t of trades) {
      assert.ok(Number.isFinite(t.l100), "a stop beyond the 100 needs a 100 level");
      assert.ok(Math.abs(t.stop - (t.l100 - t.dir * 2 * 0.0001)) < 1e-12);
      if (t.level === 100) assert.ok(Math.abs(t.entry - t.l100) < 1e-12 || t.dir * (t.l100 - t.entry) > 0);
    }
    assert.ok(skipped.noStop >= 0);
  }
});
