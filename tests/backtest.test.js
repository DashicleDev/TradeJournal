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

test("period: only entries in the ticked years and part of the year; the rest unchanged", () => {
  const h1 = h1walk(260, 7, Date.UTC(2021, 0, 3, 22)),
    card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    all = [7, 11, 13].flatMap(s => B.run(card, { h1: h1walk(260, s, Date.UTC(2021, 0, 3, 22)) }).trades);
  assert.ok(all.length > 0);
  for (const [years, sub] of [[[2021, 2023], ""], [[2022, 2024], "h2"], [[2023], "q1"]]) {
    const [a, b] = B.subMonths(sub),
      keep = t => years.includes(new Date(t.t).getUTCFullYear()) && new Date(t.t).getUTCMonth() >= a && new Date(t.t).getUTCMonth() < b,
      got = [7, 11, 13].flatMap(s => B.run({ ...card, period: { years, sub } }, { h1: h1walk(260, s, Date.UTC(2021, 0, 3, 22)) }).trades);
    assert.ok(got.every(keep), "no entry outside the period");
    assert.ok(got.length > 0 || !all.some(keep), years + " " + sub);
  }
  assert.deepEqual(B.subMonths("h2"), [6, 12]);
  assert.deepEqual(B.subMonths("q3"), [6, 9]);
  assert.deepEqual(B.subMonths("10"), [10, 11]);
  assert.deepEqual(B.subMonths(""), [0, 12]);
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

test("level lifecycle: waiting, active on a touch, done on a BOC touch, active again; a new fib starts again", () => {
  const L = { boc: 1.2, 61.8: 1.1, 100: 1.05, fc1: 1.3, fc2: 1.4 },
    m = { key: null, st: {} },
    st = () => Object.fromEntries(Object.entries(m.st).map(([k, x]) => [k, x.s])),
    bar = (o, h, l, c) => [0, o, h, l, c];
  B.levelStep(m, "a", L, bar(1.16, 1.17, 1.15, 1.155), 1.16);
  assert.deepEqual(st(), { 61.8: "waiting", 100: "waiting", boc: "waiting", fc1: "waiting", fc2: "waiting" });
  B.levelStep(m, "a", L, bar(1.15, 1.15, 1.09, 1.12), 1.155);
  assert.equal(st()["61.8"], "active");
  assert.equal(st()["100"], "waiting");
  B.levelStep(m, "a", L, bar(1.12, 1.21, 1.12, 1.19), 1.12);
  assert.equal(st()["61.8"], "done", "BOC touched after the 61.8");
  assert.equal(st().boc, "active");
  B.levelStep(m, "a", L, bar(1.19, 1.19, 1.1, 1.11), 1.19);
  assert.equal(st()["61.8"], "active", "a new touch");
  // both in one bar: an up bar goes low first (61.8, then BOC = done), a down bar high first (BOC, then 61.8 = active)
  const one = b => (B.levelStep(m, "b", L, b, 1.15), m.st["61.8"].s);
  assert.equal(one(bar(1.15, 1.21, 1.09, 1.2)), "done");
  B.levelStep(m, "c", L, bar(1.15, 1.21, 1.09, 1.1), 1.15);
  assert.equal(m.st["61.8"].s, "active");
  B.levelStep(m, "d", null, bar(1.15, 1.16, 1.14, 1.15), 1.15);
  assert.equal(m.st["61.8"].s, "none", "no cycle: no levels");
  B.levelStep(m, "e", { ...L, 100: NaN }, bar(1.15, 1.16, 1.14, 1.15), 1.15);
  assert.equal(m.st["100"].s, "none");
  assert.equal(m.st["61.8"].s, "waiting", "a new fib starts as waiting");
});

test("criteria: only trades whose Blueprint facts meet the conditions; switched off = no filter; no look-ahead", () => {
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    seeds = [7, 11, 13, 21, 33],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades),
    base = runAll(card);
  assert.deepEqual(runAll({ ...card, crit: [{ type: "blueprint", on: false, when: { phase: [1] } }] }), base);
  const any = runAll({ ...card, crit: [{ type: "blueprint", on: true, when: {} }] });
  assert.equal(any.length, base.length, "no conditions = same trades");
  assert.ok(any.every(t => t.ctx[0].lv && t.ctx[0].lv["61.8"]), "level states recorded");
  for (const when of [{ phase: [3, 4] }, { 61.8: "active" }, { fc1: "inactive" }, { 61.8: "inactive", 100: "active" }]) {
    const got = runAll({ ...card, crit: [{ type: "blueprint", on: true, when }] });
    assert.ok(B.meets && got.every(t => B.meets("blueprint", when, { phase: t.ctx[0].phase, ...t.ctx[0].lv })), JSON.stringify(when));
    assert.ok(got.length <= base.length);
  }
  const c2 = { ...card, crit: [{ type: "blueprint", on: true, when: { boc: "waiting" } }] },
    h1 = h1walk(260, 11),
    full = B.run(c2, { h1 }).trades,
    T = h1[15000][0],
    part = B.run(c2, { h1: h1.slice(0, 15000) }).trades;
  const before = L => L.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H);
  assert.deepEqual(before(part), before(full));
});

test("entry against the cycle at an FC, and market entries when the criteria hold", () => {
  const base = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], stop: { kind: "pips", pips: 30 }, exit: { target: "r", r: 2, beMode: "off" }, ind: { fcA: 27, fcB: 68 } },
    seeds = [7, 11, 13, 21, 33],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades);
  // fade the −27 FC: a short in a bullish cycle, a long in a bearish one, filled at the FC (or a better open)
  const fade = runAll({ ...base, entry: { tf: "W1", trigger: "fib", type: "level", side: "against", levels: ["fc1"] } });
  assert.ok(fade.length > 0, "some FC fades");
  for (const t of fade) {
    assert.equal(t.dir, -t.ctx[0].dir);
    assert.equal(t.level, "fc1");
    assert.ok(t.dir > 0 ? t.entry <= t.fc1 + 1e-9 : t.entry >= t.fc1 - 1e-9);
  }
  // with the cycle, an FC limit only exists when price is already beyond the FC (a pullback to it)
  for (const t of runAll({ ...base, entry: { tf: "W1", trigger: "fib", side: "with", levels: ["fc1"] } })) {
    assert.equal(t.dir, t.ctx[0].dir);
    assert.ok(t.dir > 0 ? t.entry <= t.fc1 + 1e-9 : t.entry >= t.fc1 - 1e-9);
  }
  // market: entry at an H1 open, only when the criteria held at the close before, at most one per fib
  const when = { phase: [2], 61.8: "active" },
    mk = { ...base, entry: { tf: "W1", trigger: "fib", type: "market" }, crit: [{ type: "blueprint", on: true, when }] };
  for (const s of seeds) {
    const h1 = h1walk(260, s),
      ts = B.run(mk, { h1 }).trades;
    for (const t of ts) {
      assert.equal(t.level, "market");
      assert.equal(t.entry, h1.find(r => r[0] === t.t)[1], "filled at the bar's open");
      assert.ok(B.meets("blueprint", when, { phase: t.ctx[0].phase, ...t.ctx[0].lv }));
    }
    const fibs = ts.map(t => `${t.ctx[0].dir}|${t.ext}|${t.l100}`);
    assert.equal(new Set(fibs).size, fibs.length, "one trade per fib");
  }
  assert.ok(seeds.some(s => B.run(mk, { h1: h1walk(260, s) }).trades.length > 0), "some market trades");
});

test("a take profit on a level sets the direction: towards it from the entry; the direction setting only counts in R", () => {
  const base = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], stop: { kind: "rr" }, ind: { fcA: 27, fcB: 68 } },
    seeds = [7, 11, 13, 21, 33],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades);
  // fade: entry at the −27 FC, take profit at the 61.8 = against the cycle, whatever the direction setting says
  const fade = runAll({ ...base, entry: { tf: "W1", trigger: "fib", side: "with", levels: ["fc1"] }, exit: { target: 61.8, rr: 2, beMode: "off" } });
  assert.ok(fade.length > 0);
  for (const t of fade) {
    assert.equal(t.dir, -t.ctx[0].dir);
    assert.ok(t.dir * (t.target - t.entry) > 0, "take profit ahead");
  }
  // pullback to the 61.8 / 100 with take profit at the −27 FC = with the cycle; "against" is ignored
  const a = runAll({ ...base, entry: { tf: "W1", trigger: "fib", side: "with", levels: [61.8, 100] }, exit: { target: "fc1", rr: 3, beMode: "off" } }),
    b = runAll({ ...base, entry: { tf: "W1", trigger: "fib", side: "against", levels: [61.8, 100] }, exit: { target: "fc1", rr: 3, beMode: "off" } });
  assert.deepEqual(b, a);
  assert.ok(a.length > 0 && a.every(t => t.dir === t.ctx[0].dir));
  // market with a take profit on a level: towards it from the open
  const m = runAll({ ...base, entry: { tf: "W1", trigger: "fib", type: "market" }, exit: { target: "boc", rr: 2, beMode: "off" }, crit: [{ type: "blueprint", on: true, when: { 61.8: "active" } }] });
  assert.ok(m.length > 0 && m.every(t => t.dir * (t.target - t.entry) > 0));
});
