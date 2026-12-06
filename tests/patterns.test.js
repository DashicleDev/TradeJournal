// Patterns engine tests (port of patterns.pine). Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../js/patterns.js");
const B = require("../js/backtest.js");
const E = require("../js/engine.js");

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
    out.push({ t: i * 6048e5, o, h, l, c });
    p = c;
  }
  return out;
}

// the innermost live pattern is the strategy runner's pattern (bmStep / lineStep), whenever that has one; the runner
// uses the Blueprint's swings, so without the start seed. Skipped while backtest.js has no pattern runner (lineStep).
for (const inner of [false, true])
  test(`${inner ? "inner" : "outer"}: the innermost live pattern is the runner's`, { skip: !B.lineStep && "backtest.js has no pattern runner yet" }, () => {
    let n = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const bars = walk(300, seed),
        eo = E.run(bars);
      for (let k = 20; k <= 300; k += 7) {
        const sub = bars.slice(0, k),
          r = P.run(sub, { inner, seed: false }),
          m = { pat: null },
          acc = [];
        sub.forEach((b, i) => (acc.push(b), inner ? B.lineStep(m, acc) : B.bmStep(m, acc, eo[i])));
        if (!m.pat) continue;
        const q = r.live.at(-1);
        assert.ok(q, `seed ${seed} bar ${k}: no live pattern`);
        assert.deepEqual([q.dir, q.fs, q.p100], [m.pat.dir, m.pat.fs, m.pat[100]], `seed ${seed} bar ${k}`);
        n++;
      }
    }
    assert.ok(n > 50);
  });

test("nesting: a live pattern lies inside the ones before it", () => {
  for (const seed of [1, 7, 42]) {
    const { live } = P.run(walk(400, seed));
    for (let k = 1; k < live.length; k++) {
      const a = live[k - 1],
        b = live[k];
      assert.ok(a.st <= b.st && a.lo <= b.lo && b.hi <= a.hi, `seed ${seed} level ${k}`);
      assert.equal(b.lv, k);
    }
  }
});

test("Start N candles back: no outer pattern starts before the window", () => {
  const bars = walk(300, 9),
    from = 300 - 100 + 1;
  const { live, ended } = P.run(bars, { from });
  for (const p of [...live, ...ended]) assert.ok(p.st >= from - 1, `pattern from ${p.st}`);
});

test("a young chart: the low before the first HH starts leg 1, so the first pullback above it is an HL (DDOG 6M)", () => {
  // closed 6M candles from the 2019 IPO to 2026 H1: 27.55 low, 199.68 HH (2021 H2), 61.34 pullback (2023 H1), 278.71 (2026 H1)
  const ohlc = [[40.35, 44.09, 27.55, 37.78], [38.22, 93, 28.88, 86.95], [87.19, 118.13, 72.6, 98.44], [98.69, 119.433, 69.73, 104.08], [103.51, 199.675, 101.38, 178.11], [178.75, 184.7, 81.12, 95.24], [95.25, 120.75, 66.447, 73.5], [75.195, 103.8, 61.34, 98.38], [98.1, 124.69, 77.81, 121.38], [119.225, 138.61, 107.3, 129.69], [129.04, 170.08, 98.8, 142.89], [145, 153.42, 81.63, 134.33], [133.66, 201.69, 123.42, 135.99], [137.25, 278.705, 98.01, 260.36]];
  const bars = ohlc.map(([o, h, l, c], i) => ({ t: i * 182 * 864e5, o, h, l, c })),
    { live, ended } = P.run(bars),
    bm = [...live, ...ended].find(p => p.dir === 1);
  assert.ok(bm, "a BM");
  assert.deepEqual([bm.st, bm.sw, bm.h1, bm.h1w, bm.l1], [0, 27.55, 4, 199.675, 7]);
});

// reversals: a line-chart BM (H1 12, L1 11, H2 14) that closes at its 100 becomes an HS
// flat bodies (open = close), so no candle is an IC
const lineBars = cs => cs.map((c, i) => ({ t: i * 6048e5, o: c, h: c + 0.2, l: c - 0.2, c }));
const hsOf = r => [...r.revs, ...r.revDone].filter(x => x.k === 1);

test("HS: a close at the BM's 100 starts it, the shoulder touches S1, a close below the low completes it", () => {
  const r = P.run(lineBars([11, 10, 12, 11, 13, 14, 12.5, 10.9, 10.5, 11.9, 11, 10.4]), { inner: true });
  const [h] = hsOf(r);
  assert.ok(h, "no HS");
  assert.deepEqual([h.at, h.head, h.zones.length, h.zones[0].zb, +h.zones[0].zw.toFixed(6), h.low, h.rs, h.end, h.done], [7, 14, 1, 12, 12.2, 10.5, 9, 11, true]);
});

test("HS: no shoulder yet, a new low only moves the low", () => {
  const r = P.run(lineBars([11, 10, 12, 11, 13, 14, 12.5, 10.9, 10.5, 10.2]), { inner: true });
  const [h] = hsOf(r);
  assert.deepEqual([h.end, h.rs, h.low], [null, null, 10.2]);
});

test("HS: a close above the head invalidates it", () => {
  const r = P.run(lineBars([11, 10, 12, 11, 13, 14, 12.5, 10.9, 10.5, 11.9, 14.5]), { inner: true });
  const [h] = hsOf(r);
  assert.deepEqual([h.end, h.done], [10, false]);
});

test("HS: a close past two BMs' 100s gives one HS with two zones", () => {
  const r = P.run(lineBars([10, 9, 11, 10, 12, 13, 12.5, 11.8, 14, 15, 13.5, 11.5, 9.8]), { inner: true });
  const hs = hsOf(r);
  assert.equal(hs.length, 1);
  assert.deepEqual([hs[0].at, hs[0].head, hs[0].zones.map(z => [z.zb, z.at]), hs[0].zb], [11, 15, [[13, 11], [11, 12]], 11]);
});

test("HS: Current leg forgets BMs from before a BW; All unbroken keeps them", () => {
  // BM (100 = 10), then a BW, then a new BM (100 = 11.8), then a drop past both 100s
  const cs = [10, 9, 11, 10, 12, 11.5, 12.5, 10.6, 11.2, 10.4, 12, 13, 12.5, 11.8, 14, 15, 13.5, 11.5, 9.8];
  const n = scope => hsOf(P.run(lineBars(cs), { inner: true, revScope: scope }))[0]?.zones.length;
  const leg = n("leg"), all = n("all");
  assert.ok(all > leg, `leg ${leg}, all ${all}`);
});

test("reversals on random walks: one live per direction, each structure breaks once, events in order", () => {
  for (const inner of [false, true])
    for (const seed of [1, 2, 3, 7, 42]) {
      const bars = walk(400, seed),
        r = P.run(bars, { inner }),
        all = [...r.revs, ...r.revDone];
      const zs = all.flatMap(x => x.zones.map(z => `${x.k}:${z.s1T}`));
      assert.equal(new Set(zs).size, zs.length, "each structure breaks once");
      for (const k of [1, -1]) assert.ok(r.revs.filter(x => x.k === k).length <= 1, "one live per direction");
      for (const x of all) {
        assert.ok(x.k * (bars[x.at].c - x.head) <= 0, "starts on the right side of the head");
        if (x.rs != null) assert.ok(x.rs > x.at);
        if (x.end != null) assert.ok(x.end > x.at && (x.done ? x.rs != null && x.end > x.rs : true));
      }
    }
});

test("Max pattern size: bigger patterns are ignored, 0 = no limit", () => {
  for (const inner of [false, true])
    for (const seed of [1, 2, 3]) {
      const bars = walk(400, seed),
        all = r => [...r.live, ...r.ended];
      const free = all(P.run(bars, { inner })),
        cap = all(P.run(bars, { inner, maxBars: 12 }));
      assert.deepEqual(all(P.run(bars, { inner, maxBars: 0 })).length, free.length);
      assert.ok(cap.length > 0 && cap.every(p => p.at - p.st <= 12), `seed ${seed}`);
      assert.ok(free.some(p => p.at - p.st > 12), `seed ${seed}: nothing to cap`);
    }
});

test("Max reversal size: a structure older than the limit no longer breaks into a reversal", () => {
  const cs = [11, 10, 12, 11, 13, 14, 12.5, 12.2, 12.4, 12.1, 12.3, 10.9];
  const hs = maxRev => hsOf(P.run(lineBars(cs), { inner: true, maxRev }));
  assert.equal(hs(0).length, 1);
  assert.equal(hs(7).length, 1);
  assert.equal(hs(6).length, 0);
});

test("after a pattern in its own direction, a reversal's head starts no new reversal", () => {
  let n = 0;
  for (const inner of [false, true])
    for (const seed of [1, 2, 3, 4, 5, 7, 42])
      for (const revScope of ["leg", "all"]) {
        const r = P.run(walk(500, seed), { inner, revScope }),
          pats = [...r.live, ...r.ended],
          revs = [...r.revs, ...r.revDone].sort((a, b) => a.at - b.at);
        for (let a = 0; a < revs.length; a++)
          for (let b = a + 1; b < revs.length; b++) {
            const x = revs[a], y = revs[b];
            if (x.k !== y.k || x.headT !== y.headT) continue;
            n++;
            assert.ok(!pats.some(p => p.dir === -x.k && p.at > x.at && p.at < y.at), `seed ${seed}: same head after a ${x.k === 1 ? "BW" : "BM"}`);
          }
      }
  assert.ok(n >= 0);
});

test("IC: a small body inside two bigger bodies of the other colour", () => {
  const bar = (o, c) => ({ o, c, h: Math.max(o, c) + 0.1, l: Math.min(o, c) - 0.1 });
  // red, small blue, red (colour vs previous close)
  const ok = [bar(10, 10), bar(10, 8), bar(8.4, 8.6), bar(8.8, 7.5)];
  assert.equal(P.isIC(ok, 2), true);
  assert.equal(P.isIC([bar(10, 10), bar(10, 8), bar(8.4, 7.9), bar(8.8, 7.5)], 2), false, "same colour");
  assert.equal(P.isIC([bar(10, 10), bar(10, 8), bar(8.4, 9.2), bar(8.8, 7.5)], 2), false, "body sticks out");
  assert.equal(P.isIC([bar(10, 10), bar(10, 8), bar(8.4, 8.6), bar(8.8, 10)], 2), false, "neighbours differ");
});

test("IC shoulder: an IHS zone reaches at least the shoulder's body, an HS zone at most", () => {
  let n = 0;
  for (const inner of [false, true])
    for (const seed of [1, 2, 3, 4, 5]) {
      const bars = walk(500, seed),
        r = P.run(bars, { inner, revScope: "all" });
      for (const x of [...r.revs, ...r.revDone])
        for (const z of x.zones) {
          const b = bars[z.s1T],
            edge = x.k === -1 ? Math.min(b.o, b.c) : Math.max(b.o, b.c);
          if (z.zb !== edge) n++;
          assert.ok(x.k === -1 ? z.zb >= edge : z.zb <= edge);
        }
    }
  assert.ok(n > 0, "no IC shoulder in the walks");
});
