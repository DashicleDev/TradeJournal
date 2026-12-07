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

// reversals (user, 2026-12-07): the IHS rule's made-up cases (dev/patterns-spec.html), candles from closes with no gaps
// (each opens at the previous close; [c, { l, h }] overrides a wick)
const mk = items => {
  const out = [];
  let prev = null;
  for (const it of items) {
    const [c, ov = {}] = Array.isArray(it) ? it : [it];
    const o = prev ?? c + 1;
    out.push({ t: out.length * 6048e5, o, c, h: ov.h ?? Math.max(o, c) + 0.4, l: ov.l ?? Math.min(o, c) - 0.4 });
    prev = c;
  }
  return out;
};
const LEAD = [119, 116, 113, 110];
const ihsOf = (bars, o) => {
  const r = P.run(bars, o);
  return [...r.revs, ...r.revDone].filter(x => x.k === -1).sort((a, b) => a.at - b.at);
};
const verdict = x => (!x ? "none" : x.pull ? "pullback" : x.end == null ? "live" : x.done ? "done" : x.expired ? "expired" : x.replaced ? "replaced" : "invalid");
const zk = x => x.zones.map(z => (z.kink ? "k" : z.ic ? "ic" : "s") + z.s1T).join(",");

test("IHS: the rule's cases", () => {
  const cases = [
    ["swing-low shoulder", [...LEAD, 107, 109, 110.5, 106, 103, 100, 103, 106, 111, 109, [107, { l: 106.5 }], 110, 113], "done", "s4"],
    ["IC shoulder: the zone is the IC's body", [...LEAD, 107, 109, 106, 103, 100, 102, 105, 110, 108, [106, { l: 105.6 }], 109, 112], "done", "ic4"],
    ["close swing", [...LEAD, 107, [109, { l: 106.2 }], 106, 103, 100, 102, 105, 110, 108, [106, { l: 105.6 }], 109, 112], "done", "ic4"],
    ["kink, 1 week", [...LEAD, 107, 106.8, 103.8, 100.5, 97, 100, 103.5, 107.4, 105.6, [106.5, { l: 106.2 }], 109, 111], "done", "k5"],
    ["kink, 2 weeks", [...LEAD, 107, 106.9, 106.7, 103.5, 100, 96.5, 99.5, 103, 107.4, 105.2, [106, { l: 105.9 }], 109, 111], "done", "k5"],
    ["kink right before the head", [...LEAD, 107, 104, 103.9, [99, { l: 98.5 }], 104.6, 103.4, 106, 108], "done", "k6"],
    ["only a wick under the shoulder: no head", [...LEAD, 107, 109, 107.5, [107.2, { l: 104 }], 108.2, 110.2, 112], "none"],
    ["a pause inside a leg", [...LEAD, 107, [106, { h: 110.5 }], 102, 98, 96, 99, 102, 104], "none"],
    ["pullback head: off by default", [...LEAD, [107, { l: 103 }], 109, 106, [104.5, { l: 104 }], 107, 110, 112], "none"],
    ["a shoulder from before the high does not count", [125, 121, 117, 114, 117, 121, 126, 130, 127, 124, 121, 123, 119, 116, 113, 116, 119, 124.5, 122, [121.5, { l: 120.6 }], 125, 128], "done", "ic10"],
    ["a flat week after a swing low is its base", [...LEAD, 107, 107.2, 104, 101, 98, 101, 104, 108, 106, [106.5, { l: 106.4 }], 109, 112], "done", "ic4"],
    ["a flat base, then the break: no pace limit", [...LEAD, 107, 109, 105, 101, 102, 101.5, 102.5, 101.8, 103, 110, 112], "live", "ic4"],
    ["a close under the head", [...LEAD, 107, 109, 106, 103, 100, 102, 105, 110, 106, 102, 99, 97], "invalid"],
    ["a BM above the neck", [...LEAD, 107, 109, 106, 103, 100, 102, 105, 110, 113, 116, 114, 112, 114.5, 117.5, 119], "expired"],
    ["kink: the break too slow", [...LEAD, 107, [106.8, { l: 105 }], 103.8, 100.5, 97, 104, 105.6, 106, 105.8, 106.2, 106.4, 107.6, 110], "none"],
    ["a higher low after the break is no new head", [...LEAD, 107, 109, 106, 103, 100, 102, 105, 110, 112, 111, 109, 111, 108, 110, 111.5, 113], "done"],
  ];
  for (const [name, items, want, zones] of cases) {
    const all = ihsOf(mk(items)),
      x = all[0];
    assert.equal(verdict(x), want, name);
    if (zones) assert.equal(zk(x), zones, name);
    if (want !== "none") assert.equal(all.length, 1, `${name}: one IHS`);
  }
});

test("IHS settings: pullbacks, kinks, kink pace, max size", () => {
  const pb = mk([...LEAD, [107, { l: 103 }], 109, 106, [104.5, { l: 104 }], 107, 110, 112]);
  assert.equal(verdict(ihsOf(pb, { pullbacks: true })[0]), "pullback");
  const kink = mk([...LEAD, 107, 106.8, 103.8, 100.5, 97, 100, 103.5, 107.4, 105.6, [106.5, { l: 106.2 }], 109, 111]);
  assert.equal(ihsOf(kink, { kinks: false }).length, 0);
  const slow = mk([...LEAD, 107, [106.8, { l: 105 }], 103.8, 100.5, 97, 104, 105.6, 106, 105.8, 106.2, 106.4, 107.6, 110]);
  assert.equal(ihsOf(slow, { kinkPace: 0 }).length, 1, "kink pace 0: no limit");
  assert.equal(ihsOf(slow, { kinkPace: 2 }).length, 1);
  const sw = mk([...LEAD, 107, 109, 110.5, 106, 103, 100, 103, 106, 111, 109, [107, { l: 106.5 }], 110, 113]);
  assert.equal(ihsOf(sw, { maxRev: 8 }).length, 1, "shoulder 8 bars before the break");
  assert.equal(ihsOf(sw, { maxRev: 7 }).length, 0);
});

test("HS is the IHS mirrored", () => {
  for (const seed of [1, 2, 3, 7, 42]) {
    const bars = walk(500, seed),
      flip = bars.map(b => ({ t: b.t, o: -b.o, h: -b.l, l: -b.h, c: -b.c })),
      r = P.run(bars, { maxBars: 1 }), // tiny patterns only, so BM / BW expiry is out of the way
      f = P.run(flip, { maxBars: 1 }),
      key = (x, s) => [x.at, x.headT, x.end, x.rs, x.done, +(s * x.head).toFixed(9), x.zones.length].join("|"),
      hs = [...r.revs, ...r.revDone].filter(x => x.k === 1).map(x => key(x, 1)).sort(),
      ihs = [...f.revs, ...f.revDone].filter(x => x.k === -1).map(x => key(x, -1)).sort();
    assert.ok(hs.length > 0, `seed ${seed}: no HS`);
    assert.deepEqual(hs, ihs, `seed ${seed}`);
  }
});

test("reversals on random walks: one live per direction, events in order, head beyond the zones", () => {
  for (const inner of [false, true])
    for (const seed of [1, 2, 3, 7, 42]) {
      const bars = walk(500, seed),
        r = P.run(bars, { inner, pullbacks: true });
      for (const k of [1, -1]) assert.ok(r.revs.filter(x => x.k === k).length <= 1, "one live per direction");
      for (const x of [...r.revs, ...r.revDone]) {
        assert.ok(x.headT < x.at && x.zones.every(z => z.s1T < x.headT || z.kink), "shoulder, head, then the break");
        assert.ok(x.k * (bars[x.at].c - x.neck) < 0, "the break closes past the neck");
        assert.ok(x.zones.every(z => z.pull || z.ic || x.k * (x.head - z.zw) > 0), "the head past the shoulder's wick");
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
        cap = all(P.run(bars, { inner, maxBars: 6 }));
      assert.deepEqual(all(P.run(bars, { inner, maxBars: 0 })).length, free.length);
      assert.ok(cap.length > 0 && cap.every(p => p.at - p.h1 <= 6), `seed ${seed}`);
      assert.ok(free.some(p => p.at - p.h1 > 6), `seed ${seed}: nothing to cap`);
    }
});

