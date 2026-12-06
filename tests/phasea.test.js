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

test("room: the closest structure above price in the last N legs counts; tapped means no room", () => {
  // peak 30, trough 25, top 45, trough 36, peak 38, low 20, then up (wicks 1 past the close)
  const bars = cs => cs.map((c, i) => ({ t: i, o: i ? cs[i - 1] : c, h: c + 1, l: c - 1, c }));
  const up = [10, 20, 30, 25, 35, 45, 40, 36, 38, 30, 20, 22],
    last = (cs, legs) => A.counter(bars(cs), legs).at(-1);
  // the structure is the swing candle's body close
  // legs back from the low (20): the structures before it
  assert.deepEqual(last(up, 1), { cs: { p: 38, t: 8, tapped: false }, room: true }, "1 leg: the small peak");
  assert.deepEqual(last(up, 2).cs.p, 36, "2 legs: the small trough is closer");
  assert.equal(last([...up, 34], 3).room, true, "a wick to 35 stays under the trough's close");
  const tap = [...up, 35]; // its wick reaches the trough's close at 36
  assert.equal(last(tap, 3).room, false);
  assert.equal(last(tap, 1).room, true, "1 leg: the peak at 38 is the closest, untapped");
  // a bounce after the low is the current move, not a structure (ATLD.PA, 2026-12): low 20, bounce to 24, dip to 21
  assert.deepEqual(last([40, 30, 35, 20, 24, 21], 3).cs.p, 30);
  // a structure counts only after a close fully under its candle's body; a wick there doesn't do it
  const sw = [
    { t: 0, o: 50, h: 51, l: 39, c: 40 },
    { t: 1, o: 40, h: 45, l: 39, c: 44 }, // the peak: body 40-44
    { t: 2, o: 44, h: 44, l: 30, c: 41 }, // closes under 44, not under 40: no structure yet (wick to 30)
    { t: 3, o: 41, h: 41, l: 34, c: 35 }, // the low
    { t: 4, o: 35, h: 37, l: 35, c: 36 },
  ];
  assert.equal(A.counter(sw.slice(0, 3), 3).at(-1).cs, null);
  assert.equal(A.counter(sw, 3).at(-1).cs.p, 44, "a close under 40: the peak is a structure");
  // the chop around a structure before the leg leaves it is no tap: a low close at 30, a dip under it and a wick to
  // 40, then the leg down to 20 and a bounce
  const chop = [
    { t: 0, o: 40, h: 41, l: 39, c: 40 },
    { t: 1, o: 40, h: 40, l: 35, c: 35 },
    { t: 2, o: 35, h: 35, l: 30, c: 30 },
    { t: 3, o: 30, h: 34, l: 29, c: 33 },
    { t: 4, o: 33, h: 40, l: 30, c: 31 },
    { t: 5, o: 31, h: 31, l: 19, c: 20 },
    { t: 6, o: 20, h: 25, l: 20, c: 24 },
  ];
  assert.deepEqual(A.counter(chop, 3).at(-1), { cs: { p: 30, t: 2, tapped: false }, room: true });
  // a tap of the 30, then price trades under the 19 before it: room again
  const re = [...chop, { t: 7, o: 24, h: 31, l: 24, c: 30.5 }, { t: 8, o: 30.5, h: 30.5, l: 24, c: 25 }];
  assert.deepEqual(A.counter(re, 4).at(-1), { cs: { p: 30, t: 2, tapped: true }, room: false }, "tapped, the low before it (19) holds");
  re.push({ t: 9, o: 25, h: 25, l: 18, c: 21 }); // a wick under 19, the close above the 20 (else that's closer)
  assert.deepEqual(A.counter(re, 4).at(-1), { cs: { p: 30, t: 2, tapped: false }, room: true }, "a new low under 19: room again");
  // traced from the leg's lowest point, not the price now: a structure price trades into counts (TMUS, 2026-12)
  assert.deepEqual(last([40, 30, 35, 20, 33], 3), { cs: { p: 30, t: 1, tapped: true }, room: false });
  // the running candle's wick taps (the CS still from the closed ones)
  assert.deepEqual(A.counter(chop, 3, { t: 7, o: 24, h: 30, l: 23, c: 29 }).live, { cs: { p: 30, t: 2, tapped: true }, room: false });
  assert.equal(A.counter(chop, 3, { t: 7, o: 24, h: 28, l: 23, c: 27 }).live.room, true, "no touch: room");
  // a tap and a new low in one candle: its weeks give the order (low before the tap: 19)
  const big = { t: 7, o: 24, h: 31, l: 17, c: 22 },
    up1 = { t: 7, o: 24, h: 31, l: 24, c: 28 },
    dn1 = { t: 8, o: 28, h: 28, l: 17, c: 22 };
  assert.equal(A.counter(chop, 3, big, Object.assign([], { live: [up1, dn1] })).live.room, true, "tap, then a new low: room again");
  assert.equal(A.counter(chop, 3, big, Object.assign([], { live: [{ ...dn1, t: 7 }, { ...up1, t: 8 }] })).live.room, false, "a new low, then the tap: no room");
});

test("months: n-month candles keep their end, the running one is left out", () => {
  const mo = Array.from({ length: 30 }, (_, i) => ({ t: Date.UTC(2020, i, 1), o: i, h: i + 1, l: i - 1, c: i + 0.5 }));
  const q = A.months(mo, 3);
  assert.equal(q.length, 10);
  assert.deepEqual([q[1].t, q[1].end, q[1].o, q[1].h, q[1].c], [Date.UTC(2020, 3, 1), Date.UTC(2020, 6, 1), 3, 6, 5.5]);
  const y = A.months(mo, 12);
  assert.deepEqual(y.map(b => b.n), [12, 12], "2022 has 6 months: left out");
});
