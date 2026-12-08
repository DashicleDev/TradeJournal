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
  // the running candle pulls back from a new top: a structure under its close is not in the way up (the 30 is out)
  const rally = [...chop, { t: 7, o: 24, h: 46, l: 24, c: 45 }];
  assert.equal(A.counter(rally, 3, { t: 8, o: 45, h: 46, l: 27, c: 28 }).live.cs.p, 30, "back under the 30: it counts");
  assert.deepEqual(A.counter(rally, 3, { t: 8, o: 45, h: 46, l: 37, c: 38 }).live, { cs: null, room: true }, "pulling back above it: nothing in the way");
  // a lower high is a bounce inside the move: a dip after tapping the CS keeps that CS (TMUS, 2026-12: closes 187,
  // 168 (the structure), 173, 180, 163, 156, 169, then a month closing a little lower)
  const tm = [200, 187, 168, 173, 180, 163, 156, 169, 168.5];
  assert.deepEqual(last(tm, 4), { cs: { p: 168, t: 2, tapped: true }, room: false });
  // a higher high is a new move: the pullback's close is the low, the structures under it are out
  assert.equal(last([...tm.slice(0, 8), 210, 205], 4).cs, null);
  // a tap inside a candle is known from its week: taps[i] is that week's time
  const tapW = A.counter(bars(tm), 4, null, bars(tm).map((b, i) => (i === 7 ? [{ t: 70, o: 156, h: 160, l: 155, c: 159 }, { t: 71, o: 159, h: 170, l: 158, c: 169 }] : [])));
  assert.equal(tapW.taps[7], 71);
  assert.equal(tapW.taps[6], null);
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

test("entries: limits at the 6M level and at a weekly pattern's level, inside the period", () => {
  const W = 7 * 864e5,
    rows = [[100, 101, 95, 96], [96, 97, 88, 92], [92, 99, 91, 98], [98, 104, 97, 103], [103, 104, 93, 95], [89, 96, 85, 94]],
    wk = rows.map(([o, h, l, c], i) => ({ t: i * W, o, h, l, c })),
    p = { key: "FS@1", lvl: "FS", price: 90, from: W, to: Infinity },
    // an IHS seen at the end of week 2, S1 at 94; a second zone (97) from the end of week 4
    ihs = { kind: "IHS", from: 2 * W + 1, to: Infinity, low: W, lvls: [{ t: 2 * W + 1, p: 94 }, { t: 4 * W + 1, p: 97 }] };
  const E = (ps, o) => A.entries(wk, ps, o).map(e => [e.kind, e.t / W, e.px]);
  // the 6M level: filled in the touch week
  assert.deepEqual(E([p], { on: ["FS"] }), [["FS", 1, 90]]);
  // market order at open: one buy at the open of the week after the touch week, that week's low as the period's low
  assert.deepEqual(A.entries(wk, [p], { mkt: true, stop: "low" }).map(e => [e.kind, e.t / W, e.px, e.sl]), [["MKT", 2, 92, 88]]);
  // a period without a level (a BM as it forms): the open of its first week
  assert.deepEqual(A.entries(wk, [{ key: "BM@1", lvl: "BM", price: null, from: W, to: Infinity }], { mkt: true }).map(e => [e.kind, e.t / W, e.px]), [["MKT", 1, 96]]);
  // the IHS S1: week 3 stays above 94, week 4 comes back to it
  assert.deepEqual(E([p], { on: ["IHS"], spans: [ihs] }), [["IHS", 4, 94]]);
  // both on: the first one filled counts
  assert.equal(A.entries(wk, [p], { on: ["FS", "IHS"], spans: [ihs] })[0].kind, "FS");
  // the period ends before price comes back: no entry; a pattern with its low before the period doesn't count
  assert.equal(A.entries(wk, [{ ...p, to: 4 * W }], { on: ["IHS"], spans: [ihs] }).length, 0);
  assert.equal(A.entries(wk, [{ ...p, from: 2 * W }], { on: ["IHS"], spans: [ihs] }).length, 0);
  // a week opening under the limit fills at its open (week 5: the 97 zone is there, open 89)
  assert.deepEqual(A.entries(wk, [{ ...p, from: W, start: W }], { on: ["IHS"], spans: [{ ...ihs, from: 4 * W + 1, lvls: [{ t: 4 * W + 1, p: 97 }] }] }).map(e => [e.t, e.px]), [[5 * W, 89]]);
});

test("entries: stop loss on a touch, a weekly close or a 6M close; again after a stop-out if price goes lower", () => {
  const W = 7 * 864e5,
    rows = [[100, 101, 95, 96], [96, 97, 88, 92], [92, 99, 91, 98], [98, 104, 93, 103], [103, 104, 86, 95], [95, 96, 80, 82], [82, 90, 78, 89], [89, 95, 84, 94]],
    wk = rows.map(([o, h, l, c], i) => ({ t: i * W, o, h, l, c })),
    p = { key: "FS@1", lvl: "FS", price: 90, from: W, to: Infinity },
    // an IHS seen at the end of week 2 (S1 94, head 88 in week 1), another at the end of week 6 (S1 86, head 78)
    a = { kind: "IHS", from: 2 * W + 1, to: Infinity, low: W, lvls: [{ t: 2 * W + 1, p: 94 }] },
    b = { kind: "IHS", from: 6 * W + 1, to: Infinity, low: 6 * W, lvls: [{ t: 6 * W + 1, p: 86 }] },
    run = o => A.entries(wk, [p], { on: ["IHS"], spans: [a, b], ...o }).map(e => [e.t / W, e.px, e.sl, e.xt == null ? null : e.xt / W, e.xp ?? null]);
  // no stop: one entry, still open
  assert.deepEqual(run({}), [[3, 94, null, null, null]]);
  // the pattern low (88), on a touch: week 4 dips to 86. Then the second IHS, its low (78) under that stop
  assert.deepEqual(run({ stop: "pat", trig: "touch" }), [[3, 94, 88, 4, 88], [7, 86, 78, null, null]]);
  // a weekly close under it: week 4 closes at 95, week 5 at 82
  assert.deepEqual(run({ stop: "pat", trig: "close" })[0], [3, 94, 88, 5, 82]);
  // a 6M close under it: the 6M candle ending after the entry closes at 80
  assert.deepEqual(run({ stop: "pat", trig: "6m", six: [{ end: 2 * W, c: 50 }, { end: 6 * W, c: 80 }] })[0], [3, 94, 88, 6, 80]);
  // fixed %: 5% under 94 = 89.3, touched in week 4; the second IHS's low (78) is under it
  assert.deepEqual(run({ stop: "pct", pct: 5, trig: "touch" }).map(e => [e[0], +e[2].toFixed(1), e[3]]), [[3, 89.3, 4], [7, 81.7, null]]);
  // without the second pattern: no way back in
  assert.equal(A.entries(wk, [p], { on: ["IHS"], spans: [a], stop: "pat" }).length, 1);
  // the 6M BM's levels, the period's low before the entry (weeks 1-2: 88), and a buffer under a level
  const q = { ...p, bm: { p100: 85, pts: [[0, 70]] } },
    sl = o => A.entries(wk, [q], { on: ["IHS"], spans: [a], ...o })[0].sl;
  assert.deepEqual([sl({ stop: "100" }), sl({ stop: "start" }), sl({ stop: "low" })], [85, 70, 88]);
  assert.equal(sl({ stop: "100", buf: 2 }), 85 * 0.98);
  assert.equal(sl({ stop: "pct", pct: 5, buf: 2 }), 94 * 0.95, "the buffer is for levels only");
  assert.equal(A.entries(wk, [p], { on: ["FS"], stop: "low" })[0].sl, null, "entered in the period's first week: no low yet");
  // a 6M level entry has no pattern: it runs without a stop
  assert.deepEqual(A.entries(wk, [p], { on: ["FS"], stop: "pat" }).map(e => [e.px, e.sl]), [[90, null]]);
});

test("entries: take profit sells a share at each key level, a passed level's share at the next one up", () => {
  const W = 7 * 864e5,
    rows = [[100, 101, 95, 96], [96, 97, 88, 92], [92, 99, 91, 98], [98, 106, 97, 105], [108, 112, 107, 110], [110, 111, 84, 85]],
    wk = rows.map(([o, h, l, c], i) => ({ t: i * W, o, h, l, c })),
    // 6M BOC 105; the fib from the top's wick before the entry (week 0: 101; not H1, 95) to the 100 (80): -27 at 106.67
    p = { key: "FS@1", lvl: "FS", price: 90, from: W, to: Infinity, boc: 105, bm: { p100: 80, pts: [[0, 70], [0, 95], [0, 80], [9 * W, 200]] } },
    // the M CS at the entry (week 1): 98 (120 comes later); the 3M CS (85) is under the entry at 90
    lv = { MCS: [{ t: 0, p: 98 }, { t: 3 * W, p: 120 }], "3MCS": [{ t: 0, p: 85 }], X: [{ t: 0, p: null }] },
    run = o => A.entries(wk, [p], { on: ["FS"], lv, ...o })[0],
    parts = e => (e.parts || []).map(q => [q.k, q.t / W, +q.px.toFixed(2), q.f]);
  // a quarter each: the 3M CS's goes to the M CS; week 4 opens above the -27 and sells at its open. All sold: closed
  const e = run({ tp: [{ k: "MCS", f: 0.25 }, { k: "3MCS", f: 0.25 }, { k: "BOC6", f: 0.25 }, { k: "FC27", f: 0.25 }] });
  assert.deepEqual(parts(e), [["MCS", 2, 98, 0.5], ["BOC6", 3, 105, 0.25], ["FC27", 4, 108, 0.25]]);
  assert.deepEqual([e.rem, e.xt / W, e.xp, e.why], [0, 4, 108, "tp"]);
  // half sold, the rest stopped out in week 5 (5% under 90)
  const h = run({ tp: [{ k: "MCS", f: 0.25 }, { k: "BOC6", f: 0.25 }], stop: "pct", pct: 5 });
  assert.deepEqual([parts(h).length, h.rem, h.xt / W, h.xp, h.why], [2, 0.5, 5, 85.5, "stop"]);
  // no stop: the rest runs on; a level that isn't there sells nothing; more than 100%: what is left
  assert.deepEqual([run({ tp: [{ k: "MCS", f: 0.25 }] }).rem, run({ tp: [{ k: "MCS", f: 0.25 }] }).xt], [0.75, undefined]);
  assert.equal(run({ tp: [{ k: "X", f: 1 }] }).parts, undefined);
  assert.deepEqual(parts(run({ tp: [{ k: "MCS", f: 0.8 }, { k: "BOC6", f: 0.8 }] })).map(q => +q[3].toFixed(2)), [0.8, 0.2]);
  // a minimum ratio: to 105 from 90 with the stop at 85.5 is 15 / 4.5 = 3.3; no stop: no ratio, no trade
  const mr = o => A.entries(wk, [p], { on: ["FS"], lv, tp: [{ k: "BOC6", f: 1 }], ...o }).length;
  assert.deepEqual([mr({ stop: "pct", pct: 5, minRatio: 3 }), mr({ stop: "pct", pct: 5, minRatio: 4 }), mr({ minRatio: 1 })], [1, 0, 0]);
  // a minimum upward potential: 105 from 90 is +16.7%; no level above: no trade
  assert.deepEqual([mr({ minUp: 16 }), mr({ minUp: 17 }), A.entries(wk, [p], { on: ["FS"], lv, minUp: 1 }).length], [1, 0, 0]);
  // to the highest exit: the limit fills again in week 5, where the BOC6 (105) and the M CS (120) average +25%, the highest is +33%
  const two = o => A.entries(wk, [p], { on: ["FS"], lv, tp: [{ k: "MCS", f: 0.5 }, { k: "BOC6", f: 0.5 }], minUp: 30, ...o }).length;
  assert.deepEqual([two({}), two({ minUpTop: true })], [0, 1]);
  // the ratio the same: in week 5 the stop is 4.5 under the entry, the average 22.5 above it (5), the highest 30 (6.7)
  const rt = o => A.entries(wk, [p], { on: ["FS"], lv, tp: [{ k: "MCS", f: 0.5 }, { k: "BOC6", f: 0.5 }], stop: "pct", pct: 5, minRatio: 6, ...o }).length;
  assert.deepEqual([rt({}), rt({ minRatioTop: true })], [0, 1]);
  // break even at the M CS (98, reached in week 2): the stop is at the entry (90) from then, hit in week 5 (low 84).
  // With a quarter sold at the M CS first: the rest out at the entry
  const be = run({ be: "MCS" });
  assert.deepEqual([be.sl, be.beAt.px, be.be / W, be.xt / W, be.xp, be.why], [null, 98, 2, 5, 90, "be"]);
  const be2 = run({ be: "MCS", tp: [{ k: "MCS", f: 0.25 }], stop: "pct", pct: 20 });
  assert.deepEqual([parts(be2).length, be2.rem, be2.xp, be2.why], [1, 0.75, 90, "be"]);
  assert.deepEqual([run({ be: "MCS", stop: "pct", pct: 20, trig: "6m", six: [] }).xp, run({ be: "MCS", stop: "pct", pct: 20, trig: "close" }).xp], [90, 90], "at break even: a touch, whatever the stop's timing");
  assert.equal(run({ be: "3MCS" }).beAt, undefined, "a level under the entry: no break even");
  // the account gets each sale's money when it happens
  const pf = A.portfolio([{ tk: "A", t: 1, px: 40, parts: [{ t: 2, px: 50, f: 0.5 }], rem: 0.5 }, { tk: "B", t: 3, px: 100 }], { capital: 500, maxPer: 250 });
  assert.deepEqual([pf.rows.map(q => q.sh), pf.cash], [[6, 2], 500 - 240 + 150 - 200]);
  // whole shares at each level: 7 shares, a third at each of 2 levels: 2 and 3 (2.33, 4.67 rounded), 2 left
  const w = A.portfolio([{ tk: "A", t: 1, px: 10, parts: [{ t: 2, px: 12, f: 1 / 3 }, { t: 3, px: 14, f: 1 / 3 }], rem: 1 / 3, out: 0, now: 11 }], { capital: 70, maxPer: 70 }).rows[0];
  assert.deepEqual([w.parts.map(q => q.n), Math.round(w.rem * w.sh)], [[2, 3], 2]);
  assert.ok(Math.abs(w.sh * w.out - (2 * 12 + 3 * 14 + 2 * 11)) < 1e-9);
});

test("portfolio: entries taken in time order with one account, whole shares", () => {
  const es = [
    { tk: "B", t: 2, px: 30 },
    { tk: "A", t: 1, px: 40 },
    { tk: "A", t: 3, px: 35 }, // already held
    { tk: "C", t: 4, px: 20 },
    { tk: "D", t: 5, px: 500 },
  ];
  const r = A.portfolio(es, { capital: 1000, maxPer: 250, maxOpen: 0 });
  assert.deepEqual(r.rows.map(x => [x.tk, x.t, x.sh, x.cost, x.skip]), [["A", 1, 6, 240, ""], ["B", 2, 8, 240, ""], ["A", 3, 0, 0, "held"], ["C", 4, 12, 240, ""], ["D", 5, 0, 0, "cash"]]);
  assert.equal(r.cash, 280);
  // over: one share more than fits, up to maxPer * (1 + over); "small" when the size doesn't buy one but the cash does
  const ov = o => A.portfolio([{ tk: "A", t: 1, px: 505 }, { tk: "B", t: 2, px: 110 }, { tk: "C", t: 3, px: 120 }], { capital: 5000, maxPer: 500, ...o }).rows.map(x => [x.sh, x.skip]);
  assert.deepEqual(ov({}), [[0, "small"], [4, ""], [4, ""]]);
  assert.deepEqual(ov({ over: 0.1 }), [[1, ""], [5, ""], [4, ""]]);
  assert.deepEqual(A.portfolio([{ tk: "A", t: 1, px: 505 }], { capital: 510, maxPer: 500, over: 0.1 }).rows[0].sh, 1);
  assert.deepEqual(A.portfolio([{ tk: "A", t: 1, px: 505 }], { capital: 504, maxPer: 500, over: 0.1 }).rows[0].skip, "cash");
  // at most two positions at once
  assert.deepEqual(A.portfolio(es, { capital: 1000, maxPer: 250, maxOpen: 2 }).rows.map(x => x.skip), ["", "", "held", "full", "full"]);
  // an exit gives its money back, and frees its place: A sold at 50 before C
  const x = A.portfolio([{ tk: "A", t: 1, px: 40, xt: 3, xp: 50 }, { tk: "B", t: 2, px: 30 }, { tk: "C", t: 4, px: 20 }], { capital: 500, maxPer: 250, maxOpen: 2 });
  assert.deepEqual(x.rows.map(q => [q.tk, q.sh, q.skip]), [["A", 6, ""], ["B", 8, ""], ["C", 12, ""]]);
  assert.equal(x.cash, 500 - 240 - 240 + 300 - 240);
  // sold after the last entry: the money is back in the cash
  assert.equal(A.portfolio([{ tk: "A", t: 1, px: 40, xt: 9, xp: 30 }], { capital: 500, maxPer: 250 }).cash, 500 - 240 + 180);
});

test("weekly trailing stop: under the low before each weekly HH confirmed since the entry", () => {
  const W = 7 * 864e5,
    T0 = Date.UTC(2020, 0, 6),
    // a rising zigzag (higher lows 11, 12.5, 14.5, 16.5), then a fall
    rows = [[10, 11, 9, 10], [10, 13, 10, 12], [12, 13, 11, 11.5], [11.5, 15, 11.5, 14], [14, 14.5, 12.5, 13], [13, 17, 13, 16], [16, 16.5, 14.5, 15], [15, 19, 15, 18], [18, 18.5, 16.5, 17], [17, 21, 17, 20], [20, 20, 15, 15.5], [15.5, 16, 12, 12.5], [12.5, 13, 11, 11.5]],
    wk = rows.map(([o, h, l, c], i) => ({ t: T0 + i * W, o, h, l, c })),
    p = { key: "BM@0", lvl: "BM", price: null, from: T0 + W, to: Infinity },
    E = o => A.entries(wk, [p], { mkt: true, ...o }).map(e => [(e.t - T0) / W, e.tr == null ? null : (e.tr - T0) / W, e.xt == null ? null : (e.xt - T0) / W, e.xp ?? null, e.why ?? null]);
  // without it: bought in week 1, still open
  assert.deepEqual(E({}), [[1, null, null, null, null]]);
  // from the entry: the HH of week 9 is confirmed by week 10's close, so its low (16.5) is the stop from week 11, which opens under it
  assert.deepEqual(E({ trail: "entry" }), [[1, 1, 11, 15.5, "trail"]]);
  // on a weekly close under it: out at that close
  assert.deepEqual(E({ trail: "entry", trig: "close" }), [[1, 1, 11, 12.5, "trail"]]);
  // under the body of the low's candle (17, week 8's close), on a close: out at week 11's close
  assert.deepEqual(E({ trail: "entry", trailBody: true, trig: "close" }), [[1, 1, 11, 12.5, "trail"]]);
  // 10% under the wick (14.85): week 11 opens above it and trades through it
  assert.deepEqual(E({ trail: "entry", trailBuf: 10 }), [[1, 1, 11, 14.85, "trail"]]);
  // from a level: it starts the week the level is reached
  assert.deepEqual(E({ trail: "L", lv: { L: [{ t: 0, p: 16.8 }] } }), [[1, 5, 11, 15.5, "trail"]]);
});
