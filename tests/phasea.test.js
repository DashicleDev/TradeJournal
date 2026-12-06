// PhaseA (Invest) tests. Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../js/phasea.js");

test("MS filters narrow a period to the times every filtered timeframe matches", () => {
  const p = { key: "BM@0", lvl: "BM", from: 0, to: 100, why: "BOS" },
    m = {
      "12M": [{ dir: 1, from: -50, to: 40 }, { dir: -1, from: 40, to: 60 }, { dir: 1, from: 60, to: Infinity }],
      W: [{ dir: -1, from: -10, to: 20 }, { dir: 1, from: 20, to: Infinity }],
    };
  assert.deepEqual(A.narrow([p], m, {}), [p], "no filter: unchanged");
  const out = A.narrow([p], m, { "12M": 1, W: 1 });
  assert.deepEqual(
    out.map(x => [x.key, x.from, x.to, x.why]),
    [["BM@0#1", 60, 100, "BOS"], ["BM@0", 20, 40, "12M MS turned bearish"]]
  );
  assert.deepEqual(A.narrow([p], m, { W: -1 }).map(x => [x.from, x.to, x.why]), [[0, 20, "W MS turned bullish"]]);
});

test("months: n-month candles keep their end, the running one is left out", () => {
  const mo = Array.from({ length: 30 }, (_, i) => ({ t: Date.UTC(2020, i, 1), o: i, h: i + 1, l: i - 1, c: i + 0.5 }));
  const q = A.months(mo, 3);
  assert.equal(q.length, 10);
  assert.deepEqual([q[1].t, q[1].end, q[1].o, q[1].h, q[1].c], [Date.UTC(2020, 3, 1), Date.UTC(2020, 6, 1), 3, 6, 5.5]);
  const y = A.months(mo, 12);
  assert.deepEqual(y.map(b => b.n), [12, 12], "2022 has 6 months: left out");
});
