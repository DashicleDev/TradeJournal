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

// a limit at the FS of every 4H BM / BW, 30 pips stop, 2R, break-even at 1R
const CARD = {
  crit: [{ type: "patterns", on: false, tf: "H4", when: {} }],
  entry: { trigger: "level", levels: ["patterns:fs"] },
  stop: { kind: "pips", pips: 30 },
  exit: { target: "r", r: 2, beMode: "r", be: 1 },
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

test("BM / BW: appears on leg 3's close beyond H1 (before H2 confirms), FS = H1 body top, 100 = L1 body low; gone on a close below L1", () => {
  const PE = require("../js/engine.js");
  // up to H1 (1.14), down to L1 (1.08), up past H1 to H2 (1.18), down, then a close below L1's wick
  const cl = [1.0, 1.02, 1.04, 1.06, 1.08, 1.1, 1.09, 1.08, 1.07, 1.06, 1.08, 1.1, 1.12, 1.14, 1.12, 1.1, 1.08, 1.1, 1.13, 1.16, 1.18, 1.16, 1.14, 1.12, 1.07];
  let prev = 0.99;
  const bars = cl.map((c, i) => {
      const o = prev;
      prev = c;
      return { t: i * 7 * 24 * H, o, h: Math.max(o, c) + 0.005, l: Math.min(o, c) - 0.005, c };
    }),
    e = PE.create({}),
    seen = [],
    m = { pat: null },
    pats = bars.map(b => (seen.push(b), B.bmStep(m, seen, e.step(b)), m.pat));
  assert.ok(pats.slice(0, 19).every(p => !p), "no BM before leg 3 closes above H1 (the first HH has no HL before it)");
  assert.equal(pats[19].dir, 1, "the close above H1's wick (1.145) is enough");
  assert.equal(pats[19].fs, 1.14);
  assert.equal(pats[19][100], 1.08);
  assert.equal(pats[21], pats[19], "H2 confirming keeps the same pattern");
  assert.ok(pats[21].top > 1.18 && !pats[21].live);
  assert.equal(pats[23], pats[19], "still there during leg 4");
  assert.equal(pats[24], null, "a close below L1's wick is a BOS");
});

test("criteria: Patterns (BM / BW) on a timeframe; off = no filter; on = only with a pattern there; facts recorded; no look-ahead", () => {
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    seeds = [7, 11, 13, 21, 33],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades),
    base = runAll(card);
  assert.deepEqual(runAll({ ...card, crit: [{ type: "patterns", on: false, tf: "D1", when: { pat: ["BM"] } }] }), base);
  const any = runAll({ ...card, crit: [{ type: "patterns", on: true, tf: "D1", when: {} }] });
  assert.ok(any.length > 0 && any.length < base.length, `some trades without a pattern dropped (${any.length} of ${base.length})`);
  assert.ok(any.every(t => t.ctx[0].patterns && t.ctx[0].patterns.D1.pat), "facts recorded, a pattern there");
  for (const when of [{ pat: ["BM"] }, { fs: "active" }, { 100: "inactive", pat: ["BW"] }]) {
    const got = runAll({ ...card, crit: [{ type: "patterns", on: true, tf: "D1", when }] });
    assert.ok(got.every(t => B.meets("patterns", when, t.ctx[0].patterns.D1)), JSON.stringify(when));
    assert.ok(got.length <= any.length);
  }
  const c2 = { ...card, crit: [{ type: "patterns", on: true, tf: "H4", when: { fs: "active" } }] },
    h1 = h1walk(260, 11),
    full = B.run(c2, { h1 }).trades,
    T = h1[15000][0],
    part = B.run(c2, { h1: h1.slice(0, 15000) }).trades;
  const before = L => L.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H);
  assert.deepEqual(before(part), before(full));
});

test("criteria: Patterns rows per timeframe; one row = the older single timeframe; every row must hold", () => {
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    seeds = [7, 11, 13],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades),
    one = { type: "patterns", on: true, tf: "D1", when: { pat: ["BM"] } };
  assert.deepEqual(runAll({ ...card, crit: [{ type: "patterns", on: true, rows: [{ tf: "D1", when: { pat: ["BM"] } }] }] }), runAll({ ...card, crit: [one] }));
  const two = runAll({ ...card, crit: [{ type: "patterns", on: true, rows: [{ tf: "D1", when: { pat: ["BM"] } }, { tf: "H4", when: {} }] }] });
  assert.ok(two.every(t => t.ctx[0].patterns.D1.pat === "BM" && t.ctx[0].patterns.H4.pat), "both timeframes hold");
  assert.ok(two.length <= runAll({ ...card, crit: [one] }).length);
  assert.deepEqual(runAll({ ...card, crit: [{ type: "patterns", on: false, rows: [{ tf: "D1", when: { pat: ["BM"] } }, { tf: "H4", when: {} }] }] }), runAll(card), "off = no filter");
  assert.deepEqual(runAll({ ...card, crit: [{ type: "patterns", on: true, rows: [] }] }), runAll(card), "no timeframe = no filter");
});

test("criteria: Market Structure per timeframe with / against the trade; off or no condition = no filter; no look-ahead", () => {
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    seeds = [7, 11, 13, 21, 33],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades),
    ms = (when, on = true) => ({ ...card, crit: [{ type: "structure", on, when }] }),
    base = runAll(card);
  assert.deepEqual(runAll(ms({ "s:D1": ["With"] }, false)), base, "off = no filter");
  assert.deepEqual(runAll(ms({})), base, "no condition = no filter");
  const w = runAll(ms({ "s:D1": ["With"] })),
    a = runAll(ms({ "s:D1": ["Against"] }));
  assert.ok(w.length > 0 && a.length > 0 && w.length + a.length <= base.length, `${w.length} with, ${a.length} against, of ${base.length}`);
  assert.ok(w.every(t => t.ctx[0].ms["s:D1"] === "With") && a.every(t => t.ctx[0].ms["s:D1"] === "Against"), "facts recorded");
  const both = { "s:W1": ["With"], "s:D1": ["With"], "t:H4": ["With", "Neutral"] },
    got = runAll(ms(both));
  assert.ok(got.length <= w.length && got.every(t => B.meets("structure", both, t.ctx[0].ms)), "several timeframes, all must hold");
  const c2 = ms({ "s:H4": ["With"], "t:D1": ["With"] }),
    h1 = h1walk(260, 11),
    full = B.run(c2, { h1 }).trades,
    T = h1[15000][0],
    part = B.run(c2, { h1: h1.slice(0, 15000) }).trades;
  const before = L => L.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H);
  assert.deepEqual(before(part), before(full));
});

test("Patterns on the line chart: swings from closes only; BM on a close above H1's close with a higher L1; gone below L1", () => {
  // closes: L0 1.00, H1 1.05, L1 1.02 (higher low), close above 1.05 -> BM; H2 at 1.08, then a close below 1.02
  const cl = [1.03, 1.0, 1.02, 1.05, 1.04, 1.02, 1.04, 1.06, 1.08, 1.07, 1.05, 1.01];
  const bars = cl.map((c, i) => ({ t: i, o: c, h: c + 0.01, l: c - 0.01, c })),
    seen = [],
    m = { pat: null },
    pats = bars.map(b => (seen.push(b), B.lineStep(m, seen), m.pat && { ...m.pat }));
  assert.ok(pats.slice(0, 7).every(p => !p), "no BM before a close above H1");
  assert.equal(pats[7].dir, 1);
  assert.equal(pats[7].fs, 1.05);
  assert.equal(pats[7][100], 1.02);
  assert.ok(pats[7].live);
  assert.equal(pats[9].top, 1.08, "H2 = the close where the line turns");
  assert.ok(!pats[9].live);
  assert.ok(pats[10], "a pullback above L1 keeps it");
  assert.equal(pats[11], null, "a close below L1's close ends it");
  // a lower L1 is no BM
  const c2 = [1.03, 1.0, 1.05, 0.99, 1.06],
    s2 = [],
    m2 = { pat: null };
  c2.forEach(c => (s2.push({ t: 0, o: c, h: c, l: c, c }), B.lineStep(m2, s2)));
  assert.equal(m2.pat, null);
});

test("criteria: Patterns on the line chart filter trades; no look-ahead", () => {
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    seeds = [7, 11, 13],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades),
    base = runAll(card),
    any = runAll({ ...card, crit: [{ type: "patterns", on: true, tf: "H4", src: "line", when: {} }] });
  assert.ok(any.length > 0 && any.length < base.length);
  assert.ok(any.every(t => t.ctx[0].patterns.H4.pat));
  const c2 = { ...card, crit: [{ type: "patterns", on: true, tf: "H4", src: "line", when: { fs: "active" } }] },
    h1 = h1walk(260, 11),
    full = B.run(c2, { h1 }).trades,
    T = h1[15000][0],
    part = B.run(c2, { h1: h1.slice(0, 15000) }).trades;
  const before = L => L.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H);
  assert.deepEqual(before(part), before(full));
});

test("Patterns outer lookback: a lookback longer than the history equals none; no look-ahead; inner ignores it", () => {
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    h1 = h1walk(160, 11),
    run = crit => B.run({ ...card, crit: [crit] }, { h1 }).trades,
    base = { type: "patterns", on: true, tf: "D1", when: {} };
  assert.deepEqual(run({ ...base, look: 5000 }), run(base), "longer than the history = all history");
  assert.deepEqual(run({ ...base, src: "line", look: 30 }), run({ ...base, src: "line" }), "inner has no lookback");
  const c = { ...base, look: 30, when: { fs: "active" } },
    full = run(c),
    T = h1[9000][0],
    part = B.run({ ...card, crit: [c] }, { h1: h1.slice(0, 9000) }).trades;
  const before = L => L.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H);
  assert.deepEqual(before(part), before(full));
});

test("Patterns inner: a small BM inside leg 2 does not hide the bigger BW; the biggest pattern wins", () => {
  // H0 1.10, L1 1.02, leg 2 up with a wiggle (1.05, 1.04: a small BM on 1.07), then a close below L1 -> the BW
  const cl = [1.0, 1.1, 1.02, 1.05, 1.04, 1.07, 1.01];
  const bars = cl.map((c, i) => ({ t: i, o: c, h: c, l: c, c })),
    seen = [],
    m = { pat: null },
    pats = bars.map(b => (seen.push(b), B.lineStep(m, seen), m.pat && { ...m.pat }));
  assert.equal(pats[5].dir, 1, "the small BM inside leg 2");
  assert.equal(pats[5].fs, 1.05);
  assert.equal(pats[6].dir, -1, "the BW: H0 1.10, L1 1.02, LH 1.07 below H0");
  assert.equal(pats[6].fs, 1.02);
  assert.equal(pats[6][100], 1.07);
});

test("Patterns model: a limit at the FS of a BM / BW, with the pattern, stop beyond its 100; one trade per pattern; no look-ahead", () => {
  const seeds = [7, 11, 13, 21, 33];
  for (const src of ["ms", "line"]) {
    const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], crit: [{ type: "patterns", on: false, tf: "H4", src, when: {} }], entry: { tf: "W1", trigger: "pattern", type: "level", side: "with", levels: ["fs"] }, stop: { kind: "level", level: "100", buffer: 2 }, exit: { target: "r", r: 2, beMode: "off" } },
      all = seeds.flatMap(s => B.run(card, { h1: h1walk(120, s) }).trades);
    assert.ok(all.length > 0, `${src}: some trades`);
    assert.ok(all.some(t => t.dir > 0) && all.some(t => t.dir < 0), `${src}: longs and shorts`);
    for (const t of all) {
      assert.equal(t.level, "fs");
      assert.equal(t.dir, t.ctx[0].patterns.H4.pat === "BM" ? 1 : -1, "with the pattern (switched off still trades it)");
      assert.ok(t.dir * (t.entry - t.fs) <= 1e-12, "filled at the FS or better (gap)");
      assert.ok(Math.abs(t.stop - (t.p100 - t.dir * 2 * 0.0001)) < 1e-9, "stop 2 pips beyond the 100");
      assert.ok(Math.abs(Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop) - 2) < 1e-9, "2R");
    }
    // take profit on the leg 3 extreme: towards it
    const top = seeds.flatMap(s => B.run({ ...card, exit: { target: "top", beMode: "off" } }, { h1: h1walk(120, s) }).trades);
    assert.ok(top.length > 0 && top.every(t => t.target === t.top && t.dir * (t.top - t.entry) > 0), `${src}: target on top`);
    // no look-ahead
    const h1 = h1walk(120, 11),
      full = B.run(card, { h1 }).trades,
      T = h1[9000][0],
      part = B.run(card, { h1: h1.slice(0, 9000) }).trades,
      before = L => L.filter(t => t.exitT != null && t.exitT < T - 7 * 24 * H);
    assert.deepEqual(before(part), before(full));
  }
});

test("positions: one at a time skips entries while a trade is open; several at once keeps them", () => {
  const h1 = h1walk(260, 7);
  for (const entry of [CARD.entry, { tf: "W1", trigger: "fib", type: "market", levels: [61.8, 100] }]) {
    const card = { ...CARD, steps: [{ tf: "W1", phase: [] }], entry, exit: { target: "r", r: 2, beMode: "off" } },
      one = B.run(card, { h1 }),
      many = B.run({ ...card, entry: { ...entry, overlap: true } }, { h1 });
    const overlaps = L => L.some((t, k) => k && t.t < (L[k - 1].exitT ?? Infinity));
    assert.ok(!overlaps(one.trades), `${entry.trigger}: one at a time`);
    assert.equal(many.skipped.open, 0);
    if (one.skipped.open) assert.ok(many.trades.length > one.trades.length && overlaps(many.trades), `${entry.trigger}: several at once`);
  }
});

test("levels from several indicators: entry on a pattern's FS, stop beyond its 100, take profit on the Blueprint's −27 FC", () => {
  const seeds = [7, 11, 13, 21, 33],
    base = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], ind: { fcA: 27, fcB: 68 }, crit: [{ type: "blueprint", on: false, when: {} }, { type: "patterns", on: false, tf: "H4", when: {} }] },
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(120, s) }).trades);
  const mix = runAll({ ...base, entry: { trigger: "level", levels: ["patterns:fs"] }, stop: { kind: "level", level: "patterns:100", buffer: 0 }, exit: { target: "blueprint:fc1", beMode: "off" } });
  assert.ok(mix.length > 0, "some trades");
  for (const t of mix) {
    assert.equal(t.src, "patterns@H4", "an older \"patterns:\" level = the first Patterns timeframe");
    assert.ok(Math.abs(t.target - t.fc1) < 1e-12 && Math.abs(t.stop - t.p100) < 1e-12);
    assert.ok(t.dir * (t.fc1 - t.entry) > 0, "towards the take profit");
  }
  // limits on both indicators: each fills on its own setups; several at once keeps both kinds
  const both = runAll({ ...base, entry: { trigger: "level", levels: ["blueprint:61.8", "patterns:fs"], overlap: true }, stop: { kind: "pips", pips: 30 }, exit: { target: "r", r: 2, beMode: "off" } });
  assert.ok(both.some(t => t.src === "blueprint") && both.some(t => t.src === "patterns@H4"), "both indicators trade");
  // bare keys of an older Patterns-model card mean the same levels
  const old = runAll({ ...base, entry: { trigger: "pattern", levels: ["fs"] }, stop: { kind: "level", level: "100", buffer: 0 }, exit: { target: "top", beMode: "off" } }),
    now = runAll({ ...base, entry: { trigger: "level", levels: ["patterns:fs"] }, stop: { kind: "level", level: "patterns:100", buffer: 0 }, exit: { target: "patterns:top", beMode: "off" } });
  assert.deepEqual(old, now);
});

test("key levels: all must match, or with lvMode any at least one", () => {
  const f = { phase: 2, 61.8: "active", 100: "waiting", boc: "none" };
  assert.equal(B.meets("blueprint", { 61.8: "active", 100: "active" }, f), false);
  assert.equal(B.meets("blueprint", { 61.8: "active", 100: "active", lvMode: "any" }, f), true);
  assert.equal(B.meets("blueprint", { 61.8: "inactive", 100: "active", lvMode: "any" }, f), false);
  assert.equal(B.meets("blueprint", { lvMode: "any" }, f), true, "nothing ticked = any");
  assert.equal(B.meets("blueprint", { phase: [3], 61.8: "active", lvMode: "any" }, f), false, "filters stay AND");
});

test("Patterns levels per timeframe: entry on one timeframe's FS, take profit on another's; plain patterns = the first", () => {
  const seeds = [7, 11, 13, 21, 33],
    base = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], ind: { fcA: 27, fcB: 68 }, crit: [{ type: "blueprint", on: false, when: {} }, { type: "patterns", on: false, rows: [{ tf: "D1", when: {} }, { tf: "H4", when: {} }] }] },
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(160, s) }).trades);
  const d1 = runAll({ ...base, entry: { trigger: "level", levels: ["patterns@D1:fs"] }, stop: { kind: "pips", pips: 30 }, exit: { target: "r", r: 2, beMode: "off" } });
  assert.ok(d1.length > 0 && d1.every(t => t.src === "patterns@D1" && t.psrc === "patterns@D1"));
  assert.deepEqual(runAll({ ...base, entry: { trigger: "level", levels: ["patterns:fs"] }, stop: { kind: "pips", pips: 30 }, exit: { target: "r", r: 2, beMode: "off" } }), d1, "plain patterns = the first timeframe");
  const mix = runAll({ ...base, entry: { trigger: "level", levels: ["patterns@D1:fs"] }, stop: { kind: "rr" }, exit: { target: "patterns@H4:top", rr: 2, beMode: "off" } });
  assert.ok(mix.every(t => t.src === "patterns@D1"), "entry from D1");
  assert.notDeepEqual(mix.map(t => t.target), d1.slice(0, mix.length).map(t => t.target), "take profit from H4, not from D1's R");
});

test("criteria: Patterns trade direction With = BM long / BW short; Against the mirror", () => {
  const card = { pairs: ["X"], from: "", to: "", side: "phase", steps: [{ tf: "W1", phase: [] }], entry: { tf: "W1", trigger: "fib", levels: [61.8, 100] }, exit: { fc: 27, rr: 3, be: null } },
    seeds = [7, 11, 13, 21, 33],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades),
    pc = side => ({ ...card, crit: [{ type: "patterns", on: true, rows: [{ tf: "D1", when: side ? { side: [side] } : {} }] }] }),
    any = runAll(pc()),
    w = runAll(pc("With")),
    a = runAll(pc("Against"));
  assert.ok(w.length > 0 && a.length > 0 && w.length + a.length === any.length, `${w.length} + ${a.length} = ${any.length}`);
  assert.ok(w.every(t => (t.ctx[0].patterns.D1.pat === "BM" ? 1 : -1) === t.dir), "with: BM long, BW short");
  assert.ok(a.every(t => (t.ctx[0].patterns.D1.pat === "BM" ? 1 : -1) === -t.dir), "against: the mirror");
});

test("setup runner: weekly MS sets the direction; a trade per level; weekly FS only within the 61.8", () => {
  const seeds = [7, 11, 13, 21, 33],
    runAll = c => seeds.flatMap(s => B.run(c, { h1: h1walk(260, s) }).trades),
    base = { pairs: ["X"], from: "", to: "", steps: [{ tf: "W1", phase: [] }], ind: { fcA: 27, fcB: 68 }, crit: [{ type: "patterns", on: false, rows: [{ tf: "W1", when: {} }, { tf: "D1", when: {} }] }], stop: { kind: "pips", pips: 30 }, exit: { target: "r", r: 2, beMode: "off" } },
    lv = ["blueprint:61.8", "blueprint:100"];
  const ms = runAll({ ...base, dirFrom: "ms", entry: { type: "level", levels: lv, overlap: true } });
  assert.ok(ms.length > 0 && ms.every(t => t.dir === t.ctx[0].structure), "with the weekly MS");
  const one = runAll({ ...base, dirFrom: "ms", entry: { type: "level", levels: lv, overlap: true } }),
    per = runAll({ ...base, dirFrom: "ms", entry: { type: "level", levels: lv, overlap: true, perLevel: true } });
  assert.ok(per.length > one.length, `per level: ${per.length} > ${one.length}`);
  const keys = per.map(t => `${t.pair}|${t.ext}|${t.l100}|${t.level}`);
  assert.ok(per.every(t => ["61.8", "100"].includes(t.level)));
  const d1 = runAll({ ...base, dirFrom: "ms", entry: { type: "level", levels: ["patterns@D1:fs", "patterns@D1:100"], overlap: true, perLevel: true } });
  assert.ok(d1.length > 0 && d1.every(t => t.dir === t.ctx[0].structure && (t.ctx[0].patterns.D1.pat === "BM" ? 1 : -1) === t.dir), "daily pattern with the weekly MS");
  const wf = { ...base, dirFrom: "ms", entry: { type: "level", levels: ["patterns@W1:fs", "blueprint:61.8"], overlap: true, perLevel: true } },
    all = runAll(wf).filter(t => t.level === "fs"),
    inz = runAll({ ...wf, entry: { ...wf.entry, in618: true } }).filter(t => t.level === "fs");
  assert.ok(inz.length > 0 && inz.length < all.length, `${inz.length} of ${all.length}`);
  assert.ok(inz.every(t => Math.min(t.l618, t.lbase) <= t.fs && t.fs <= Math.max(t.l618, t.lbase)), "FS within the 61.8 zone");
  assert.equal(new Set(keys).size, keys.length, "one trade per level of a fib");
});

test("Fib per timeframe: levels of the Fib indicator on that timeframe; inner differs from outer; no look-ahead", () => {
  const h1 = h1walk(60, 21),
    card = src => ({
      crit: [{ type: "fib", on: false, rows: [{ tf: "D1", src }] }],
      entry: { tf: "D1", trigger: "level", type: "level", levels: ["fib@D1:61.8"] },
      stop: { kind: "level", level: "fib@D1:100", buffer: 0 },
      exit: { target: "fib@D1:fc1" },
    }),
    outer = B.run(card("ms"), { h1 }).trades,
    inner = B.run(card("line"), { h1 }).trades;
  assert.ok(outer.length > 0 && inner.length > 0);
  assert.notDeepEqual(outer.map(t => t.entry), inner.map(t => t.entry));
  for (const t of outer) assert.ok(t.dir * (t.target - t.entry) > 0 && t.dir * (t.entry - t.stop) > 0);
  // cut the data: trades closed before the cut are the same
  const cut = h1.slice(0, Math.floor(h1.length * 0.6)),
    early = B.run(card("ms"), { h1: cut }).trades.filter(t => t.how !== "open"),
    same = outer.filter(t => early.some(e => e.t === t.t));
  assert.deepEqual(early.map(t => [t.t, t.entry, t.exit]), same.slice(0, early.length).map(t => [t.t, t.entry, t.exit]));
});
