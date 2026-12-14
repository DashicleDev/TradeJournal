/* Invest Lab on the new engine (js/fx.js), with the Forex Lab's Analysis and layout (js/lab.js): the same options per
   added timeframe, valid periods and chart, on 12M, 6M, 3M, M and W candles (user, 2026-12-11). A separate version next
   to the Invest Lab that is there (js/invlab.js, left as it is): a switch on top of the Lab picks one.
   Its choices are kept in labSel.inv (the fx* fields, as the forex ones in labSel), the version in labSel.invNew. */
// closed candles per timeframe from a ticker's weekly and monthly ones, each with its end (the running one left out).
// open (when given) gets each timeframe's running candle: for the chart, a zone's first touch (fxValid1) and the
// Screener's marks (fxMarks); the Backtest does not read it
function invFxBars(wk, mo, open) {
  const now = Date.now(),
    closed = (B, tf) => (open && B.length && B[B.length - 1].end > now && (open[tf] = B[B.length - 1]), B.filter(b => b.end <= now)),
    // m-month candles (3: quarters, 6: half years, 12: years). A month's candle starts at its exchange's midnight, which
    // can be the evening before in UTC: half a day later is in the month for every exchange
    group = m => {
      const per = 12 / m,
        out = [];
      for (const b of mo) {
        const d = new Date(b.t + 432e5),
          key = d.getUTCFullYear() * per + Math.floor(d.getUTCMonth() / m),
          last = out[out.length - 1];
        if (last && last.key === key) (last.h = Math.max(last.h, b.h)), (last.l = Math.min(last.l, b.l)), (last.c = b.c);
        else out.push({ key, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c });
      }
      // ends where the next one starts; the last one at the start of the next period on the calendar
      out.forEach((b, i) => (b.end = out[i + 1]?.t ?? Date.UTC(Math.floor((b.key + 1) / per), ((b.key + 1) % per) * m, 1)));
      return closed(out, m === 1 ? "M" : `${m}M`);
    };
  return { "12M": group(12), "6M": group(6), "3M": group(3), M: group(1), W: closed(wk.map((b, i) => ({ ...b, end: wk[i + 1]?.t ?? b.t + 7 * 864e5 })), "W") };
}
FX_MARKETS.inv = {
  key: "inv", tfs: [["12M", "12 Month", "12M"], ["6M", "6 Month", "6M"], ["3M", "3 Month", "3M"], ["M", "Monthly", "M"], ["W", "Weekly", "W"]], fine: "W", units: [["price", "price"], ["pct", "%"]], cols: { "12M": "#0a1f6b", "6M": "#1b5e20", "3M": "#4d4d4d", M: "#000", W: "#1f4fd8" }, data: {}, tab: "invlab", view: "#view-invlab", tabs: true, days: true, log: true, short: true,
  state: () => (labSel.inv ||= {}),
  draw: () => invRender(),
  first: () => invSel.t || "ADP",
  sym: s => s.trim().toUpperCase(),
  digits: B => (B.length && B[B.length - 1].c < 2 ? 4 : 2),
  pick: s => `<input id="fxPair" value="${esc(s)}" aria-label="Ticker" placeholder="Ticker" autocomplete="off" spellcheck="false" style="width:8em;text-transform:uppercase"/>`,
  async load(t) {
    const d = (this.data[t] = { loading: `Loading ${t}…` });
    invRender();
    try {
      const r = invData[t]?.wk ? invData[t] : await invFetch(t); // the other version's candles, when it has them
      d.bars = invFxBars(r.wk, r.mo, (d.open = {}));
      fxOrder(d.bars, "W");
      if (!d.bars.W.length) throw new Error(`no candles for ${t}`);
    } catch (e) {
      d.err = String(e.message || e);
    }
    d.loading = "";
    if (tab === "invlab") invRender();
  },
};
// the Lab draws the picked version, with the switch on top
const invRenderOld = invRender;
invRender = function () {
  const v = $("#view-invlab"),
    on = !!labSel.invNew;
  if (on) fxUse("inv"), fxRender();
  else invRenderOld();
  v.querySelector("#invVer")?.remove(); // a load that started inside this draw has drawn it already
  v.insertAdjacentHTML(
    "afterbegin",
    `<div class="segs" id="invVer" role="radiogroup" aria-label="Lab version" style="margin-bottom:12px">${[[0, "Current Lab"], [1, "New engine"]].map(([k, l]) => `<label class="seg"><input type="radio" name="invVer" value="${k}" ${!!k === on ? "checked" : ""}/><span>${l}</span></label>`).join("")}</div>`
  );
  v.querySelectorAll('input[name="invVer"]').forEach(i => (i.onchange = () => ((labSel.invNew = i.value === "1"), labSave(), invRender())));
};

/* Screener on the new engine (user, 2026-12-11: "rebuild the screener"). The old one lists what a weekly server scan
   stored per ticker, which only fits the old Lab's fixed filters. Here a strategy is any Analysis, so the scan runs in
   the browser with the Lab's own code: every ticker of the ticked markets (the Backtest's candles: dev/candles on
   localhost, the lab-candles bucket live) is read with what is on screen, and the ones with a period valid now are
   listed. On demand (Scan): it takes a while. The last scan of a strategy is kept with the Lab's settings
   (labSel.inv.scans[name]: { at, key, mk, total, rows }), so its card shows what was valid then. */
let invFxScan = null; // the scan running: { key, mk, n, total, rows, run }
const invFxMk = () => (m => (m.length ? m : ["SP500"]))((Array.isArray(labSel.inv?.scanMk) ? labSel.inv.scanMk : []).filter(k => INV_MKT[k])),
  invFxDay = t => new Date(t).toISOString().slice(0, 10),
  invFxWait = ms => new Promise(r => setTimeout(r, ms)),
  invFxHere = () => typeof tab !== "undefined" && tab === "invlab" && !!labSel.invNew && fxM.key === "inv" && !fxStHome();
// one ticker's candles read with the Analysis and setups on screen -> its period valid now (the newest), or null
/* Which stocks count (user, 2026-12-11: the old Lab's Run-up / Listed / Price, "add this to the ticker list as well"):
   at the entry, the stock's run-up into its high in % (invRunUp), its years of candles and its price are at least
   these. For the Screener's list and the Backtest's trades (labSel.inv.stk, first taken from the old Lab's); applied
   when shown, so a change needs no new run */
const INV_FX_STK = [
    ["minRun", "Run-up at least (%)", "The stock's rise into its high: from the lowest low in the 5 years before the high, to the highest high of the 5 years before the entry. 100 = it at least doubled"],
    ["minAge", "Listed at least (years)", "Years of candles the stock has before the entry"],
    ["minPx", "Price at least", "The entry price is at least this"],
  ],
  invFxStk = () => (labSel.inv.stk ||= { minRun: invSel.bt.minRun ?? "", minAge: invSel.bt.minAge ?? "", minPx: invSel.bt.minPx ?? "" }),
  invFxYr = 365.25 * 864e5,
  // px, years listed, run(): the run-up, only worked out when asked for
  invFxStkOk = (px, yrs, run) => (k => px >= (+k.minPx || 0) && yrs >= (+k.minAge || 0) && (!(+k.minRun > 0) || run() >= +k.minRun))(invFxStk()),
  invFxStkCtl = () => INV_FX_STK.map(([k, l, ti]) => `<div class="f"><span>${l}</span><input type="number" name="invFxStk" data-k="${k}" min="0" step="any" inputmode="decimal" placeholder="any" value="${esc(String(invFxStk()[k] ?? ""))}" style="width:7em" aria-label="${l}" title="${ti}. Measured at the entry, so nothing from after it counts"/></div>`).join(""),
  invFxStkBind = v =>
    v.querySelectorAll('input[name="invFxStk"]').forEach(i => (i.onchange = () => {
      const y = scrollY;
      (invFxStk()[i.dataset.k] = i.value), labSave(), invRender(), scrollTo(0, y);
    })),
  // a scan's rows that pass (one scanned before these figures were kept: all of them)
  invFxScanRows = r => r.rows.filter(x => x.p == null || invFxStkOk(x.p, x.yrs, () => x.ru));
function invFxScanOne(d, ps) {
  const w = ps.find(p => p.to === Infinity);
  if (!w) return null;
  const B = d.bars.W,
    out = { key: w.key, from: w.from, on: w.pats.map(p => p.name).join(", "), close: (d.open.W || B[B.length - 1]).c };
  try {
    const e = fxEntryNow(d, w); // the candle still open counts: an order it reached is in
    if (e) Object.assign(out, { su: fxSetups().length > 1 ? fxSetupName(fxPick(d, w)) : "", lvl: e.lvl, et: e.t, px: e.px, mkt: e.type === "market" });
  } catch {}
  // what stands against it now (room reached by the candle still open, too little potential): marked, not left out
  try {
    const m = fxMarks(d, w);
    if (m.length) out.marks = m;
  } catch {}
  // for the stock filter: measured at the fill, else now
  const t = out.et ?? Date.now();
  Object.assign(out, { p: out.px ?? out.lvl ?? out.close, yrs: (t - B[0].t) / invFxYr, ru: invRunUp(B, t) });
  return out;
}
// one ticker read with the strategy in force: its candles as the Lab has them and its valid periods. null: no candles.
// On the page it waits while the Lab is not on screen (its state is the screen's); live(): the run is still wanted
const invFxInWorker = typeof WorkerGlobalScope !== "undefined";
async function invFxRead(c, live) {
  const rows = k => k.map(([t, o, h, l, c]) => ({ t, o, h, l, c })),
    d = { open: {} };
  d.bars = invFxBars(rows(c.wk), rows(c.mo), d.open);
  if (!d.bars.W.length) return null;
  fxOrder(d.bars, "W");
  for (;;) {
    while (!invFxInWorker && live() && !invFxHere()) await invFxWait(300); // the Lab is not on screen: wait for it
    if (!live()) return null;
    const ps = fxValid(d);
    if (ps) return { d, ps };
    await invFxWait(30); // a lookback is being read
  }
}
// what a run wants of one ticker: "scan" its row when it is valid now (else null), "bt" its trades
async function invFxOne(mode, it, c, live) {
  const r = await invFxRead(c, live);
  if (!r) return null;
  if (mode === "bt") return invFxBtOne(r.d, it, c, r.ps);
  const hit = invFxScanOne(r.d, r.ps);
  return hit && { t: it.t, n: c.name || it.n, ...hit };
}
/* The readers (user, 2026-12-11: "make the backtest faster"): a few workers (js/labworker.js), each with the Lab's
   scripts, read the tickers side by side; the page only loads the candles and collects. invFxPool: undefined not
   tried yet, null none (no workers here, or one failed: the page reads the tickers itself, as before) */
let invFxPool;
function invFxPoolGet() {
  if (invFxPool !== undefined) return invFxPool;
  try {
    const n = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)),
      store = {},
      wait = new Map(),
      scripts = ["core", "engine", "fib", "patterns", "backtest", "fx", "lab", "phasea", "invlab", "invfx", "fxbt"].map(s => new URL(`js/${s}.js`, location.href).href),
      dead = err => {
        invFxPool = null;
        for (const x of wait.values()) x.rej(new Error(err));
        wait.clear();
        ws.forEach(w => w.terminate());
      };
    for (let i = 0; i < localStorage.length; i++) (k => k.startsWith("tj") && (store[k] = localStorage.getItem(k)))(localStorage.key(i));
    let id = 0;
    const ws = Array.from({ length: n }, () => {
      const w = new Worker("js/labworker.js");
      w.q = 0;
      w.onmessage = e => {
        const m = e.data,
          x = wait.get(m.id);
        if (!x) return;
        wait.delete(m.id), x.w.q--;
        if (m.k === "done") x.res(m.r);
        else dead(m.err);
      };
      w.onerror = e => dead(e.message || "a reader stopped");
      w.postMessage({ k: "init", store, scripts });
      return w;
    });
    invFxPool = {
      n,
      // the strategy every ticker of this run is read with
      job: inv => ws.forEach(w => w.postMessage({ k: "job", inv })),
      // the forex Backtest and Screener (js/fxbt.js): the strategy, then one pair's candles at a time
      fxjob: sel => ws.forEach(w => w.postMessage({ k: "fxjob", sel })),
      fxrun: (mode, pair, bars) =>
        new Promise((res, rej) => {
          const w = ws.reduce((a, b) => (b.q < a.q ? b : a));
          w.q++, wait.set(++id, { res, rej, w });
          w.postMessage({ k: "fxone", id, mode, pair, bars });
        }),
      // the overfitting test: the strategies every ticker is read with, then one ticker's candles at a time
      varjob: invs => ws.forEach(w => w.postMessage({ k: "varjob", invs })),
      varrun: (it, c, fresh) =>
        new Promise((res, rej) => {
          const w = ws.reduce((a, b) => (b.q < a.q ? b : a));
          w.q++, wait.set(++id, { res, rej, w });
          w.postMessage({ k: "varone", id, it: { t: it.t, n: it.n }, c, fresh });
        }),
      run: (mode, it, c) =>
        new Promise((res, rej) => {
          const w = ws.reduce((a, b) => (b.q < a.q ? b : a));
          w.q++, wait.set(++id, { res, rej, w });
          w.postMessage({ k: "one", id, mode, it: { t: it.t, n: it.n }, c });
        }),
    };
  } catch {
    invFxPool = null;
  }
  return invFxPool;
}
// every ticker of the ticked markets read with what is on screen: sink(it, c, r) with what invFxOne gives for it.
// job: { key, mk, n, total, run, ... }; it stops when the job is replaced or the strategy changes under it.
// -> true when it ran to the end
async function invFxWalk(job, live, mode, sink, said) {
  const S = labSel.inv,
    name = S.cur || "",
    ix = await invBtIndex();
  if (!ix) throw new Error("There are no candles to read");
  const list = ix.filter(it => it.markets.some(m => job.mk.includes(m))),
    pool = invFxPoolGet(),
    busy = new Set(),
    tell = () => (el => el && (el.textContent = said[1](job)))(document.getElementById(said[0]));
  job.total = list.length;
  if (pool) pool.job(JSON.parse(JSON.stringify({ ...S, scans: undefined, bts: undefined })));
  // the candles come in a dozen at a time; reading on the page itself, it gets a turn about every 50 ms
  let got = [],
    turn = performance.now(),
    err = null;
  for (let n = 0; n < list.length; n++) {
    const it = list[n];
    if (!live()) return false;
    if (n % 12 === 0) got = await Promise.all(list.slice(n, n + 12).map(x => invBtCandles(x).catch(() => null)));
    const c = got[n % 12];
    while (live() && !invFxHere()) await invFxWait(300); // the Lab is not on screen: wait for it
    if (!live()) return false;
    if (err) throw err;
    if (fxCanon(fxStWork()) !== job.key || (S.cur || "") !== name) return false; // the strategy changed under it
    if (!(c && c.wk.length && c.mo.length)) job.n++;
    else if (pool && invFxPool) {
      while (busy.size >= pool.n * 2) await Promise.race(busy); // no more than two waiting per reader
      const p = pool.run(mode, it, c).then(
        r => (busy.delete(p), live() && sink(it, c, r), job.n++, tell()),
        e => (busy.delete(p), (err = e))
      );
      busy.add(p);
    } else {
      sink(it, c, await invFxOne(mode, it, c, live));
      job.n++;
      if (performance.now() - turn > 50) tell(), await invFxWait(0), (turn = performance.now());
    }
  }
  await Promise.all(busy);
  if (err) throw err;
  return live();
}
const invFxScanSaid = j => `Scanning ${j.n} / ${j.total || "…"} · ${j.rows.length} valid now`,
  invFxBtSaid = j => `Testing ${j.n} / ${j.total || "…"} · ${j.rows.length} trades`;
async function invFxScanRun() {
  const S = labSel.inv,
    name = S.cur || "",
    run = {},
    job = ((invFxOv && invFxOv.run && (invFxOv = null)), (invFxScan = { key: fxCanon(fxStWork()), mk: invFxMk(), n: 0, total: 0, rows: [], run })),
    live = () => invFxScan === job;
  invRender();
  try {
    const done = await invFxWalk(job, live, "scan", (it, c, hit) => hit && job.rows.push(hit), ["invFxScanN", invFxScanSaid]);
    if (!live()) return;
    if (done) ((S.scans ||= {})[name] = { at: Date.now(), key: job.key, mk: job.mk, total: job.total, rows: job.rows.sort((a, b) => b.from - a.from) }), labSave();
    invFxScan = null;
  } catch (e) {
    invFxScan = { key: job.key, mk: job.mk, err: String(e.message || e) };
  }
  invRender();
}
/* Backtest on the new engine (user, 2026-12-11: "take this as backtest dashboard inspiration", the old Lab's): every
   valid period of every ticker of the ticked markets, its trade as the setups give it (the Lab's own fill, stop, exits
   and management), as rows the old Backtest's account and dashboard read (PhaseA.portfolio, invBtDash): { tk, t, px,
   parts (what the exits sold), rem, xt / xp (where the rest went out; a trade all sold: its last sale), why, now, out
   (the price it counts at), kind (its setup), sl, tps }. The account buys shares: a long strategy. The trades are kept
   while the page is open (invFxBt); the run's settings (labSel.inv.bt, first taken from the old Lab's) and the last
   figures (labSel.inv.bts[name], for the strategy's card) with the Lab's settings */
let invFxBt = null, // { key, mk, n, total, rows, run (while running), at, name, luck, shown }
  invFxBtSort = { k: "t", d: -1 };
const invFxPl = e => e.out / e.px - 1,
  invFxBtSet = () => (labSel.inv.bt ||= (({ span, from, to, cap, maxPer, unit, over, add, every, limit }) => ({ span, from, to, cap, maxPer, unit, over, add, every, limit }))(invSel.bt)),
  invFxBtSum = rows => {
    const cl = rows.filter(e => e.xt != null);
    return { n: rows.length, win: cl.length ? cl.filter(e => invFxPl(e) > 0).length / cl.length : null, avg: rows.length ? (rows.reduce((m, e) => m + invFxPl(e), 0) / rows.length) * 100 : null };
  };
// a ticker's trades for the Backtest: every valid period's, as the setups give them (rows as invFxBt holds them)
function invFxBtOne(d, it, c, ps) {
  const now = c.wk[c.wk.length - 1][4],
    out = [];
  for (const w of ps) {
    const add = (e, res, kind, scale, sl, tps) => {
      if (!e || e.t == null || !(e.px > 0) || !res) return;
      const parts = res.sold.map(q => ({ t: q.t, px: q.px, f: q.f })),
        full = res.out === "target",
        shut = res.out === "stop" || res.out === "part",
        last = parts[parts.length - 1],
        row = { tk: it.t, name: c.name || it.n, key: w.key, t: e.t, px: e.px, kind, scale, now, sl, tps, rem: full ? 0 : Math.max(0, 1 - parts.reduce((m, q) => m + q.f, 0)), xt: full ? last.t : shut ? res.t : null, xp: full ? last.px : shut ? res.px : null, why: full ? "tp" : shut ? res.why || "stop" : "" };
      if (parts.length) row.parts = parts;
      row.out = parts.reduce((m, q) => m + q.f * q.px, 0) + row.rem * (row.xt != null ? row.xp : now);
      // one pattern read twice (user, 2026-12-12: "merge them"): an IHS that is both an inner and an outer reversal gives
      // two periods with the same order. The same setup filled at the same time and price with the same stop is one trade
      if (out.some(q => q.t === row.t && q.px === row.px && q.kind === row.kind && q.scale === row.scale && q.sl === row.sl)) return;
      out.push(row);
    };
    try {
      add(fxEntry(d, w), fxOutcome(d, w), fxSetupName(fxPick(d, w)), false, fxStop(d, w), (fxTargets(d, w) || []).filter(x => x.px != null).map(x => ({ px: x.px, f: x.f })));
      for (const a of fxAdds(d, w)) add(a.e, a.res, fxSetupName(a.j), true, null, []);
    } catch {}
  }
  return out;
}
async function invFxBtRun() {
  const S = labSel.inv,
    name = S.cur || "",
    run = {},
    job = ((invFxOv && invFxOv.run && (invFxOv = null)), (invFxBt = { key: fxCanon(fxStWork()), mk: invFxMk(), n: 0, total: 0, rows: [], run, name })),
    live = () => invFxBt === job,
    bars = k => k.map(([t, o, h, l, c]) => ({ t, o, h, l, c }));
  invRender();
  try {
    // the index to compare the account with, once
    if (invBench === undefined) {
      invBench = null;
      const bi = ((await invBtIndex()) || []).find(r => r.markets.includes("BENCH")),
        bd = bi && (await invBtCandles(bi).catch(() => null));
      if (bd && bd.wk && bd.wk.length) invBench = { n: bi.n, wk: bd.wk };
    }
    const done = await invFxWalk(job, live, "bt", (it, c, rows) => {
      if (!(invData[it.t] && invData[it.t].wk)) invData[it.t] = { wk: bars(c.wk), mo: bars(c.mo), name: c.name, cur: c.cur, res: {} }; // the account's curve reads the weekly closes
      if (rows) job.rows.push(...rows);
    }, ["invFxBtN", invFxBtSaid]);
    if (!live()) return;
    if (!done) invFxBt = null;
    else {
      delete job.run;
      job.at = Date.now();
      (S.bts ||= {})[name] = { at: job.at, key: job.key, mk: job.mk, total: job.total, ...invFxBtSum(job.rows) };
      labSave();
    }
  } catch (e) {
    invFxBt = { key: job.key, mk: job.mk, err: String(e.message || e), name };
  }
  invRender();
}
// a run's trades inside the period set, and the account they are taken with (as the old Backtest's: a capital with
// "Skip entries" on limits them; else an amount per position, every entry taken; neither: no account, results in %)
// -> { es, sim (null: no account), list (with the skipped ones) }
function invFxBtView(job) {
  const b = invFxBtSet(),
    [t0, t1] = invBtPeriod(b),
    wkOf = e => (invData[e.tk] || {}).wk || [],
    es = job.rows.filter(e => e.t >= t0 && e.t < t1 && invFxStkOk(e.px, wkOf(e).length ? (e.t - wkOf(e)[0].t) / invFxYr : 0, () => (e.ru ??= invRunUp(wkOf(e), e.t)))),
    cap0 = +b.cap > 0 ? +b.cap : 0,
    per = +b.maxPer > 0 ? (b.unit === "pct" ? (cap0 * b.maxPer) / 100 : +b.maxPer) : 0,
    cap = b.limit ? cap0 : 0,
    amt = cap ? 0 : per;
  if (!(cap || amt) || !es.length) return { es, sim: null, list: es };
  const a = cap ? invBtAdd(b) : null,
    po = { capital: cap || Infinity, maxPer: !cap ? amt : per || cap, over: (+b.over || 0) / 100, add: a && { ...a, to: Date.now() }, pct: a && b.unit === "pct" && +b.maxPer > 0 ? b.maxPer / 100 : 0 },
    pf = PhaseA.portfolio(es, po),
    added = pf.added || 0,
    taken = pf.rows.filter(x => !x.skip),
    invested = taken.reduce((m, x) => m + x.cost, 0),
    worth = taken.reduce((m, x) => m + x.sh * x.out, 0),
    sim = { cap, invested, worth, cash: pf.cash, rows: pf.rows, taken, added, add: a && { ...a, from: pf.from }, dep: T => (a ? a.amt * Math.max(0, Math.floor((Math.min(T, Date.now()) - pf.from) / a.every)) : 0), value: cap ? cap + added + worth - invested : worth };
  if (cap && taken.length) sim.bench = invBenchFn(sim);
  // was the order lucky? entries of the same week in random order, 200 times (a fixed seed)
  if (cap && pf.rows.some(x => x.skip && x.skip !== "held")) {
    const key = JSON.stringify([t0, t1, invFxStk(), { ...po, add: a }]);
    if (!job.luck || job.luck.key !== key) {
      let s = 1;
      const rnd = () => ((s = (s + 0x6d2b79f5) | 0), (t => ((t ^= t + Math.imul(t ^ (t >>> 7), t | 61)), ((t ^ (t >>> 14)) >>> 0) / 4294967296))(Math.imul(s ^ (s >>> 15), s | 1))),
        vs = Array.from({ length: 200 }, () => (q => q.rows.reduce((m, x) => m + x.sh * (x.out - x.px), cap + (q.added || 0)))(PhaseA.portfolio(es, { ...po, rnd }))).sort((x, y) => x - y);
      job.luck = { key, lo: vs[0], med: (vs[99] + vs[100]) / 2, hi: vs[199] };
    }
    sim.luck = job.luck;
  }
  return { es, sim, list: pf.rows };
}
/* The overfitting test (user, 2026-12-12: "build an overfitting test"). Is the result an edge, or the settings fitted to
   the past? One pass over the ticked markets: every ticker is read with the strategy as it stands and with every number
   of it moved one step down and one step up, one number at a time (the readers do it: invFxVarOne). From the unchanged
   read also, without reading again: the first and the second half of the trades in time, each market on its own, and
   the stock filters a step down and up. Compared per trade (count, won, average), not as an account: the account adds
   the luck of which entries the cash could take. Nothing of it is saved, and the strategy on screen is never changed */
let invFxOv = null, // { name, key, mk, vars, n, total, rows: [per variant], run, at, t0, err }
  invFxVarInvs = null; // in a reader: the strategies a ticker is read with
const invFxOvKey = () => JSON.stringify([labSel.inv.fxA, labSel.inv.fxSetups]),
  invFxOvStep = (v, whole) => (whole ? Math.max(1, Math.round(v * 0.2)) : v * 0.2); // a fifth, a whole number at least 1
// the strategy and its nudges: [{ l (what), from, to, inv (labSel.inv with it set) }], the first one unchanged
function invFxOvVars() {
  const S = labSel.inv,
    base = JSON.parse(JSON.stringify({ ...S, scans: undefined, bts: undefined })),
    out = [{ l: "Original", inv: base }],
    P = (S.fxA || {}).dir < 0 ? ["BW", "HS"] : ["BM", "IHS"],
    lv = k => (([tf, pt]) => `${(FX_TFN[tf] || [, , tf])[2]} ${((FX_TGTLV.find(q => q[0] === pt) || [, pt])[1] || "").replace(/%p ?/, "")}`.trim())(String(k).split("|")),
    add = (l, v, whole, set, max = Infinity) => {
      for (const s of [-1, 1]) {
        const to = +(v + s * invFxOvStep(v, whole)).toFixed(4);
        if (to < (whole ? 1 : 0.0001) || to > max || to === v) continue;
        const inv = JSON.parse(JSON.stringify(base));
        set(inv, to), out.push({ l, from: v, to, inv });
      }
    };
  ((S.fxA || {}).rows || []).forEach((r, i) => {
    if (r.off) return;
    const tf = FX_TFN[r.tf][1],
      c = fxHasPat(r, "c"),
      rv = fxHasPat(r, "r");
    for (const [k, on, l] of [["cleg", c, `${P[0]} break leg`], ["csize", c, `${P[0]} all 3 legs`], ["rleg", rv, `${P[1]} break leg`], ["rsize", rv, `${P[1]} head + break`], ["back", r.room, "room, last structures"], ["look", true, "lookback"]]) if (on && +r[k] > 0) add(`${tf} · ${l}`, +r[k], true, (inv, to) => (inv.fxA.rows[i][k] = to));
    if (fxZones(r).some(z => z.z === "fib") && +r.fib > 0) add(`${tf} · fib level`, +r.fib, false, (inv, to) => (inv.fxA.rows[i].fib = to), 99);
  });
  (S.fxSetups || []).forEach((q, j) => {
    if ((q.off && S.fxSetups.length > 1) || !q.entry) return;
    const nm = q.name || `Setup ${j + 1}`,
      at = x => x.k === "pct" || x.k === "r";
    if (+q.stopMin > 0) add(`${nm} · stop at least % from the entry`, +q.stopMin, false, (inv, to) => (inv.fxSetups[j].stopMin = to));
    fxMins(q).forEach((m, n) => +m.v > 0 && m.k && add(`${nm} · at least % to ${lv(m.k)}`, +m.v, false, (inv, to) => ((L => ((L[n].v = to), (inv.fxSetups[j].min = L)))(fxMins(inv.fxSetups[j]).map(x => ({ ...x }))))));
    ((q.target || {}).exits || []).forEach((x, n) => {
      if (at(x) && +x.v > 0) add(`${nm} · exit ${n + 1} distance`, +x.v, false, (inv, to) => (inv.fxSetups[j].target.exits[n].v = to));
      if (+x.sh > 0) add(`${nm} · exit ${n + 1} share %${at(x) ? "" : ` (${lv(x.k)})`}`, +x.sh, false, (inv, to) => (inv.fxSetups[j].target.exits[n].sh = to), 100);
    });
    ((q.stop || {}).be || []).forEach((x, n) => at(x) && +x.v > 0 && add(`${nm} · break even distance`, +x.v, false, (inv, to) => (inv.fxSetups[j].stop.be[n].v = to)));
    if (q.stop && at({ k: q.stop.trK }) && +q.stop.trV > 0) add(`${nm} · trailing from`, +q.stop.trV, false, (inv, to) => (inv.fxSetups[j].stop.trV = to));
  });
  return out;
}
// in a reader: one ticker read with every strategy of the test -> per strategy its trades, slim: { t, px, pl, x
// (closed), yrs (listed before the entry), ru (run-up) }. The candles and the engine's reads are shared between the
// strategies (fresh: built again for each, to check that sharing changes nothing)
async function invFxVarOne(it, c, fresh) {
  const rows = k => k.map(([t, o, h, l, c]) => ({ t, o, h, l, c })),
    wk = rows(c.wk),
    ru = new Map(),
    out = [];
  let d = null;
  for (const inv of invFxVarInvs) {
    (labSel.inv = inv), (labSel.invNew = true), fxUse("inv");
    if (fresh || !d) (d = { open: {} }), (d.bars = invFxBars(rows(c.wk), rows(c.mo), d.open)), d.bars.W.length && fxOrder(d.bars, "W");
    if (!d.bars.W.length) {
      out.push([]);
      continue;
    }
    let ps;
    while (!(ps = fxValid(d))) await invFxWait(30); // a lookback is being read
    out.push(invFxBtOne(d, it, c, ps).map(e => ({ t: e.t, px: e.px, pl: e.out / e.px - 1, x: e.xt != null, yrs: (e.t - wk[0].t) / invFxYr, ru: ru.has(e.t) ? ru.get(e.t) : (ru.set(e.t, invRunUp(wk, e.t)), ru.get(e.t)) })));
  }
  return out;
}
async function invFxOvRun() {
  const S = labSel.inv,
    name = S.cur || "",
    vars = invFxOvVars(),
    job = (invFxOv = { name, key: invFxOvKey(), mk: invFxMk(), vars: vars.map(({ l, from, to }) => ({ l, from, to })), n: 0, total: 0, rows: vars.map(() => []), run: {}, t0: Date.now() }),
    live = () => invFxOv === job,
    tell = () => (el => el && (el.textContent = invFxOvSaid(job)))(document.getElementById("invFxOvN"));
  invRender();
  try {
    const pool = invFxPoolGet();
    if (!pool) throw new Error("The test needs the background readers, and they did not start here");
    const ix = await invBtIndex();
    if (!ix) throw new Error("There are no candles to read");
    const list = ix.filter(it => it.markets.some(m => job.mk.includes(m))),
      busy = new Set();
    let got = [],
      err = null;
    job.total = list.length;
    pool.varjob(vars.map(q => q.inv));
    for (let n = 0; n < list.length && live(); n++) {
      const it = list[n];
      if (n % 12 === 0) got = await Promise.all(list.slice(n, n + 12).map(x => invBtCandles(x).catch(() => null)));
      const c = got[n % 12];
      if (err) throw err;
      if (!invFxPool) throw new Error("A background reader stopped");
      if (invFxOvKey() !== job.key || (S.cur || "") !== name) break; // the strategy changed under it
      if (!(c && c.wk.length && c.mo.length)) {
        job.n++;
        continue;
      }
      while (busy.size >= pool.n * 2) await Promise.race(busy);
      const p = pool.varrun(it, c).then(
        r => (busy.delete(p), live() && r.forEach((es, v) => es.forEach(e => job.rows[v].push({ ...e, mk: it.markets }))), job.n++, tell()),
        e => (busy.delete(p), (err = e))
      );
      busy.add(p);
    }
    await Promise.all(busy);
    if (err) throw err;
    if (!live()) return;
    if (job.n < job.total) invFxOv = null; // stopped half way: nothing to show
    else delete job.run, (job.at = Date.now());
  } catch (e) {
    if (!live()) return;
    invFxOv = { name, key: job.key, mk: job.mk, err: String(e.message || e) };
  }
  invRender();
}
const invFxOvSaid = j => {
  const left = j.n >= 30 && j.total ? ((Date.now() - j.t0) / j.n) * (j.total - j.n) : 0;
  return `Testing ${j.n} / ${j.total || "…"} tickers with ${j.vars.length} versions of the strategy${left ? ` · about ${left < 9e4 ? "a minute" : `${Math.round(left / 6e4)} minutes`} left` : ""}`;
};
// the test's table: the Backtest's period and stock filters on every version
function invFxOvBody(job) {
  const [t0, t1] = invBtPeriod(invFxBtSet()),
    K = invFxStk(),
    ok = (e, k = K) => e.t >= t0 && e.t < t1 && e.px >= (+k.minPx || 0) && e.yrs >= (+k.minAge || 0) && (!(+k.minRun > 0) || e.ru >= +k.minRun),
    sum = es => ((cl => ({ n: es.length, win: cl.length ? cl.filter(e => e.pl > 0).length / cl.length : null, avg: es.length ? (es.reduce((m, e) => m + e.pl, 0) / es.length) * 100 : null }))(es.filter(e => e.x))),
    base = job.rows[0].filter(e => ok(e)),
    B = sum(base),
    FEW = 20, // fewer trades than this says little
    checks = [],
    // holds: at least half of the original average is left (an original that loses: not worse than twice it)
    holds = s => s.avg != null && B.avg != null && (B.avg > 0 ? s.avg >= B.avg / 2 : s.avg >= B.avg * 2),
    num = v => +(+v).toFixed(2),
    // the average against the original one, in % of it
    dl = s => (B.avg ? (x => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x)}%`)(Math.round(((s.avg - B.avg) / Math.abs(B.avg)) * 100)) : ""),
    row = (l, s, o = {}) => {
      const few = s.n < FEW,
        good = o.ref ? null : few ? null : holds(s);
      if (!o.ref) checks.push(good);
      return `<tr><td>${esc(l)}</td><td class="num">${o.ch || ""}</td><td class="r num">${s.n}</td><td class="r num">${s.win == null ? "–" : `${Math.round(s.win * 100)}%`}</td><td class="r num" style="color:${s.avg > 0 ? "var(--good)" : s.avg < 0 ? "var(--bad)" : "inherit"}">${invFxPct(s.avg)}</td><td>${o.ref ? "" : good == null ? `<span class="meta">too few trades</span>` : `<span class="num"${good ? "" : ` style="color:var(--bad);font-weight:600"`}>${dl(s)}${good ? "" : " · falls apart"}</span>`}</td></tr>`;
    },
    head = t => `<tr><th colspan="6" style="padding-top:16px;text-align:left">${t}</th></tr>`,
    sorted = [...base].sort((a, b) => a.t - b.t),
    mid = sorted.length > 1 ? sorted[Math.floor(sorted.length / 2)].t : null,
    stk = [["minRun", "Run-up at least (%)", false], ["minAge", "Listed at least (years)", true], ["minPx", "Price at least", false]].flatMap(([k, l, whole]) => (+K[k] > 0 ? [-1, 1].map(s => [l, +K[k], num(+K[k] + s * invFxOvStep(+K[k], whole)), k]) : [])),
    body =
      row("The strategy as it is", B, { ref: true }) +
      // a few big winners can carry the whole average: the same trades without the best five
      (base.length > 5 ? head("Big winners: does the result rest on a few trades?") + row("Without the 5 best trades", sum([...base].sort((x, y) => y.pl - x.pl).slice(5))) : "") +
      (mid != null ? head("Time: the trades split in two halves") + row(`Before ${invFxDay(mid)}`, sum(sorted.filter(e => e.t < mid))) + row(`From ${invFxDay(mid)}`, sum(sorted.filter(e => e.t >= mid))) : "") +
      (job.mk.length > 1 ? head("Markets: each on its own") + job.mk.map(m => row(INV_MKT[m] || m, sum(base.filter(e => e.mk.includes(m))))).join("") : "") +
      (stk.length ? head("Stock filters: one step down and up") + stk.map(([l, from, to, k]) => row(l, sum(job.rows[0].filter(e => ok(e, { ...K, [k]: to }))), { ch: `${num(from)} → ${to}` })).join("") : "") +
      (job.vars.length > 1 ? head("Strategy numbers: one step down and up, one at a time") + job.vars.slice(1).map((q, i) => row(q.l, sum(job.rows[i + 1].filter(e => ok(e))), { ch: `${num(q.from)} → ${num(q.to)}` })).join("") : ""),
    said = checks.filter(x => x != null),
    bad = said.filter(x => !x).length;
  return `<p class="hint">${B.n < FEW ? `Only ${B.n} trades in this period: too few to judge. Take a longer period or more markets.` : !said.length ? "Nothing to compare with: no version has enough trades." : `${said.length - bad} of ${said.length} checks hold${bad ? `, ${bad} fall apart` : ""}. A check holds when at least half of the original average per trade is left. An edge loses a little when a number moves; a fitted strategy falls apart.`} Run ${invFxDay(job.at)} on ${job.total} tickers.</p><div style="max-height:70vh;overflow:auto"><table class="trades strades"><thead><tr><th>Check</th><th>Changed</th><th class="r">Trades</th><th class="r">Won</th><th class="r">Average</th><th title="The average per trade against the original one">Against the original</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
// the test's panel, under the Backtest
function invFxOvHtml() {
  const S = labSel.inv,
    mine = invFxOv && invFxOv.name === (S.cur || "") ? invFxOv : null,
    run = mine && mine.run ? mine : null,
    r = mine && mine.rows && !run ? mine : null,
    old = r && (r.key !== invFxOvKey() || r.mk.join() !== invFxMk().join()),
    busy = (invFxBt && invFxBt.run) || (invFxScan && invFxScan.run),
    n = run ? 0 : invFxOvVars().length;
  return `<div class="panel" id="invFxOvBox"><span class="eyebrow">Robustness</span><h2>Overfitting test</h2><p class="hint" style="margin:0 0 12px">Every number of the strategy moved one step down and one step up, one at a time, and the trades split by time and by market. Uses the markets, period and stock filters set above.</p>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">${run ? `<button type="button" class="btn small ghost" id="invFxOvStop">Stop</button><span class="hint" style="margin:0" id="invFxOvN">${invFxOvSaid(run)}</span>` : `<button type="button" class="btn small" id="invFxOvGo"${busy || S.noSetup ? " disabled" : ""} title="Reads every ticker of the ticked markets with ${n} versions of the strategy. About as long as one backtest: the versions share most of the work">${r ? "Run test again" : "Run test"}</button><span class="hint" style="margin:0">${S.noSetup ? "Tick Setup to test trades" : busy ? "A run is going on" : old ? "The strategy or the markets changed since this test" : !r ? `${n} versions of the strategy` : ""}</span>`}${mine && mine.err ? `<span class="hint" style="margin:0;color:var(--bad)">${esc(mine.err)}</span>` : ""}</div>${r ? invFxOvBody(r) : ""}</div>`;
}
function invFxOvBind(v) {
  if (v.querySelector("#invFxOvGo")) v.querySelector("#invFxOvGo").onclick = () => invFxOvRun();
  if (v.querySelector("#invFxOvStop")) v.querySelector("#invFxOvStop").onclick = () => ((invFxOv = null), invRender());
}
const invFxPct = v => (v == null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`),
  invFxMkCtl = (mk, off) => `<div class="segs" role="group" aria-label="Markets">${Object.entries(INV_MKT).map(([k, l]) => `<label class="seg"><input type="checkbox" name="invFxMk" value="${k}" ${mk.includes(k) ? "checked" : ""} ${off ? "disabled" : ""}/><span>${l}</span></label>`).join("")}</div>`,
  invFxHead = t => `<h2 style="margin:0 0 14px;font-family:var(--display);font-stretch:85%;font-weight:600;font-size:16px">${t}</h2>`;
FX_MARKETS.inv.bt = {
  renamed(a, b) {
    const L = labSel.inv.bts;
    if (L && L[a]) (L[b] = L[a]), delete L[a];
  },
  card(q) {
    const r = (labSel.inv.bts || {})[q.name];
    return `<dt>Backtest</dt><dd>${r ? `${r.n} trades · ${r.win == null ? "none closed yet" : `${Math.round(r.win * 100)}% won`} · ${invFxPct(r.avg)} on average <span class="when">${invFxDay(r.at)}${r.key !== fxCanon({ a: q.a, setups: q.setups }) ? " · before the last changes" : ""}</span>` : `<span class="meta">Not run yet</span>`}</dd>`;
  },
  html(v) {
    const S = labSel.inv,
      b = invFxBtSet(),
      mk = invFxMk(),
      mine = invFxBt && invFxBt.name === (S.cur || "") ? invFxBt : null,
      run = mine && mine.run ? mine : null,
      r = mine && mine.rows && !run ? mine : null,
      old = r && (r.key !== fxCanon(fxStWork()) || r.mk.join() !== mk.join()),
      ddOpen = !!v.querySelector("#invFxBtMkts")?.open,
      capIn = (k, ph, w, al, ti) => `<input type="number" name="invFxBtCap" data-k="${k}" min="0" step="any" inputmode="decimal" placeholder="${ph}" value="${esc(String(b[k] ?? ""))}" style="width:${w}" aria-label="${al}" title="${ti}"/>`,
      bar = `<div class="panel"><div class="invrunbar"><div class="f"><span>Markets</span><details class="invdd" id="invFxBtMkts"${ddOpen ? " open" : ""}><summary>${mk.map(k => INV_MKT[k]).join(", ")}</summary><div class="invddp fpopts">${Object.entries(INV_MKT).map(([k, l]) => `<button type="button" class="fpi ${mk.includes(k) ? "on" : ""}" data-invfxbtmk="${k}" aria-pressed="${mk.includes(k)}"${run ? " disabled" : ""}><span class="fpck">${mk.includes(k) ? "✓" : ""}</span><b>${l}</b></button>`).join("")}</div></details></div>
      <div class="f"><span>Period</span><div class="segs" role="radiogroup" aria-label="Period">${INV_BT_SPAN.map(([k, l]) => `<label class="seg"><input type="radio" name="invFxBtSpan" value="${k}" ${b.span === k ? "checked" : ""}/><span>${l}</span></label>`).join("")}</div></div>
      ${b.span === "custom" ? `<div class="f"><span>From</span><input type="date" name="invFxBtFrom" value="${esc(b.from || "")}" aria-label="Period from"/></div><div class="f"><span>Until</span><input type="date" name="invFxBtTo" value="${esc(b.to || "")}" aria-label="Period until"/></div>` : ""}
      <span class="brk"></span>
      <div class="f"><span>Capital</span>${capIn("cap", "5000", "8em", "Capital", "The account the trades are taken with, in the stocks' own currency. Empty: no account (an amount per position still works)")}</div>
      <div class="f"><span>Max per position</span><div class="invpair">${capIn("maxPer", b.unit === "pct" ? "20" : "1000", "7em", "Max per position", "Each entry buys as many whole shares as this allows. Empty: the whole capital. Without a capital: every entry gets this amount")}<select name="invFxBtUnit" aria-label="Max per position in">${[["amt", "amount"], ["pct", "%"]].map(([k, l]) => `<option value="${k}" ${b.unit === k ? "selected" : ""}>${l}</option>`).join("")}</select></div></div>
      <div class="f"><span>May go over by (%)</span>${capIn("over", "0", "8em", "Go over the max per position by, in %", "To buy one share more than the max per position allows, the position may go this much over it. The cash still has to cover it")}</div>
      ${+b.cap > 0 && b.limit ? `<div class="f"><span>Add to the account</span><div class="invpair">${capIn("add", "0", "7em", "Amount added to the account", "Money put into the account at each interval, from the first entry on")}<select name="invFxBtEvery" aria-label="Added every">${INV_BT_EVERY.map(([k, l]) => `<option value="${k}" ${b.every === k ? "selected" : ""}>every ${l}</option>`).join("")}</select></div></div>` : ""}
      ${+b.cap > 0 ? `<div class="f"><span>When the cash is out</span><div class="segs"><label class="seg" title="On: an entry is skipped when the account has no cash left for it. Off: every entry is taken at the size per position"><input type="checkbox" id="invFxBtLimit" ${b.limit ? "checked" : ""}/><span>Skip entries</span></label></div></div>` : ""}<span class="brk"></span>${invFxStkCtl()}</div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:14px">${run ? `<button type="button" class="btn small ghost" id="invFxBtStop">Stop</button><span class="hint" style="margin:0" id="invFxBtN">${invFxBtSaid(run)}</span>` : `<button type="button" class="btn small" id="invFxBtGo" title="Every valid period of every ticker of these markets, traded as the setups say">${r ? "Run again" : "Run backtest"}</button>${old ? `<span class="hint" style="margin:0">The strategy or the markets changed since this run</span>` : !r ? `<span class="hint" style="margin:0">Not run yet in this session</span>` : ""}`}${mine && mine.err ? `<span class="hint" style="margin:0;color:var(--bad)">${esc(mine.err)}</span>` : ""}${fxS.fxA.dir !== 1 ? `<span class="hint" style="margin:0;color:var(--bad)">The account buys shares: only a Long strategy is counted right</span>` : ""}</div></div>`;
    if (!r) return `<div id="invFxBtRes" style="display:grid;gap:20px;min-width:0">${bar}${run ? "" : invFxOvHtml()}</div>`;
    const { es, sim, list: all } = invFxBtView(r),
      rs = sim ? sim.taken : es,
      dash = !es.length ? `<div class="panel"><p class="hint" style="margin:0">No trade in this period.</p></div>` : !rs.length ? `<div class="panel"><p class="hint" style="margin:0">No position could be taken: the capital or the max per position doesn't buy one share.</p></div>` : invBtDash(rs, invFxPl, sim, { exits: true, kindL: k => k }),
      pct = x => `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}%`,
      col = x => (x > 0 ? "var(--good)" : x < 0 ? "var(--bad)" : "inherit"),
      riskOf = e => (e.sl != null && e.sl < e.px ? 1 - e.sl / e.px : 0),
      gainOf = e => (f => (f > 0 ? e.tps.reduce((m, g) => m + g.f * (g.px / e.px - 1), 0) / f : 0))((e.tps || []).reduce((m, g) => m + g.f, 0)),
      SORT = { t: e => e.t, tk: e => e.tk, kind: e => e.kind, res: invFxPl, pnl: e => (e.skip ? null : e.sh * (e.out - e.px)), px: e => e.px, risk: e => riskOf(e) || null, gain: e => gainOf(e) || null, ratio: e => (riskOf(e) > 0 && gainOf(e) > 0 ? gainOf(e) / riskOf(e) : null), held: e => (e.xt ?? Date.now()) - e.t },
      so = invFxBtSort,
      sv = SORT[so.k] || SORT.t,
      th = (k, l, rt) => `<th${rt ? ` class="r"` : ""} data-fxbtsort="${k}" tabindex="0" role="button" style="cursor:pointer" aria-sort="${so.k === k ? (so.d < 0 ? "descending" : "ascending") : "none"}">${l}${so.k === k ? (so.d < 0 ? " ▾" : " ▴") : ""}</th>`,
      SKIP = { held: "already held", full: "max positions", cash: "no cash", small: "max per position under one share" },
      MAX = 400,
      list = (r.shown = all
        .map(e => [e, sv(e)])
        .sort((x, y) => (x[1] == null) - (y[1] == null) || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) * so.d || y[0].t - x[0].t)
        .map(x => x[0]));
    // entries per year (user, 2026-12-12): every entry the strategy found, and how many of them the account took
    const yrs = (() => {
      const m = new Map(),
        Y = e => new Date(e.t).getUTCFullYear();
      for (const e of all) (q => (q.n++, e.skip || q.took++))(m.get(Y(e)) || m.set(Y(e), { n: 0, took: 0 }).get(Y(e)));
      if (!m.size) return "";
      const out = [];
      for (let y = Math.min(...m.keys()); y <= Math.max(...m.keys()); y++) (q => out.push({ v: q.n, x: String(y), tip: `${y} · ${q.n} entr${q.n === 1 ? "y" : "ies"}${sim ? ` · ${q.took} taken, ${q.n - q.took} skipped` : ""}` }))(m.get(y) || { n: 0, took: 0 });
      return `<div class="panel"><span class="eyebrow">Activity</span><h2>Entries per year</h2><p class="hint" style="margin:0">Every entry the strategy found in a year${sim ? ", taken or skipped" : ""}. A year with few of them leaves the money in cash.</p>${barChart(out, { label: "Entries per year", fmt: v => v })}</div>`;
    })();
    return `<div id="invFxBtRes" style="display:grid;gap:20px;min-width:0">${bar}${dash}${yrs}${
      es.length
        ? `<div class="panel"><h2>Trades</h2><p class="hint">${es.length} trades on ${new Set(es.map(e => e.tk)).size} of ${r.total} tickers · run ${invFxDay(r.at)}</p><style>#invFxBtRes .strades th.r,#invFxBtRes .strades td.r{padding-left:14px}#invFxBtRes .strades td,#invFxBtRes .strades th{white-space:nowrap}</style><div style="max-height:60vh;overflow:auto"><table class="trades strades"><thead><tr>${th("t", "Date")}${th("tk", "Ticker")}${th("kind", "Setup")}${th("res", "Result")}${sim ? th("pnl", "P&amp;L", 1) : ""}${th("px", "Entry", 1)}${th("risk", "−% pot", 1)}${th("gain", "+% pot", 1)}${th("ratio", "Ratio", 1)}<th>Exits</th>${th("held", "Held", 1)}</tr></thead><tbody>${list
            .slice(0, MAX)
            .map((e, i) => {
              const x = invFxPl(e),
                oc = e.xt == null ? "open" : e.why === "be" && !e.parts ? "be" : x > 0 ? "win" : x < 0 ? "loss" : "be",
                risk = riskOf(e),
                gain = gainOf(e),
                exits = [e.parts ? `${e.parts.length} TP` : "", e.why === "stop" ? "stop" : e.why === "trail" ? "trail" : e.why === "be" ? "BE" : e.xt == null && e.parts ? "open" : ""].filter(Boolean).join(" · "),
                days = Math.round(((e.xt ?? Date.now()) - e.t) / 864e5);
              return `<tr class="clickrow" data-fxbt="${i}" tabindex="0" title="Open trade"${e.skip ? ` style="opacity:.45"` : ""}><td class="num c-date">${invFxDay(e.t)}</td><td class="c-pair" title="${esc(e.name || "")}">${esc(e.tk)}</td><td class="c-concept">${esc(e.kind)}${e.scale ? " · scale in" : ""}</td><td class="c-res"><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}<b class="num">${pct(x)}</b></span></td>${sim ? `<td class="r num" style="color:${e.skip ? "inherit" : col(x)}">${e.skip ? `<span title="Not taken: ${SKIP[e.skip]}">skipped</span>` : `${e.out > e.px ? "+" : ""}${invMoney(e.sh * (e.out - e.px))}`}</td>` : ""}<td class="r num">${e.px.toFixed(2)}</td><td class="r num neg">${risk > 0 ? `−${(risk * 100).toFixed(1)}%` : "—"}</td><td class="r num pos">${gain > 0 ? `+${(gain * 100).toFixed(1)}%` : "—"}</td><td class="r num">${risk > 0 && gain > 0 ? `1:${(gain / risk).toFixed(1)}` : "—"}</td><td>${exits || "—"}</td><td class="r num">${days}d</td></tr>`;
            })
            .join("")}</tbody></table></div>${list.length > MAX ? `<p class="hint">The first ${MAX} of ${list.length}.</p>` : ""}</div>`
        : ""
    }${invFxOvHtml()}</div>`;
  },
  bind(v) {
    const S = labSel.inv,
      b = invFxBtSet(),
      keep = () => {
        const y = scrollY;
        labSave(), invRender(), scrollTo(0, y);
      };
    if (!v.querySelector("#invFxBtRes")) return;
    invFxStkBind(v);
    invFxOvBind(v);
    if (v.querySelector(".invcurve")) requestAnimationFrame(invFitCurve);
    if (v.querySelector("#invFxBtGo")) v.querySelector("#invFxBtGo").onclick = () => invFxBtRun();
    if (v.querySelector("#invFxBtStop")) v.querySelector("#invFxBtStop").onclick = () => ((invFxBt = null), invRender());
    v.querySelectorAll("[data-invfxbtmk]").forEach(x => (x.onclick = () => {
      const k = x.dataset.invfxbtmk,
        mk = invFxMk(),
        on = mk.includes(k);
      if (on && mk.length === 1) return; // the last market ticked stays ticked
      S.scanMk = Object.keys(INV_MKT).filter(m => (m === k ? !on : mk.includes(m)));
      keep();
      if (v.querySelector("#invFxBtMkts")) v.querySelector("#invFxBtMkts").open = true; // still picking
    }));
    v.querySelectorAll('input[name="invFxBtCap"]').forEach(i => (i.onchange = () => ((b[i.dataset.k] = i.value), keep())));
    v.querySelectorAll('input[name="invFxBtSpan"]').forEach(i => (i.onchange = () => ((b.span = i.value), keep())));
    for (const [n, k] of [["Unit", "unit"], ["Every", "every"], ["From", "from"], ["To", "to"]]) {
      const i = v.querySelector(`[name="invFxBt${n}"]`);
      if (i) i.onchange = () => ((b[k] = i.value), keep());
    }
    if (v.querySelector("#invFxBtLimit")) v.querySelector("#invFxBtLimit").onchange = e => ((b.limit = e.target.checked), keep());
    v.querySelectorAll("[data-fxbtsort]").forEach(h => {
      const k = h.dataset.fxbtsort,
        go = () => ((invFxBtSort = { k, d: invFxBtSort.k === k ? -invFxBtSort.d : k === "tk" || k === "kind" ? 1 : -1 }), keep());
      h.onclick = go;
      h.onkeydown = ev => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), go());
    });
    // a trade's row: the trade in a sheet, with its chart
    v.querySelectorAll("[data-fxbt]").forEach(tr => {
      tr.onclick = () => invFxBtPop(invFxBt.shown.slice(0, 400), +tr.dataset.fxbt);
      tr.onkeydown = e => void (e.key === "Enter" && tr.onclick());
    });
  },
};
// one trade of the Backtest in a sheet (user, 2026-12-11: "let me also open trades in the backtest like this", the old
// Lab's): History's own chart on the trade's period (fxHost: the chart draws in the sheet), the trade and its exits.
// The Lab's ticker, period and candles come back when it closes
let invFxPopAt = null, // { list, i }
  invFxPopKeep = null;
function invFxBtPop(list, i) {
  document.querySelector("#invFxPop")?.remove();
  document.removeEventListener("keydown", invFxPopKey);
  const S = labSel.inv,
    e = list && list[i];
  fxHost = null;
  if (!e) {
    if (invFxPopKeep) (S.fxPair = invFxPopKeep.pair), (S.fxPer = invFxPopKeep.per), (S.fxTf = invFxPopKeep.tf), (fxView = invFxPopKeep.view), (invFxPopKeep = null), labSave();
    return void (invFxPopAt = null);
  }
  invFxPopKeep ||= { pair: S.fxPair, per: S.fxPer, tf: S.fxTf, view: fxView };
  invFxPopAt = { list, i };
  const f2 = v => labFmt(v, v < 2 ? 4 : 2),
    pc = v => `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`,
    rel = v => pc(v / e.px - 1),
    pl = invFxPl(e),
    oc = e.xt == null ? "open" : e.why === "be" && !e.parts ? "be" : pl > 0 ? "win" : pl < 0 ? "loss" : "be",
    ro = (l, v) => `<label class="f"><span>${l}</span><input type="text" readonly value="${esc(String(v))}"></label>`,
    shN = f => Math.round((e.sh || 0) * f),
    exits = [...(e.parts || []).map(q => [q.f, q.px, q.t, "Target"]), ...(e.why === "stop" || e.why === "be" || e.why === "trail" ? [[e.rem ?? 1, e.xp, e.xt, e.why === "be" ? "Break even" : e.why === "trail" ? "Trailing stop" : "Stop loss"]] : [])],
    left = e.xt == null ? (e.rem ?? 1) : 0,
    // still open: the exits it has yet to sell at, after the ones sold
    plan = (() => {
      if (!left) return [];
      const tps = e.tps || [],
        done = (e.parts || []).length;
      let cum = tps.slice(0, done).reduce((m, g) => m + g.f, 0);
      return tps.slice(done).map(g => {
        const n = shN(cum + g.f) - shN(cum);
        cum += g.f;
        return [e.sh ? n / e.sh : g.f, g.px, null, "Target"];
      });
    })(),
    exRow = ([f, px, t, how]) => `<div class="exrow" style="grid-template-columns:${e.sh ? "90px " : ""}110px 130px 150px minmax(0,1fr);grid-template-areas:'${e.sh ? "s " : ""}a b c d'">${e.sh ? `<label style="grid-area:s"><span>Shares ${t == null ? "to sell" : "sold"}</span><input type="text" readonly value="${shN(f)}"></label>` : ""}<label style="grid-area:a"><span>% of position</span><input type="text" readonly value="${+(f * 100).toFixed(1)}"></label><label style="grid-area:b"><span>Price</span><input type="text" readonly value="${f2(px)} (${rel(px)})"></label><label style="grid-area:c"><span>Date</span><input type="text" readonly value="${t == null ? "Not yet" : invFxDay(t)}"></label><label style="grid-area:d"><span>Exit</span><input type="text" readonly value="${how}"></label></div>`,
    SKIP = { held: "already held", full: "max positions", cash: "no cash", small: "max per position under one share" },
    el = document.createElement("div");
  el.className = "sheet";
  el.id = "invFxPop";
  el.innerHTML = `<div class="scrim" data-x></div><div class="sheet-inner" role="dialog" aria-modal="true" aria-labelledby="invFxPopT" tabindex="-1" style="width:min(100%,1040px)">
    <form onsubmit="return false" autocomplete="off">
      <div class="formhead"><span class="chip">Backtest</span><h3 id="invFxPopT">${esc(e.tk)}</h3><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}<b class="num">${pc(pl)}</b></span>
        <span class="row" style="gap:6px;align-items:center"><button type="button" class="btn small ghost" data-step="-1" ${i <= 0 ? "disabled" : ""}>‹ Prev</button><small class="hint" style="margin:0">${i + 1} / ${list.length}</small><button type="button" class="btn small ghost" data-step="1" ${i >= list.length - 1 ? "disabled" : ""}>Next ›</button></span>
        <span class="fhr"><button type="button" class="btn small ghost" data-hist>Open in History</button> <button type="button" class="btn small ghost closex" data-x>Close</button></span></div>
      <fieldset><legend>Chart</legend>
        <div style="margin-bottom:8px;display:flex;align-items:center;gap:6px"><div class="segs" role="radiogroup" aria-label="Candles" id="invFxPopTfs"></div><small id="fxInfo" class="hint num" style="margin:0 0 0 10px">Scroll to zoom · drag to move · double-click to reset</small></div>
        <div id="fxChartBox" style="touch-action:none;cursor:crosshair;user-select:none"></div></fieldset>
      <fieldset><legend>Trade</legend><div class="fields">
        ${ro("Entry", invFxDay(e.t))}${ro("Setup", `${e.kind}${e.scale ? " · scale in" : ""}`)}${ro("Entry price", f2(e.px))}${ro("Initial stop", e.sl == null ? "None" : `${f2(e.sl)} (${rel(e.sl)})`)}
        ${e.sh != null ? ro("Shares bought", e.skip ? `Not taken (${SKIP[e.skip]})` : `${e.sh} · ${invMoney(e.cost)}`) : ""}${e.sh ? ro("P&L", `${e.out > e.px ? "+" : ""}${invMoney(e.sh * (e.out - e.px))}`) : ""}
      </div></fieldset>
      ${
        exits.length || plan.length
          ? `<fieldset><legend>Exits</legend>${exits.map(exRow).join("")}
        ${left > 0 ? `<p class="hint" style="margin:8px 0 0">${e.sh ? `${shN(left)} shares (${+(left * 100).toFixed(1)}%)` : `${+(left * 100).toFixed(1)}%`} still open, at ${f2(e.now)} now (${rel(e.now)}).${plan.length ? " The plan for them:" : ""}</p>` : ""}
        ${plan.map(exRow).join("")}</fieldset>`
          : ""
      }
      <div style="height:20px"></div>
    </form></div>`;
  document.body.appendChild(el);
  el.querySelectorAll("[data-x]").forEach(b => (b.onclick = () => invFxBtPop()));
  el.querySelectorAll("[data-step]").forEach(b => (b.onclick = () => invFxBtPop(list, i + +b.dataset.step)));
  el.querySelector("[data-hist]").onclick = () => {
    invFxPopKeep = null;
    invFxBtPop();
    (S.fxPair = e.tk), (S.fxPer = e.key), (S.fxTab = "ticker"), (fxView = null);
    labSave(), invRender(), document.querySelector("#view-invlab nav.invnav")?.scrollIntoView();
  };
  // the chart: the stock as the Backtest read it, on the trade's period
  let d = fxData[e.tk];
  const r = invData[e.tk],
    box = el.querySelector("#fxChartBox");
  if (!(d && d.bars) && r && r.wk) (d = fxData[e.tk] = { open: {} }), (d.bars = invFxBars(r.wk, r.mo, d.open)), fxOrder(d.bars, "W");
  if (!(d && d.bars)) box.innerHTML = `<p class="hint">No candles.</p>`;
  else {
    (S.fxPair = e.tk), (S.fxPer = e.key), (S.fxTf = "W"), (fxView = null);
    const draw = () => {
      if (invFxPopAt?.list !== list || invFxPopAt.i !== i) return;
      if (!fxValid(d)) return void setTimeout(draw, 60); // a lookback is being read
      fxHost = el;
      el.querySelector("#invFxPopTfs").innerHTML = FX_TF.map(([k, , s]) => `<label class="seg"><input type="radio" name="invFxPopTf" value="${k}" ${fxTfNow(d) === k ? "checked" : ""}><span>${s}</span></label>`).join("");
      el.querySelectorAll('input[name="invFxPopTf"]').forEach(x => (x.onchange = () => ((S.fxTf = x.value), (fxView = null), draw())));
      (box.innerHTML = fxPlot(d)), fxPlotBind(d);
    };
    draw();
  }
  document.addEventListener("keydown", invFxPopKey);
  el.querySelector(".sheet-inner").focus();
}
// Esc closes; the arrows step as Prev / Next do
function invFxPopKey(ev) {
  const p = invFxPopAt;
  if (!p) return;
  if (ev.key === "Escape") invFxBtPop();
  else if ((ev.key === "ArrowLeft" || ev.key === "ArrowRight") && !/^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) {
    const j = p.i + (ev.key === "ArrowLeft" ? -1 : 1);
    if (j >= 0 && j < p.list.length) invFxBtPop(p.list, j);
  }
}
FX_MARKETS.inv.scan = {
  // a strategy's last scan: null without one. stale: what is given (a: { a, setups }) differs from what was scanned
  last: name => (labSel.inv.scans || {})[name || ""] || null,
  renamed(a, b) {
    const L = labSel.inv.scans;
    if (L && L[a]) (L[b] = L[a]), delete L[a];
  },
  // on a strategy's card: its tickers valid at the last scan, a chip opens the strategy on that stock
  card(q) {
    const r = this.last(q.name);
    if (!r) return `<dt>Valid now</dt><dd><span class="meta">Not scanned yet</span></dd>`;
    const MAX = 30,
      old = r.key !== fxCanon({ a: q.a, setups: q.setups }),
      rows = invFxScanRows(r);
    return `<dt>Valid now</dt><dd><b>${rows.length}</b> of ${r.total} in ${esc(r.mk.map(k => INV_MKT[k]).join(", "))} <span class="when">${invFxDay(r.at)}${old ? " · before the last changes" : ""}</span>${rows.length ? `<div class="invtks" style="margin-top:6px">${rows.slice(0, MAX).map(x => `<button type="button" class="invtk" data-tk="${esc(x.t)}"${x.marks ? ` style="opacity:.5;text-decoration:line-through"` : ""} title="${esc(x.n || "")} · valid since ${invFxDay(x.from)}${x.marks ? ` · ${esc(x.marks.map(m => m.text).join(" · "))}` : ""}">${esc(x.t)}</button>`).join("")}${rows.length > MAX ? `<span class="meta">+${rows.length - MAX} more</span>` : ""}</div>` : ""}</dd>`;
  },
  html(v) {
    const S = labSel.inv,
      run = invFxScan && invFxScan.run ? invFxScan : null,
      r = run || this.last(S.cur),
      mk = invFxMk(),
      old = r && !run && r.key !== fxCanon(fxStWork()),
      rows = r ? invFxScanRows(r) : [],
      f = p => labFmt(p, p < 2 ? 4 : 2),
      nMark = rows.filter(x => x.marks).length,
      // lists (user, 2026-12-13: "put them in lists and show the reason cleanly"): the ones with nothing against them
      // first, then a list per reason (a row with two: under its first, both in Reason)
      LISTS = [["", "Valid now", ""], ["room", "Room tapped", "the candle still open reached the room level"], ["low", "Too little potential", "under the setup's minimum"], ["tight", "Stop too close", "under the setup's minimum"], ["stop", "Stopped out", "the stop was touched after the fill"]],
      ent = x => (x.et != null ? `Filled ${invFxDay(x.et)} at ${f(x.px)}` : x.lvl != null ? `Limit at ${f(x.lvl)} <span class="hint" style="margin:0">${((x.lvl / x.close - 1) * 100).toFixed(1)}%</span>` : `<span class="hint" style="margin:0">${x.mkt ? "–" : "No level"}</span>`);
    return `<div class="panel">${invFxHead("Screener")}
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${invFxMkCtl(mk, !!run)}${run ? `<button type="button" class="btn small ghost" id="invFxScanStop">Stop</button><span class="hint" style="margin:0" id="invFxScanN">${invFxScanSaid(run)}</span>` : `<button type="button" class="btn small" id="invFxScanGo" title="Read every ticker of the ticked markets with the analysis and setups on screen. It takes a while">Scan</button>${r ? `<span class="hint" style="margin:0">${rows.length} of ${r.total} valid now${nMark ? `, <b style="color:var(--bad)">${nMark} marked</b>` : ""}${rows.length < r.rows.length ? ` (${r.rows.length - rows.length} left out by the stock filter)` : ""}, scanned ${invFxDay(r.at)}${old ? ". The strategy has changed since: scan again" : ""}</span>` : ""}`}${invFxScan && invFxScan.err ? `<span class="hint" style="margin:0;color:var(--bad)">${esc(invFxScan.err)}</span>` : ""}</div>
      <div class="invrunbar" style="margin-top:12px">${invFxStkCtl()}</div>
      ${r && rows.length ? `<div style="margin-top:12px;max-height:45vh;overflow:auto"><table class="invtab"><thead><tr><th>Ticker</th><th>Name</th><th>Valid from</th><th>On</th><th>Entry</th><th>Close</th>${nMark ? "<th>Reason</th>" : ""}</tr></thead>${LISTS.map(([k, l, why]) => [k, l, why, rows.filter(x => (x.marks ? x.marks[0].k : "") === k)]).filter(q => q[3].length).map(([k, l, why, L], n) => `<tbody>${nMark ? `<tr><td colspan="7" style="padding-top:${n ? 18 : 6}px;border-bottom:1px solid var(--line, currentColor)"><b${k ? ` style="color:var(--bad)"` : ""}>${l}</b> <span class="hint" style="margin:0">${L.length}${why ? ` · ${why}` : ""}</span></td></tr>` : ""}${L.map(x => `<tr class="clickrow${S.scanPick && x.t === S.fxPair ? " sel" : ""}" data-fxscan="${esc(x.t)}" tabindex="0"><td><b>${esc(x.t)}</b></td><td class="c-name" title="${esc(x.n || "")}">${esc(x.n || "")}</td><td class="num">${invFxDay(x.from)}</td><td>${esc(x.on)}</td><td class="num">${ent(x)}${x.su ? `<br><span class="hint" style="margin:0">${esc(x.su)}</span>` : ""}</td><td class="num">${f(x.close)}</td>${nMark ? `<td style="white-space:nowrap">${(x.marks || []).map(m => esc(m.text)).join("<br>")}</td>` : ""}</tr>`).join("")}</tbody>`).join("")}</table></div>` : r && !run ? `<p class="hint" style="margin:12px 0 0">No ticker valid now.</p>` : ""}</div>`;
  },
  // a stock picked from a scan: it opens on its period valid now
  open(t) {
    const S = labSel.inv;
    (S.fxPair = t), (S.fxPer = null), (S.perNow = true), (S.scanPick = true), (S.fxTab = "scan"), (fxView = null);
  },
  bind(v) {
    const S = labSel.inv;
    if (!v.querySelector("#invFxBtRes")) invFxStkBind(v);
    v.querySelectorAll('input[name="invFxMk"]').forEach(i => (i.onchange = () => ((S.scanMk = [...v.querySelectorAll('input[name="invFxMk"]:checked')].map(x => x.value)), labSave(), invRender())));
    if (v.querySelector("#invFxScanGo")) v.querySelector("#invFxScanGo").onclick = () => invFxScanRun();
    if (v.querySelector("#invFxScanStop")) v.querySelector("#invFxScanStop").onclick = () => ((invFxScan = null), invRender());
    v.querySelectorAll("[data-fxscan]").forEach(tr => {
      // the picked one again: its chart goes
      tr.onclick = () => (S.scanPick && S.fxPair === tr.dataset.fxscan ? (S.scanPick = false) : this.open(tr.dataset.fxscan), labSave(), invRender());
      tr.onkeydown = e => void (e.key === "Enter" && tr.onclick());
    });
  },
};
// a stock opened from a scan: once its candles are there, its period valid now is the picked one
const invRenderVer = invRender;
invRender = function () {
  const S = labSel.inv;
  if (labSel.invNew && S && S.perNow && fxStHomeOf.inv === false) {
    const d = FX_MARKETS.inv.data[S.fxPair];
    if (d && d.bars) {
      fxUse("inv");
      const ps = fxValid(d);
      if (ps) (S.fxPer = (ps.find(p => p.to === Infinity) || {}).key || null), (fxView = null), delete S.perNow;
    }
  }
  invRenderVer();
};
