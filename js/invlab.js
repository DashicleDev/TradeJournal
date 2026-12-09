/* Invest Lab (flask toggle with Invest selected, feat "lab"): Phase A on one stock (phasea.js), with the weekly chart.
   Candles come from the stocks function (Yahoo, cached in lab-candles). */
let invSel = { t: "ADP", six: "outer", win: -1, phase: "A" };
try {
  Object.assign(invSel, JSON.parse(localStorage.getItem("tj-invlab") || "{}"), { win: -1 });
} catch {}
// 6M BM variants: the ones checked count as FS OR 100
if (!Array.isArray(invSel.sixLvl)) invSel.sixLvl = invSel.sixLvl ? [invSel.sixLvl] : [];
// 3M BM (user, 2026-12-08): the same filter on the 3-monthly candles, with its own FS / 100 variants
invSel.q3BM = !!invSel.q3BM;
if (!Array.isArray(invSel.q3Lvl)) invSel.q3Lvl = [];
// market structure filters per timeframe: { "12M" | "6M" | "3M" | "M" | "W": 1 bullish, -1 bearish, 0 / missing any }
if (!invSel.ms || typeof invSel.ms !== "object") invSel.ms = {};
const INV_MS_TF = [["12M", "12 Monthly"], ["6M", "6 Monthly"], ["3M", "3 Monthly"], ["M", "Monthly"], ["W", "Weekly"]];
const invMsOn = () => INV_MS_TF.some(([tf]) => invSel.ms[tf]);
// room filters (3M, M): { "3M": true, ... } and how many legs back each looks (1-12)
if (!invSel.room || typeof invSel.room !== "object") invSel.room = {};
if (!invSel.legs || typeof invSel.legs !== "object") invSel.legs = {};
const INV_ROOM_TF = ["3M", "M"],
  invLegs = tf => Math.min(12, Math.max(1, Math.round(invSel.legs[tf]) || 4)),
  invRoomOn = () => INV_ROOM_TF.some(tf => invSel.room[tf]);
// weekly pattern filter: ["BM", "IHS"], either one live
if (!Array.isArray(invSel.wPat)) invSel.wPat = [];
invSel.wFirst = !!invSel.wFirst; // weekly pattern: only the first one after the lowest point
invSel.wMax = Math.max(0, Math.round(+invSel.wMax) || 0) || ""; // weekly pattern: the most weeks it may span ("" = any)
const invWMax = () => +invSel.wMax || 0;
// weekly IHS options (user, 2026-12-07), as the Patterns indicator's: kinks as shoulders, their pace limit (x the weeks
// from the kink to the head, "" = none), and pullback IHSs (head body under the shoulder's, wick not)
invSel.ihs = { kinks: true, kinkPace: 1, pullbacks: false, ...(invSel.ihs && typeof invSel.ihs === "object" ? invSel.ihs : {}) };
// max weeks (user, 2026-12-09, as the Forex Lab's 4H max size): a BM from L1 to the week it appears (wMax), an IHS
// from its head to the week of its first break (ihs.max; a strategy saved before has none: the BM's)
const invIhsMax = () => Math.max(0, Math.round(+(invSel.ihs.max ?? invSel.wMax)) || 0),
  invIhsLive = () => Math.max(0, Math.round(+invSel.ihs.live) || 0), // the weeks an IHS counts for after its first break (0 = until it ends)
  invWMaxes = () => ({ BM: invWMax(), IHS: invIhsMax(), IHSlive: invIhsLive() }),
  invRevOpts = () => ({ kinks: !!invSel.ihs.kinks, kinkPace: +invSel.ihs.kinkPace || 0, pullbacks: !!invSel.ihs.pullbacks }),
  invPatKey = () => `${invWMax()}:${invIhsMax()}:${invIhsLive()}:${JSON.stringify(invRevOpts())}`;
const invData = {}; // ticker -> { wk, mo, name, cur, err, loading, res: { six: PhaseA result } }
// signals grouped per week: [{ t, what: { IHS: ["outer", "inner"], BM: [...] } }]
const invWeeks = hits => {
  const m = new Map();
  for (const s of hits) {
    const g = m.get(s.t) || (m.set(s.t, { t: s.t, what: {} }), m.get(s.t));
    (g.what[s.what] ||= []).push(s.mode);
  }
  return [...m.values()];
};
// strategies (user, 2026-12-07 and -08): the Analysis filters and the trade plan (the Backtest's entry, stop and exits)
// under a name, the same in Backtest, History and Screener. The run itself (period, capital, markets) is no part of it
const INV_SET_KEYS = ["six", "sixBM", "sixLvl", "q3BM", "q3Lvl", "ms", "room", "legs", "wPat", "wFirst", "wMax", "ihs"],
  INV_PLAN_KEYS = ["on", "ord", "trail", "trailAt", "trailBuf", "stop", "slPct", "buf", "trig", "tp", "be", "minRatio", "minUp", "minUpAt", "minRatioAt", "minPx", "minAge", "minRun"]; // of invSel.bt
if (!Array.isArray(invSel.sets)) invSel.sets = [];
const invCopy = v => JSON.parse(JSON.stringify(v ?? null)),
  invSetNow = () => JSON.stringify(INV_SET_KEYS.map(k => invSel[k] ?? null)),
  // sets saved before the IHS options had them: the defaults
  INV_SET_DEF = { ihs: { kinks: true, kinkPace: 1, pullbacks: false }, q3BM: false, q3Lvl: [] },
  invSetOf = f => JSON.stringify(INV_SET_KEYS.map(k => f[k] ?? INV_SET_DEF[k] ?? null)),
  // a saved set's value for one filter (a copy; a set saved before the filter existed: its default)
  invSetVal = (f, k) => invCopy(f[k]) ?? { ms: {}, room: {}, legs: {}, sixLvl: [], wPat: [], ...INV_SET_DEF }[k] ?? null,
  invSetFilters = () => invCopy(Object.fromEntries(INV_SET_KEYS.map(k => [k, invSel[k] ?? null]))),
  invSetPlan = () => invCopy(Object.fromEntries(INV_PLAN_KEYS.map(k => [k, invSel.bt[k] ?? null]))),
  invPlanOf = p => JSON.stringify(INV_PLAN_KEYS.map(k => p?.[k] ?? null)),
  // the filters or the trade plan differ from what the strategy has saved
  invSetEdited = x => invSetOf(x.f) !== invSetNow() || invPlanOf(x.p) !== invPlanOf(invSel.bt),
  invSetLoad = x => (INV_SET_KEYS.forEach(k => (invSel[k] = invSetVal(x.f, k))), INV_PLAN_KEYS.forEach(k => x.p && (k in x.p ? (invSel.bt[k] = invCopy(x.p[k])) : ["ord", "trail", "trailAt", "trailBuf"].includes(k) && (invSel.bt[k] = null))), (invSel.cur = x.name)),
  // something done with a strategy's filters in place of the ones set (a count, a summary), nothing of it kept
  invSetWith = (x, fn) => {
    const keep = INV_SET_KEYS.map(k => invSel[k]),
      plan = invSel.bt;
    INV_SET_KEYS.forEach(k => (invSel[k] = invSetVal(x.f, k)));
    invSel.bt = { ...plan, ...invCopy(x.p || {}) };
    try {
      return fn();
    } finally {
      INV_SET_KEYS.forEach((k, i) => (invSel[k] = keep[i]));
      invSel.bt = plan;
    }
  },
  // the strategy that is open (by its name); -1: none, the settings are Scratch
  invSetCur = () => invSel.sets.findIndex(x => x.name === invSel.cur),
  // a new strategy: the filters and the trade plan as they are under a name, then in use
  invSetSaveAs = name => {
    invSel.sets.push({ name, f: invSetFilters(), p: invSetPlan() });
    invSel.cur = name;
  };
let invHome = true; // the strategies overview is showing
// Scratch has settings of its own (invSel.scratch, kept as they were left), empty at first
const INV_BLANK = { f: { six: "outer", sixBM: false, sixLvl: [], q3BM: false, q3Lvl: [], ms: {}, room: {}, legs: {}, wPat: [], wFirst: false, wMax: "", ihs: { kinks: true, kinkPace: 1, pullbacks: false } }, p: { on: [], ord: null, trail: null, trailAt: null, trailBuf: null, stop: "", slPct: "", buf: "", trig: "touch", tp: [], be: "", minRatio: "", minUp: "", minUpAt: "", minRatioAt: "", minPx: "", minAge: "", minRun: "" } },
  invScratchLoad = x => (invSetLoad(x), (invSel.cur = null));
const invDay = t => (t === Infinity ? "now" : Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "–");
// The strategies follow the account: they are kept in the settings doc too (invSets), so every device has them.
// invSetsDoc: the strategies as the account has them (JSON), null until seen.
let invSetsDoc = null;
// The run (the markets, the Backtest's period and money settings) is no part of a strategy, but follows the account
// too (user, 2026-12-08: the phone showed other figures, it had no capital set): invRun in the settings doc, the last
// change wins. invRunDoc: as the account has it, null until seen.
let invRunDoc = null;
const INV_RUN_KEYS = ["span", "from", "to", "cap", "maxPer", "over", "unit", "limit", "add", "every"], // of invSel.bt
  invRunStr = o => JSON.stringify({ mkts: o.mkts, ...Object.fromEntries(INV_RUN_KEYS.map(k => [k, o[k] ?? null])) }),
  invRunNow = () => invRunStr({ ...invSel.bt, mkts: invSel.mkts });
const invSetsPush = () => {
  if (!ME || !docsReady) return;
  const d = docs.find(x => x.id === "settings"),
    j = JSON.stringify(invSel.sets),
    r = invRunNow(),
    runOk = invRunDoc !== null || (!d?.invRun && +invSel.bt.cap > 0); // not over the account's run before it was taken over here; a device without a capital doesn't start it
  if (j === invSetsDoc && (!runOk || r === invRunDoc)) return;
  invSetsDoc = j;
  if (runOk) invRunDoc = r;
  saveDoc({ ...(d || { id: "settings", kind: "settings" }), invSets: JSON.parse(j), ...(runOk ? { invRun: JSON.parse(r) } : {}) });
};
// at each repaint: the account's strategies replace the ones here when they changed (another device saved them);
// an account without any yet gets the ones made in this browser
function invSetsSync() {
  if (!ME || !docsReady) return;
  const d = docs.find(x => x.id === "settings"),
    j = d?.invSets ? JSON.stringify(d.invSets) : null,
    r = d?.invRun ? invRunStr(d.invRun) : null;
  if (r && r !== invRunDoc) {
    invRunDoc = r;
    if (r !== invRunNow()) {
      const o = JSON.parse(r);
      if (Array.isArray(o.mkts) && o.mkts.some(k => INV_MKT[k])) invSel.mkts = o.mkts.filter(k => INV_MKT[k]);
      for (const k of INV_RUN_KEYS) if (o[k] != null) invSel.bt[k] = o[k];
      invSave();
    }
  }
  if (!j) return void (invSel.sets.length && invSetsPush());
  if (j === invSetsDoc) return;
  invSetsDoc = j;
  if (j === JSON.stringify(invSel.sets)) return;
  // the open strategy follows its new version, unless it has changes of its own here
  const was = invSel.sets[invSetCur()],
    follow = was && !invSetEdited(was);
  invSel.sets = JSON.parse(j);
  if (follow && invSetCur() >= 0) invSetLoad(invSel.sets[invSetCur()]);
  if (invScan?.setHits) invScan.setHits = {};
  invSave();
}
const invSave = () => {
  invSetsPush();
  if (!invHome && invSetCur() < 0) invSel.scratch = { f: invSetFilters(), p: invSetPlan() };
  try {
    localStorage.setItem("tj-invlab", JSON.stringify({ t: invSel.t, six: invSel.six, tf: invSel.tf, phase: invSel.phase, sixBM: invSel.sixBM, sixLvl: invSel.sixLvl, q3BM: invSel.q3BM, q3Lvl: invSel.q3Lvl, view: invSel.view, mkts: invSel.mkts, ms: invSel.ms, room: invSel.room, legs: invSel.legs, wPat: invSel.wPat, wFirst: invSel.wFirst, wMax: invSel.wMax, ihs: invSel.ihs, noGap: invSel.noGap, bt: invSel.bt, sets: invSel.sets, cur: invSel.cur, scratch: invSel.scratch }));
  } catch {}
};
// Another tab saved the Lab's settings: this one takes them over (its own ticker and view aside), so a tab left open
// never writes its old ones back over them (user, 2026-12-09: "it keeps reenabling IHS")
window.addEventListener("storage", e => {
  if (e.key !== "tj-invlab" || !e.newValue) return;
  try {
    // (bt, ihs: merged, so a tab still on older code, which doesn't know the newer settings, can't wipe them)
    const { t, tf, view, bt, ihs, ...o } = JSON.parse(e.newValue);
    Object.assign(invSel, o, { bt: { ...invSel.bt, ...bt }, ihs: { ...invSel.ihs, ...ihs } });
  } catch {
    return;
  }
  if (typeof tab !== "undefined" && tab === "invlab") invRender();
});

// weekly and monthly candles of one ticker from the stocks function
async function invFetch(t) {
  const get = async iv => {
    const { data, error } = await SB.functions.invoke("stocks", { body: { action: "bars", ticker: t, iv } });
    if (error || data?.error) throw new Error(data?.error || error.message);
    return data;
  };
  const [w, m] = await Promise.all([get("1wk"), get("1mo")]);
  const rows = k => k.rows.map(([t, o, h, l, c]) => ({ t, o, h, l, c }));
  return { wk: rows(w), mo: rows(m), name: w.name, cur: w.currency, res: {} };
}
async function invLoad(t) {
  const d = (invData[t] = { loading: true });
  invRender();
  try {
    Object.assign(d, await invFetch(t));
  } catch (e) {
    d.err = String(e.message || e);
  }
  d.loading = false;
  if (tab === "invlab") invRender();
}

// Screener (user, 2026-12-06): the server scans every ticker weekly (Edge Function invscan, Saturdays) and stores the
// periods valid now in inv_scan; this lists the ones that match the filters in Analysis. One market at a time (the
// server refreshes the Nasdaq and Euronext lists every Saturday), loaded once per visit.
// several markets at once: their tickers together (a ticker in two of them once)
const INV_MKT = { SP500: "S&P 500", NYSE500: "NYSE 500", NYSE: "NYSE", NQ500: "Nasdaq 500", NASDAQ: "Nasdaq", EU100: "Euronext 100", EURONEXT: "Euronext" };
invSel.mkts = (Array.isArray(invSel.mkts) ? invSel.mkts : [invSel.mkt]).filter(k => INV_MKT[k]);
if (!invSel.mkts.length) invSel.mkts = ["SP500"];
// the markets a ticker is in, for the Screener's list: an exchange's whole list is left out when its 500 (or 100) is there
const INV_MKT_IN = { NYSE: "NYSE500", NASDAQ: "NQ500", EURONEXT: "EU100" },
  invMktOf = ms => Object.keys(INV_MKT).filter(k => ms.includes(k) && !ms.includes(INV_MKT_IN[k])).map(k => INV_MKT[k]).join(", ");
let invScan = null; // { mkt (the markets, joined), rows, err, loading }
async function invScanLoad() {
  const mkt = invSel.mkts.join();
  invScan = { mkt, loading: true };
  invScanPaint();
  // on localhost: dev/scan.json (scripts/screener_check.mjs, the local code's scan) instead of the live one, if there
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    const f = await fetch("dev/scan.json", { cache: "no-store" }).catch(() => null);
    if (f?.ok) {
      const all = await f.json();
      if (invSel.mkts.join() !== mkt) return;
      invScan = { mkt, local: true, rows: all.filter(r => r.markets.includes("TEST") || r.markets.some(m => invSel.mkts.includes(m))) };
      return invScanPaint();
    }
  }
  // the API returns at most 1000 rows per request
  const rows = [];
  let error = null;
  for (let a = 0; !error; a += 1000) {
    const r = await SB.from("inv_scan").select("ticker, name, markets, close, cur, periods, err, scanned_at").overlaps("markets", invSel.mkts).order("ticker").range(a, a + 999);
    error = r.error;
    rows.push(...(r.data || []));
    if ((r.data || []).length < 1000) break;
  }
  if (invSel.mkts.join() !== mkt) return; // changed the markets while loading
  invScan = error ? { mkt, err: error.message } : { mkt, rows };
  invScanPaint();
}
// the tickers with a period valid now, one each: [{ t, name, close, cur, ps: [{ key, lvl, price, from }] (newest first),
// since (the oldest one's start) }], newest first. FS and 100 both valid: it counts as a 100 (as the journal classes it).
// The MS filters are the widest: on their own they list every ticker whose MS matches (since the newest of their turns);
// the 6M BM narrows that down
function invScanHits() {
  const out = [],
    lvls = invSel.sixLvl;
  if (!invFilterOn()) return out;
  // room now per legs back: periods.room[tf][legs - 1] = since when (ms), null = no room
  const roomFrom = (r, tf) => r.periods?.room?.[tf]?.[invLegs(tf) - 1];
  for (const r of invScan?.rows || []) {
    // the MS now must match every timeframe filtered on (a row scanned before MS was stored has none: left out)
    if (invMsOn() && INV_MS_TF.some(([tf]) => invSel.ms[tf] && r.periods?.ms?.[tf] !== invSel.ms[tf])) continue;
    if (INV_ROOM_TF.some(tf => invSel.room[tf] && roomFrom(r, tf) == null)) continue;
    // weekly pattern: any of the ones ticked live now (since the earliest of those), formed at the zone (its low in the
    // period) and, with room on, its low inside the room now (room lost after its low kills it); first after the low:
    // blk before the period
    const csEnd = Math.max(...INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => roomFrom(r, tf) ?? -Infinity)),
      src = invSel.wPat.length === 2 ? r.periods?.wkAll : r.periods?.wk?.[invSel.wPat[0]],
      wk = (Array.isArray(src) ? src : []).filter(v => v?.low != null && !(v.low < csEnd)),
      wFrom = wk.map(v => v.from),
      wOk = p => wk.some(v => !(v.low < p.from) && !(invSel.wFirst && v.blk >= p.from));
    if (invSel.wPat.length && !wk.length) continue;
    if (!invSel.sixBM && !invSel.q3BM) {
      const since = Math.max(...INV_MS_TF.filter(([tf]) => invSel.ms[tf]).map(([tf]) => r.periods.msFrom?.[tf] ?? -Infinity), ...INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => roomFrom(r, tf)), wFrom.length ? Math.min(...wFrom) : -Infinity);
      out.push({ t: r.ticker, name: r.name, mk: r.markets || [], close: r.close, cur: r.cur, ps: [{ key: "MS", lvl: "MS", price: null, from: since }], since });
      continue;
    }
    // a timeframe's BM periods valid now, for its variants (none: the BM itself)
    const zone = (src, lv, pre) => {
      const ps = (src?.[invSel.six] || []).filter(p => (lv.length ? lv.includes(p.lvl) : p.lvl === "BM")).map(p => ({ ...p, key: `${pre}${p.lvl}@${p.from}` }));
      return ps.some(p => p.lvl === "100") ? ps.filter(p => p.lvl !== "FS") : ps;
    };
    // both on: the 3M periods count, while a 6M one is valid too
    if (invSel.sixBM && invSel.q3BM && !zone(r.periods, lvls, "").length) continue;
    const ps = (invSel.q3BM ? zone(r.periods?.q3, invSel.q3Lvl, "3M ") : zone(r.periods, lvls, "")).filter(p => !invSel.wPat.length || wOk(p)).sort((a, b) => b.from - a.from);
    if (ps.length) out.push({ t: r.ticker, name: r.name, mk: r.markets || [], close: r.close, cur: r.cur, ps, since: ps[ps.length - 1].from });
  }
  return out.sort((a, b) => b.since - a.since);
}
// a strategy's hits without loading it (kept as long as this scan is)
const invSetHits = x => ((invScan.setHits ||= {})[invSetOf(x.f)] ||= invSetWith(x, invScanHits));
// Strategies first (user, 2026-12-08): the Lab opens on an overview of the strategies as cards, each with its tickers
// valid now, what it filters on, its trade plan and its last backtest here; a card opens that strategy's page, where
// its filters, its tickers (Screener), Backtest and History are. Scratch: the same page without a name.
// a strategy's last backtest in this browser: { name: { n, win, avg, at } }
const invBtLast = (() => {
  try {
    return JSON.parse(localStorage.getItem("tj-invbt") || "{}");
  } catch {
    return {};
  }
})();
const invBtLastSave = () => {
  try {
    localStorage.setItem("tj-invbt", JSON.stringify(invBtLast));
  } catch {}
};
const invPct = x => `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
// beside the title: Scratch and New strategy (a button, or the name being typed)
const invNewCard = () =>
  invStratAsk === "new"
    ? `<form class="invhomenew" id="invSetForm"><input type="text" id="invSetIn" placeholder="Strategy name" maxlength="40" autocomplete="off" aria-label="Name for the new strategy" /><button type="submit" class="btn small">Create</button><button type="button" class="btn small ghost" id="invSetNo">Cancel</button></form>`
    : `<button type="button" class="btn small ghost" id="invScratch" title="Try filters and a trade plan without saving them as a strategy. It is kept as you left it">Scratch</button><button type="button" class="btn small" id="invSetNew">+ New strategy</button>`;
function invHomeHtml() {
  const scanned = invScan?.rows && invScan.mkt === invSel.mkts.join(),
    cur = invSetCur(),
    mk = invSel.mkts.map(k => INV_MKT[k]).join(", ");
  return `<div class="invhomehead"><h2>Strategies</h2><span class="hint">${scanned ? `Valid now in ${esc(mk)}${invSel.sets.length > 1 ? " · drag a strategy to reorder" : ""}` : invScan?.err ? "The scan could not be loaded" : "Loading the scan…"}</span><span style="flex:1"></span>${invNewCard()}</div>
  <div class="projects invhome">${invSel.sets
    .map((q, i) => {
      const h = scanned ? invSetHits(q) : null,
        last = invBtLast[q.name],
        plan = invSetWith(q, invBtSumE);
      // its tickers valid now as chips (the dot: the variant, as in the list); a chip opens the strategy on that stock
      const MAX = 30,
        chips = !h
          ? `<span class="meta">…</span>`
          : !h.length
          ? `<span class="meta">No ticker valid now</span>`
          : h.slice(0, MAX).map(r => `<button type="button" class="invtk" data-tk="${esc(r.t)}" data-sper="${esc(r.ps[0].key)}" title="${esc(r.name)} · ${esc(r.ps.map(p => p.lvl).join(", "))} · valid since ${invDay(Math.min(...r.ps.map(p => p.from)))}"><i style="background:${INV_LVL_COL[r.ps[0].lvl] || "var(--muted)"}"></i>${esc(r.t)}</button>`).join("") + (h.length > MAX ? `<span class="meta">+${h.length - MAX} more</span>` : "");
      return `<div class="proj" role="button" tabindex="0" data-invset="${i}" aria-label="Open ${esc(q.name)}"><div class="row spread"><h3>${esc(q.name)}</h3><span class="invcount">${i === cur && invSetEdited(q) ? `<span class="pill warn" title="Changes to this strategy are not saved yet">Edited</span>` : ""}${h ? `<b class="${h.length ? "" : "none"}">${h.length}</b> valid now` : ""}</span></div>
        <div class="invbody"><div class="invtks">${chips}</div>
        <dl class="invfacts"><dt>Filters</dt><dd>${esc(invSetWith(q, invBtSumA)) || "None"}</dd><dt>Trade</dt><dd>${esc(plan)}</dd><dt>Backtest</dt><dd>${last ? `${last.n} entries · ${last.win == null ? "all still open" : `${Math.round(last.win * 100)}% won`} · ${invPct(last.avg)} on average <span class="when">${invDay(last.at)}</span>` : "Not run here yet"}</dd></dl></div></div>`;
    })
    .join("")}</div>${invSel.sets.length ? "" : `<p class="hint">No strategy yet. A strategy is a set of filters and a trade plan under a name: start one with New strategy, or try things out in Scratch first.</p>`}`;
}
// the overview painted and bound; a card opens its strategy on its tickers
function invHomePaint(v) {
  if (invScan?.mkt !== invSel.mkts.join()) invScanLoad();
  v.innerHTML = invHomeHtml();
  const open = () => ((invHome = false), (invSel.view = "scan"), (invScanPick = false), (invView = null), (invScanTop = 0), invSave(), invRender(), scrollTo(0, 0));
  // the order of the strategies: a row moved from a to b (dragged, or Alt + up / down on it)
  let from = -1;
  const after = (e, b) => (r => e.clientY > r.top + r.height / 2)(b.getBoundingClientRect()),
    unmark = () => v.querySelectorAll(".dropbefore, .dropafter").forEach(x => x.classList.remove("dropbefore", "dropafter")),
    move = (a, b) => {
      if (b < 0 || b >= invSel.sets.length || a === b) return;
      invSel.sets.splice(b, 0, invSel.sets.splice(a, 1)[0]);
      invSave(), invRender();
      $("#view-invlab").querySelector(`[data-invset="${b}"]`)?.focus();
    };
  // the strategy that was open keeps its unsaved changes; another one is loaded as saved
  v.querySelectorAll("[data-invset]").forEach(b => {
    b.onclick = e => {
      const x = invSel.sets[+b.dataset.invset],
        tk = e.target.closest("[data-tk]");
      if (invSel.cur !== x.name) invSetLoad(x);
      // a ticker's chip: the strategy opens with that stock picked, as a click on its row does
      if (tk) (invSel.t = tk.dataset.tk), (invSel.per = tk.dataset.sper), (invPerNow = true);
      open();
      if (tk) (invScanPick = true), invRender();
    };
    b.onkeydown = e => {
      if (e.target !== b) return;
      if (e.key === "Enter" || e.key === " ") e.preventDefault(), b.click();
      else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) e.preventDefault(), move(+b.dataset.invset, +b.dataset.invset + (e.key === "ArrowUp" ? -1 : 1));
    };
    // a row is dragged to another place: dropped on a row's upper half it goes before it, on its lower half after
    b.draggable = invSel.sets.length > 1;
    b.ondragstart = e => ((from = +b.dataset.invset), (e.dataTransfer.effectAllowed = "move"), e.dataTransfer.setData("text/plain", b.dataset.invset), b.classList.add("drag"));
    b.ondragend = () => ((from = -1), unmark(), b.classList.remove("drag"));
    b.ondragover = e => {
      if (from < 0) return;
      e.preventDefault();
      unmark();
      b.classList.add(after(e, b) ? "dropafter" : "dropbefore");
    };
    b.ondrop = e => {
      if (from < 0) return;
      e.preventDefault();
      const to = +b.dataset.invset + (after(e, b) ? 1 : 0);
      move(from, from < to ? to - 1 : to);
    };
  });
  if ($("#invScratch")) $("#invScratch").onclick = () => (invScratchLoad(invSel.scratch || INV_BLANK), open());
  if ($("#invSetNew")) $("#invSetNew").onclick = () => ((invStratTyped = null), (invStratAsk = "new"), invRender());
  invNameBind(() => ((invHome = false), (invSel.view = "scan")));
}
// the open strategy's bar: back to the overview, its name, and what can be done with it
function invSetCards() {
  const x = invSel.sets[invSetCur()],
    edited = x && invSetEdited(x),
    back = `<button type="button" class="btn small ghost" id="invBack" title="All strategies">‹ Strategies</button>`;
  return invStratAsk
    ? `<form class="invstratbar" id="invSetForm">${back}<input type="text" id="invSetIn" ${invStratAsk === "name" ? `value="${esc(x.name)}"` : `placeholder="Strategy name"`} maxlength="40" autocomplete="off" aria-label="${invStratAsk === "name" ? "New name for this strategy" : "Name for the new strategy"}" style="width:min(100%,18em)" /><button type="submit" class="btn small">${invStratAsk === "name" ? "Rename" : "Create"}</button><button type="button" class="btn small ghost" id="invSetNo">Cancel</button></form>`
    : `<div class="invstratbar">${back}<b>${x ? esc(x.name) : "Scratch"}</b>${edited ? `<span class="pill warn" title="The filters or the trade plan differ from what this strategy has saved">Edited</span><button type="button" class="btn small" id="invSetKeep">Save changes</button><button type="button" class="btn small ghost" id="invSetUndo">Undo changes</button>` : ""}<span style="flex:1"></span>${x ? `<button type="button" class="btn small ghost" id="invSetName">Rename</button><button type="button" class="btn small ghost" id="invSetGone">Delete</button>` : `<button type="button" class="btn small ghost" id="invScratchClear" title="Empty the filters and the trade plan">Clear</button><button type="button" class="btn small" id="invSetNew">Save as strategy</button>`}</div>`;
}
let invStratTyped = null,
  invStratAsk = null; // a name is being typed: "new" (a new strategy) or "name" (the open one renamed)
// the name typed (Enter or the button; Esc leaves it): a name in use is refused there. made(): a strategy was created
function invNameBind(made) {
  const inp = $("#invSetIn"),
    again = () => (invHome ? invRender() : invStratPaint());
  if (!inp) return void (invStratTyped = null);
  inp.focus();
  // a name being typed survives a repaint (the scan or a ticker loading repaints the whole page)
  invStratTyped ? ((inp.value = invStratTyped.v), inp.setSelectionRange(invStratTyped.a, invStratTyped.b)) : inp.select();
  inp.onkeyup = inp.onclick = () => (invStratTyped = { v: inp.value, a: inp.selectionStart, b: inp.selectionEnd });
  inp.oninput = () => (inp.setCustomValidity(""), inp.onkeyup());
  inp.onkeydown = e => void (e.key === "Escape" && ((invStratAsk = null), again())); // void: a false returned here would cancel the key
  $("#invSetNo").onclick = () => ((invStratAsk = null), again());
  $("#invSetForm").onsubmit = e => {
    e.preventDefault();
    const name = inp.value.trim(),
      mine = invStratAsk === "name" ? invSel.sets[invSetCur()] : null;
    if (!name) return inp.setCustomValidity("Give the strategy a name"), inp.reportValidity();
    if (invSel.sets.some(q => q !== mine && q.name === name)) return inp.setCustomValidity("There is a strategy with this name already"), inp.reportValidity();
    if (mine) {
      if (invBtLast[mine.name]) (invBtLast[name] = invBtLast[mine.name]), delete invBtLast[mine.name], invBtLastSave();
      mine.name = invSel.cur = name;
    } else invSetSaveAs(name), made();
    invStratAsk = null;
    invSave(), invRender();
    // a new strategy: its filters open, to set them
    if (!mine && $("#invFoldA")) ($("#invFoldA").open = true), $("#invFoldA").scrollIntoView({ block: "nearest" });
  };
}
function invStratPaint() {
  const strat = $("#invStrat");
  if (!strat) return;
  strat.innerHTML = invSetCards();
  const curSet = () => invSel.sets[invSetCur()],
    on = (id, fn) => $(id) && ($(id).onclick = fn);
  on("#invBack", () => ((invHome = true), (invStratAsk = null), invRender(), scrollTo(0, 0)));
  on("#invSetNew", () => ((invStratTyped = null), (invStratAsk = "new"), invStratPaint()));
  on("#invSetName", () => ((invStratTyped = null), (invStratAsk = "name"), invStratPaint()));
  on("#invSetKeep", () => (Object.assign(curSet(), { f: invSetFilters(), p: invSetPlan() }), invSave(), invRender()));
  on("#invScratchClear", () => (invScratchLoad(INV_BLANK), (invView = null), invSave(), invRender()));
  on("#invSetUndo", () => (invSetLoad(curSet()), (invView = null), invSave(), invRender()));
  invNameBind(() => {});
  on("#invSetGone", () => {
    const i = invSetCur();
    if (!confirm(`Delete the strategy "${invSel.sets[i].name}"?`)) return;
    delete invBtLast[invSel.sets[i].name], invBtLastSave();
    invSel.sets.splice(i, 1), (invSel.cur = null), (invHome = true), invSave(), invRender();
  });
}
// a row picks its stock: its chart (period framed) above the list, staying in the Screener; arrow keys step through
let invPerNow = false, // invSel.per came from a Screener row: its piece valid now, not the first one
  invScanPick = false, // a row was picked this visit (the chart shows only then)
  invScanTop = 0, // the list's own scroll, kept over repaints
  invScanRefocus = false; // a row had focus before a repaint: focus the picked one again
function invScanPaint() {
  // the overview shows the scan too (its cards' tickers): it is painted again once the scan is in
  if (invHome) return void (!invScan?.loading && typeof tab !== "undefined" && tab === "invlab" && invRender());
  const el = $("#invScan");
  if (!el) return;
  if (invScan?.mkt !== invSel.mkts.join()) return invScanLoad();
  const refocus = invScanRefocus || !!document.activeElement?.closest?.("#invScan tr[data-scan]");
  invScanRefocus = false;
  const S = invScan,
    rows = S.rows || [],
    done = rows.filter(r => r.scanned_at && !r.err),
    errs = rows.filter(r => r.err),
    last = done.reduce((m, r) => (r.scanned_at > m ? r.scanned_at : m), ""),
    all = invScanHits(),
    // the tickers at the BM's zone, the weekly pattern aside (user, 2026-12-09: "see which are at the 6M zone"): listed
    // too, under the ones with the pattern
    zone = invSel.wPat.length && (invSel.sixBM || invSel.q3BM) ? (keep => {
      invSel.wPat = [];
      try {
        return invScanHits();
      } finally {
        invSel.wPat = keep;
      }
    })(invSel.wPat) : all,
    // a trade plan: which of them have an entry open now (checked from their candles, a dozen at a time)
    trOn = invScanTrOn() && all.length > 0 && !S.loading,
    inAll = new Set(all.map(h => h.t)),
    zoneOnly = zone.filter(h => !inAll.has(h.t)),
    need = (trOn || zoneOnly.length > 0) && !S.loading;
  if (need) invScanTrade(trOn ? all : [], zoneOnly);
  // R: the check from the candles (the entries, and which of the zone ones still wait for their first pattern)
  const R = need ? invScanTr : null,
    T = trOn ? R : null,
    // 0 an entry open now | 1 valid by every filter | 2 at the zone, no weekly pattern (yet)
    st = h => (T?.res[h.t] ? 0 : inAll.has(h.t) ? 1 : 2),
    hits = [...all, ...zoneOnly.filter(h => !R || R.err || R.fresh[h.t])].map((h, i) => [h, i]).sort((a, b) => st(a[0]) - st(b[0]) || a[1] - b[1]).map(x => x[0]),
    nOpen = hits.filter(h => st(h) === 0).length,
    mk = invSel.mkts.length > 1,
    // the list by stage (user, 2026-12-09: "which are at the zone and which are forming an entry"), the furthest first
    STAGE = [
      [0, "Entry open", "passes the trade plan"],
      [1, zone !== all ? "Forming an entry" : T ? "No entry yet" : "Valid now", zone !== all ? "the weekly pattern is there" : ""],
      [2, `At the ${invZ()} zone`, "no weekly pattern since its low yet"],
    ],
    // a ticker with more than one period (two BMs): one line each in Zone; the row opens the newest
    row = h =>
      `<tr class="clickrow${h.t === invSel.t && h.ps.some(p => p.key === invSel.per) ? " sel" : ""}" data-scan="${esc(h.t)}" data-sper="${h.ps[0].key}" tabindex="0"><td><b>${esc(h.t)}</b></td><td class="c-name" title="${esc(h.name)}">${esc(h.name)}</td>${mk ? `<td class="c-x hint">${invMktOf(h.mk)}</td>` : ""}<td class="num">${h.ps.map(p => `<i style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:${INV_LVL_COL[p.lvl]}"></i><span style="font-family:var(--body)">${p.lvl}</span>${p.price == null ? "" : ` ${p.price.toFixed(2)}`}`).join("<br>")}</td><td class="num r c-x">${h.close.toFixed(2)}${h.cur && h.cur !== "USD" ? ` <small class="hint">${esc(h.cur)}</small>` : ""}${(p => (p ? ` <small class="hint">${h.close >= p ? "+" : "−"}${Math.abs((h.close / p - 1) * 100).toFixed(1)}%</small>` : ""))(h.ps[0].price)}</td><td class="c-x hint">${invDay(h.since)}</td>${nOpen ? (st(h) === 0 ? trTd(h) : `<td colspan="5"></td>`) : ""}</tr>`,
    pc1 = x => `${(x * 100).toFixed(1)}%`,
    trTd = h => {
      const e = T.res[h.t],
        risk = e.sl != null ? 1 - e.sl / e.px : 0,
        f = (e.tps || []).reduce((m, g) => m + g.f, 0),
        gain = f > 0 ? e.tps.reduce((m, g) => m + g.f * (g.px / e.px - 1), 0) / f : 0;
      return `<td>${invBtKindL(e.kind)}</td><td class="num r">${e.px.toFixed(2)}</td><td class="num r">${e.sl != null ? `${e.sl.toFixed(2)} <small class="neg">−${pc1(risk)}</small>` : "–"}</td><td class="num r pos">${gain > 0 ? `+${pc1(gain)}` : "–"}</td><td class="num r">${risk > 0 && gain > 0 ? `1:${(gain / risk).toFixed(1)}` : "–"}</td>`;
    };
  const ddOpen = $("#invMkts")?.open;
  el.innerHTML = `<div class="invtools"><details class="invdd" id="invMkts" style="margin-right:auto"${ddOpen ? " open" : ""}><summary>${invSel.mkts.map(k => INV_MKT[k]).join(", ")}</summary><div class="invddp fpopts">${Object.entries(INV_MKT)
    .map(([k, l]) => {
      const on = invSel.mkts.includes(k);
      return `<button type="button" class="fpi ${on ? "on" : ""}" data-invmkt="${k}" aria-pressed="${on}"><span class="fpck">${on ? "✓" : ""}</span><b>${l}</b></button>`;
    })
    .join("")}</div></details>
      ${S.local ? `<span class="hint"><b>Local data</b> (dev/scan.json) &middot; scanned ${last.slice(0, 16).replace("T", " ")}</span>` : last ? `<span class="hint">Scanned ${last.slice(0, 10)} &middot; weekly, on Saturdays</span>` : ""}</div>
    ${errs.length ? `<p class="hint" title="${errs.map(r => esc(r.ticker)).join(", ")}">${errs.length} ticker${errs.length > 1 ? "s" : ""} not scanned</p>` : ""}
    ${
      S.loading
        ? `<p class="hint">Loading the scan…</p>`
        : S.err
          ? `<p class="hint">Could not load the scan: ${esc(S.err)}</p>`
          : !done.length
            ? `<p class="hint">No scan yet: the server scans all ${rows.length} tickers every Saturday.</p>`
            : !invFilterOn()
              ? `<p class="hint">Turn on a filter above to find stocks.</p>`
              : !hits.length && !R?.loading
                ? `<p class="hint">No ticker in a valid period now (${done.length} scanned).</p>`
                : `${R?.loading ? `<p class="hint">Checking the candles… ${R.done} / ${R.total}</p>` : R?.err ? `<p class="hint">No candles here to check the entries with.</p>` : ""}
      <div class="invscanlist"><table class="invtab invstage"><thead><tr><th>Ticker</th><th>Company</th>${mk ? `<th class="c-x">Market</th>` : ""}<th>Zone</th><th class="r c-x" title="The last close, and how far it is from the zone's level">Close</th><th class="c-x">Since</th>${nOpen ? `<th>Entry on</th><th class="r">Entry</th><th class="r">Stop</th><th class="r" title="Potential gain: from the entry to the take-profit levels, weighted by their share">+% pot</th><th class="r" title="Potential gain against potential loss">Ratio</th>` : ""}</tr></thead>
      ${STAGE.map(([k, title, note]) => (g => (g.length ? `<tbody><tr class="grp"><th colspan="${(mk ? 6 : 5) + (nOpen ? 5 : 0)}">${title}<span class="num">${g.length}</span>${note ? `<small>${note}</small>` : ""}</th></tr>${g.map(row).join("")}</tbody>` : ""))(hits.filter(h => st(h) === k))).join("")}</table></div>`
    }`;
  // the last market ticked stays ticked
  el.querySelectorAll("[data-invmkt]").forEach(
    b =>
      (b.onclick = () => {
        const k = b.dataset.invmkt,
          on = invSel.mkts.includes(k);
        if (on && invSel.mkts.length === 1) return;
        invSel.mkts = Object.keys(INV_MKT).filter(m => (m === k ? !on : invSel.mkts.includes(m)));
        invSave();
        invScanPaint();
      })
  );
  invStratPaint(); // the scan came in: the cards have their counts
  const list = el.querySelector(".invscanlist");
  if (list) {
    list.scrollTop = invScanTop;
    list.onscroll = () => (invScanTop = list.scrollTop);
  }
  const sel = el.querySelector("tr.sel");
  if (refocus && sel) sel.focus({ preventScroll: true }), sel.scrollIntoView({ block: "nearest" });
  // a row shows its stock in the chart above, its period selected (History shows the same stock)
  const pick = tr => {
    if (!tr?.dataset.scan) return;
    invSel.t = tr.dataset.scan;
    invSel.per = tr.dataset.sper;
    invPerNow = true; // the Screener lists what is valid now: frame that piece of the period
    invScanPick = true;
    invScanRefocus = true;
    invView = null;
    invSave();
    invRender();
    // the chart and the list in view, under the sticky header (narrow: the chart is above the list)
    const top = $(".invsplit")?.getBoundingClientRect().top,
      head = document.querySelector("header")?.offsetHeight || 0;
    if (top != null && (top < head || top > innerHeight / 3)) window.scrollBy({ top: top - head - 12 });
  };
  el.querySelectorAll("[data-scan]").forEach(tr => {
    tr.onclick = () => pick(tr);
    tr.onkeydown = e => {
      const to = e.key === "ArrowDown" ? tr.nextElementSibling : e.key === "ArrowUp" ? tr.previousElementSibling : e.key === "Enter" || e.key === " " ? tr : null;
      if (to) e.preventDefault(), pick(to);
    };
  });
}

function invResult(d) {
  return (d.res[invSel.six] ||= PhaseA.run(d.wk, d.mo, { six: invSel.six }));
}

// The chart: plain candles like the Forex Lab chart (scroll to zoom, drag to move, drag the price column to stretch,
// double-click to reset). Candles only for now.
const INV_TF = { W: "W", M: "M", "3M": "3M", "6M": "6M", "12M": "12M" };
// candles in view at the start (and on Auto without a selected period): 3Y weekly, 10Y monthly and 3M, all from 6M up
const INV_SPAN = { W: 156, M: 120, "3M": 40, "6M": 1e9, "12M": 1e9 };
const INV_BULL = "#2962ff"; // bullish patterns are always blue (bearish always red), as the user has the Patterns indicator
const INV_LVL_COL = { BM: INV_BULL, FS: "#f5c518", 100: "#ff7a2f", MS: "#9aa0a6" };
let invView = null, // { i0, n, lo, hi }: bars in view and the price range
  invFull = false,
  invK = 1; // chart units per screen pixel
invSel.tf ||= "W";
// m-month candles from the monthly (3M: quarters, 6M: Jan-Jun / Jul-Dec, 12M: years), the running one included
function invGroup(mo, m) {
  const per = 12 / m,
    out = [];
  for (const b of mo) {
    const d = new Date(b.t),
      key = d.getUTCFullYear() * per + Math.floor(d.getUTCMonth() / m),
      last = out[out.length - 1];
    if (last && last.key === key) (last.h = Math.max(last.h, b.h)), (last.l = Math.min(last.l, b.l)), (last.c = b.c);
    else out.push({ key, t: Date.UTC(Math.floor(key / per), (key % per) * m, 1), o: b.o, h: b.h, l: b.l, c: b.c });
  }
  return out;
}
const INV_MONTHS = { "3M": 3, "6M": 6, "12M": 12 };
const invBars = d => (invSel.tf === "W" ? d.wk : invSel.tf === "M" ? d.mo : ((d.grp ||= {})[invSel.tf] ||= invGroup(d.mo, INV_MONTHS[invSel.tf])));
const invDig = B => (B.length && B[B.length - 1].c < 2 ? 4 : 2);
invSel.log = true; // log price scale (stocks over decades): on at every start, switching it off is not kept
const invS = p => (invSel.log ? Math.log(Math.max(p, 1e-9)) : p), // price -> scale units
  invSi = u => (invSel.log ? Math.exp(u) : u);
// w: the selected Phase A window, drawn as its 6M BM (the leg) and the level that was hit (FS or 100)
function invPlot(d, w, ex = null) {
  const bars = invBars(d),
    len = bars.length,
    W = 1000,
    box = document.getElementById("invChartBox"),
    boxW = invFull ? innerWidth - 40 : box?.clientWidth || ($("#view-invlab")?.clientWidth || W) - 36;
  invK = W / Math.max(200, boxW);
  const px = n => +(n * invK).toFixed(1),
    H = invFull ? Math.max(340, Math.round(invK * (innerHeight - 90))) : Math.round((W * 9) / 16), // 16:9, like a standard monitor
    L = 0,
    R = Math.round(60 * invK),
    T = Math.round(10 * invK),
    Bm = Math.round(20 * invK);
  if (!invView) {
    const n = Math.min(len, INV_SPAN[invSel.tf]);
    invView = { i0: len - n, n };
    if (w) {
      // Fit: the period with a fifth of it as room on each side, at least a year of weeks / three of months / ~10
      // bigger candles in view. A period valid now sits at the right (the run-up before it as context), with a little
      // room past the last candle so the FS / 100 names stay clear of the price column; an ended one in the middle
      // a backtest entry (ex): the same fit, the period reaching on to the entry's exit (still open: to now)
      const now = w.to === Infinity || (ex && ex.xt == null),
        a = Math.max(0, bars.findLastIndex(b => b.t <= w.from)),
        z = now ? len - 1 : Math.max(a, bars.findLastIndex(b => b.t < w.to), ex ? bars.findLastIndex(b => b.t <= ex.xt) : -1),
        core = z - a + 1,
        n = Math.max({ W: 52, M: 36, "3M": 20, "6M": 12, "12M": 10 }[invSel.tf], Math.round(core * 1.4));
      invView = { i0: now ? z + Math.max(3, Math.round(n * 0.08)) + 1 - n : a - (n - core) / 2, n };
    } else if (ex) {
      // an entry without its period: some candles before it until a few after its exit (or now)
      const [pre, post] = INV_BT_POS_TF[invSel.tf] || [10, 2],
        at = T => Math.max(0, bars.findLastIndex(b => b.t <= T)),
        a = at(ex.t) - pre,
        z = (ex.xt != null ? at(ex.xt) : len - 1) + post;
      invView = { i0: a, n: z - a + 1 };
    }
  }
  const v = invView;
  v.n = Math.max(Math.min(len, 8), Math.min(len * 2, v.n));
  v.i0 = Math.max(Math.min(3, len) - v.n, Math.min(len - Math.min(3, len), v.i0));
  const s0 = Math.max(0, Math.ceil(v.i0 - 0.5)),
    B = bars.slice(s0, Math.max(s0, Math.floor(v.i0 + v.n + 0.5))),
    off = s0 - v.i0;
  // lo / hi are in scale units (log prices on the log scale)
  if (v.lo == null && B.length) {
    // the candles in view and the selected BM's FS, 100 and BOC, with more room on top for the BM tag
    const lv = [...(w?.bm ? [w.bm.fs, w.bm.p100, ...(w.bm.bocT === Infinity ? [] : [w.bm.boc])] : []), ...(ex ? [ex.px, ex.sl, ...(ex.tps || []).map(g => g.px)].filter(p => p != null) : [])],
      a0 = invS(Math.min(...B.map(b => b.l), ...lv)),
      a1 = invS(Math.max(...B.map(b => b.h), ...lv)),
      r = a1 - a0 || 0.01;
    v.lo = a0 - r * 0.05;
    v.hi = a1 + r * 0.12;
  }
  const { lo, hi } = v,
    y = p => T + ((hi - invS(p)) / (hi - lo)) * (H - T - Bm),
    dx = (W - L - R) / v.n,
    x = i => L + dx * (i + off + 0.5),
    bw = Math.max(1, dx * 0.6),
    dg = invDig(bars);
  Object.assign(invPlot, { W, H, L, R, T, Bm, px });
  const candles = B.map((b, i) => {
    const pc = i + s0 > 0 ? bars[i + s0 - 1].c : b.o,
      c = b.c >= pc ? "#4b77ef" : "#e75f61", // colour from the previous close, as in the Patterns indicator
      // no gaps: each candle opens at the previous close, its wick stretched to reach it (drawing only)
      o = invSel.noGap ? pc : b.o,
      top = y(Math.max(o, b.c));
    return `<line x1="${x(i)}" x2="${x(i)}" y1="${y(Math.max(b.h, o))}" y2="${y(Math.min(b.l, o))}" stroke="#2e2e2e"/><rect x="${x(i) - bw / 2}" y="${top}" width="${bw}" height="${Math.max(1, y(Math.min(o, b.c)) - top)}" fill="${c}" stroke="#2e2e2e"/>`;
  }).join("");
  // only the selected period: a band from its start to its end (a valid one to the last candle), its BM drawn below
  const span = p => [Math.max(0, bars.findLastIndex(b => b.t <= p.from)), p.to === Infinity ? len - 1 : bars.findLastIndex(b => b.t < p.to)],
    bands = (w ? [w] : [])
      .map(p => {
        const [i, j] = span(p);
        if (i < 0 || j < i) return "";
        return `<rect x="${x(i - s0) - dx / 2}" y="${T}" width="${(j - i + 1) * dx}" height="${H - T - Bm}" fill="${p.lvl === "MS" ? "#fff" : INV_LVL_COL[p.lvl]}" fill-opacity="${p.lvl === "MS" ? 0.3 : 0.22}"><title>${p.lvl === "MS" ? "Filters match" : p.price == null ? "6M BM" : `6M BM valid at the ${p.lvl} (${p.price.toFixed(invDig(bars))})`}: ${invDay(p.from)} to ${p.to === Infinity ? "now" : `${invDay(p.to)}, ${p.why}`}</title></rect>`;
      })
      .join("");
  let bmLeg = "", // under the candles
    bmSvg = "", // over them
    axTag = ""; // in the price column
  if (w?.bm && B.length) {
    const col = INV_BULL,
      sixEnd = t => {
        const d = new Date(t);
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 6, 1); // the half year's end, exactly
      },
      // a 6M point on this timeframe: the candle inside that half year with the high (or low)
      at = (t, hi) => {
        let k = -1;
        for (let i = 0; i < len && bars[i].t < sixEnd(t); i++) if (bars[i].t >= t - 864e5 * 3 && (k < 0 || (hi ? bars[i].h > bars[k].h : bars[i].l < bars[k].l))) k = i;
        return k < 0 ? bars.findLastIndex(b => b.t <= t) : k;
      },
      X = i => x(i - s0),
      [st, h1, l1, top0] = w.bm.pts,
      // an FS / 100 period has its own top: the body close as it stood at the touch, on the candle that made it
      segTop = w.bm.topW != null,
      top = segTop ? [top0[0], w.bm.topP] : top0,
      ix = [at(st[0], false), at(h1[0], true), at(l1[0], false), segTop ? Math.max(0, bars.findLastIndex(b => b.t <= w.bm.topW + 864e5)) : at(top0[0], true)],
      lvl = w.price, // the variant's level (none for the BM alone)
      end = w.to === Infinity ? len - 1 : Math.max(ix[2], bars.findLastIndex(b => b.t < w.to)),
      a = X(end) + dx / 2, // the drawing's right end: the window's end
      z0 = X(Math.max(0, bars.findIndex(b => b.t >= w.bm.seenT))) - dx / 2, // the zone starts when the BM is known
      f = px(11),
      yFs = y(w.bm.fs),
      y100 = y(w.bm.p100),
      yl = lvl == null ? NaN : y(lvl),
      P = [st, h1, l1, top].map(([, v], k) => [X(ix[k]), y(v)]);
    // as the Patterns indicator draws a BM: the legs, FS (solid, from H1) and 100 (dashed, from L1) to the right end
    // with their names there, the zone between them, a "BM" tag on the top. Legs and tag on the 6M candles only.
    const on6 = invSel.tf === "6M";
    bmLeg = `<rect x="${z0}" y="${Math.min(yFs, y100)}" width="${Math.max(0, a - z0)}" height="${Math.abs(y100 - yFs)}" fill="${col}" fill-opacity=".12"/>`;
    if (on6) {
      bmLeg += `<path d="M${P.map(p => p.join(",")).join("L")}" fill="none" stroke="${col}" stroke-width="2"/>`;
      // leg 4 (the top to the lowest low after it) and, once price turned up from there, leg 5 (to the highest high
      // since; none when the BM ended on a BOS), both within the BM's life and the period's (to the candle that ended
      // it); dashed, they are still forming
      const last = Math.min(w.bm.endT === Infinity ? len - 1 : bars.findLastIndex(b => b.t < w.bm.endT), segTop && w.to !== Infinity ? bars.findLastIndex(b => b.t <= w.to) : len - 1);
      let k4 = -1,
        k5 = -1;
      for (let k = ix[3] + 1; k <= last; k++) if (k4 < 0 || bars[k].l < bars[k4].l) k4 = k;
      for (let k = k4 + 1; k4 >= 0 && !w.bm.bos && k <= last; k++) if (k5 < 0 || bars[k].h > bars[k5].h) k5 = k;
      if (k4 >= 0) bmLeg += `<path d="M${P[3].join(",")}L${X(k4)},${y(bars[k4].l)}${k5 >= 0 ? `L${X(k5)},${y(bars[k5].h)}` : ""}" fill="none" stroke="${col}" stroke-width="2" stroke-dasharray="6 4"/>`;
    }
    const tw = f * 2.2,
      th = f * 1.45,
      ty = P[3][1] - th - px(4);
    // the BOC (body top of the BM's top 6M candle), from that candle on, on every timeframe: the period ends at a touch.
    // Only once the correction began (a 6M close under it), by the window's end
    const yBoc = y(w.bm.boc),
      iBoc = w.bm.bocAt == null ? ix[3] : at(w.bm.bocAt, true),
      boc = w.bm.bocT <= Math.min(w.to, Date.now());
    bmSvg = `<path d="M${X(ix[1]) - dx / 2},${yFs}H${a}" stroke="${col}" stroke-width="2"/><path d="M${X(ix[2]) - dx / 2},${y100}H${a}" stroke="${col}" stroke-width="1" stroke-dasharray="4 3"/>
      <text x="${a + px(3)}" y="${yFs + f / 3}" style="font-size:${f}px" fill="${col}">FS</text><text x="${a + px(3)}" y="${y100 + f / 3}" style="font-size:${f}px" fill="${col}">100</text>
      ${boc ? `<path d="M${X(iBoc) - dx / 2},${yBoc}H${a}" stroke="#000" stroke-width="1.5"/><text x="${a + px(3)}" y="${yBoc + f / 3}" style="font-size:${f}px" fill="#000">BOC</text>` : ""}
      ${w.why === "new high" && w.bm.topP != null ? `<path d="M${X(ix[3]) - dx / 2},${y(w.bm.topP)}H${a}" stroke="#000" stroke-width="1" stroke-dasharray="2 3"/><text x="${a + px(3)}" y="${y(w.bm.topP) - px(4)}" style="font-size:${f}px" fill="#000">new high</text>` : ""}
      ${on6 ? `<rect x="${P[3][0] - tw / 2}" y="${ty}" width="${tw}" height="${th}" rx="${px(3)}" fill="${col}"/><text x="${P[3][0]}" y="${ty + th * 0.74}" text-anchor="middle" style="font-size:${f}px" fill="#fff">BM</text>` : ""}`;
    if (yl > T && yl < H - Bm) axTag = `<rect x="${W - R + 1}" y="${yl - px(9)}" width="${R - 2}" height="${px(18)}" rx="${px(3)}" fill="${col}"/><text x="${W - R + px(6)}" y="${yl + px(4)}" style="font-size:${f}px" fill="#fff">${lvl.toFixed(dg)}</text>`;
  }
  // the weekly patterns ticked (W chart): those live in the selected period, as the Patterns indicator draws them, in
  // blue (bullish). BM: its legs, FS (solid) and 100 (dashed); IHS: its zones and head. None selected: those since the
  // latest 6M FS / 100 touch (filters aside; no 6M BM: those live now), not all of them (user, 2026-12-07). One that
  // has ended (failed, completed, or room lost) is faded, drawn to its last week (NAMS: an inner IHS valid for a week)
  if (!ex && invSel.tf === "W" && invSel.wPat.length && B.length) {
    const closed = d.wk.filter(b => b.t + 4.75 * 864e5 <= Date.now()), // the same closed weeks PhaseA.weekly reads
      runs = ((d.wpe ||= {})[invPatKey()] ||= [false, true].map(inner => PatternsEngine.run(closed, { inner, ...invRevOpts() }))),
      endT = k => (k == null ? Infinity : closed[k].t + 4.75 * 864e5),
      lastTouch = () => (invSel.sixBM || invSel.q3BM ? invZone(d).reduce((m, p) => Math.max(m, p.from), -Infinity) : -Infinity),
      touchKey = invZoneKey(),
      touch = (d.lastTouch?.k === touchKey ? d.lastTouch : (d.lastTouch = { k: touchKey, t: lastTouch() })).t,
      [t0, t1] = w ? [w.from, w.to] : [touch === -Infinity ? Date.now() : touch, Infinity],
      // live in the period and formed at its zone (its low in the period), and not past a room loss with room on
      rooms = INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => invRoom(d, tf)),
      // its span in PhaseA.weekly (same appearance and low): blk, for First after low
      ws = invWeekly(d),
      blkOf = (a, lo) => ws.find(s => s.from === endT(a) && s.low === closed[lo].t)?.blk ?? null,
      on = (a, e, lo) =>
        endT(a) <= (t1 === Infinity ? Date.now() : t1) &&
        endT(e) > t0 &&
        (!w || (closed[lo].t >= (w.start ?? w.from) && !(blkOf(a, lo) >= (w.start ?? w.from)))) &&
        PhaseA.afterCS([{ from: endT(a), to: endT(e), low: closed[lo].t }], rooms).some(s => s.to > t0),
      // the week it stopped counting (null: live now): its own end, or room lost after its low
      lastK = (a, e, lo) => {
        const T = Math.min(endT(e), ...PhaseA.afterCS([{ from: endT(a), to: endT(e), low: closed[lo].t }], rooms).map(s => s.to));
        return T === Infinity ? null : Math.max(a, closed.findLastIndex(b => b.t + 4.75 * 864e5 <= T));
      },
      fade = k => (k == null ? "" : ` opacity=".45"`),
      X = i => x(i - s0),
      f = px(11),
      col = INV_BULL,
      seen = new Set();
    for (const r of runs) {
      if (invSel.wPat.includes("BM"))
        for (const p of [...r.live, ...r.ended]) {
          if (p.dir !== 1 || (invWMax() && p.at - p.l1 > invWMax()) || !on(p.at, p.end, p.l1) || seen.has(`BM${p.h1}:${p.topT}`)) continue;
          seen.add(`BM${p.h1}:${p.topT}`);
          const k = lastK(p.at, p.end, p.l1),
            e = X(k ?? len - 1) + dx / 2,
            P = [[p.st, p.sw], [p.h1, p.h1w], [p.l1, p.p100], [p.topT, p.top]].map(([k, v]) => [X(k), y(v)]);
          bmSvg += `<g${fade(k)}><path d="M${P.map(q => q.join(",")).join("L")}" fill="none" stroke="${col}" stroke-width="1.5"/><path d="M${X(p.h1) - dx / 2},${y(p.fs)}H${e}" stroke="${col}" stroke-width="1.5"/><path d="M${X(p.l1) - dx / 2},${y(p.p100)}H${e}" stroke="${col}" stroke-dasharray="4 3"/><text x="${P[3][0]}" y="${P[3][1] - px(5)}" text-anchor="middle" style="font-size:${f}px" fill="${col}">W BM</text></g>`;
        }
      if (invSel.wPat.includes("IHS"))
        for (const h of [...r.revs, ...r.revDone]) {
          const hEnd = invIhsLive() && h.at + invIhsLive() < closed.length ? Math.min(h.end ?? Infinity, h.at + invIhsLive()) : h.end; // as PhaseA.weekly
          if (h.k !== -1 || (invIhsMax() && h.at - h.headT > invIhsMax()) || !on(h.at, hEnd, h.headT) || seen.has(`IHS${h.headT}`)) continue;
          seen.add(`IHS${h.headT}`);
          const k = lastK(h.at, hEnd, h.headT),
            e = X(k ?? len - 1) + dx / 2;
          bmSvg += `<g${fade(k)}>`;
          for (const z of h.zones) bmSvg += `<rect x="${X(z.s1T) - dx / 2}" y="${Math.min(y(z.zb), y(z.zw))}" width="${Math.max(0, e - X(z.s1T) + dx / 2)}" height="${Math.abs(y(z.zw) - y(z.zb))}" fill="${col}" fill-opacity=".18" stroke="${col}" stroke-opacity=".5"/>`;
          bmSvg += `<path d="M${X(h.headT) - dx},${y(h.head)}H${X(h.headT) + dx}" stroke="${col}" stroke-width="2"/><text x="${X(h.headT)}" y="${y(h.head) + f * 1.3}" text-anchor="middle" style="font-size:${f}px" fill="${col}">IHS</text></g>`;
        }
    }
  }
  // the counter structure now, on every timeframe: of the room filters on (3M, M), the closest one; dashed from its
  // candle, "CS" with its timeframe (red when tapped: no room)
  const csNow = INV_ROOM_TF.filter(tf => invSel.room[tf])
    .map(tf => ({ tf, ...invRoom(d, tf).now?.cs }))
    .filter(c => c.p != null)
    .reduce((m, c) => (!m || c.p < m.p ? c : m), null);
  if (!ex && csNow && B.length) {
    const k = bars.findLastIndex(b => b.t <= csNow.t + 5 * 864e5), // Yahoo's monthly times can sit hours past the 1st
      yc = y(csNow.p),
      a = x(len - 1 - s0) + dx / 2,
      f = px(11),
      cc = csNow.tapped ? "#e75f61" : "#111";
    if (k >= 0) bmSvg += `<path d="M${x(k - s0) - dx / 2},${yc}H${a}" stroke="${cc}" stroke-width="1.5" stroke-dasharray="6 3"><title>${csNow.tf} counter structure ${csNow.p.toFixed(dg)}: ${csNow.tapped ? "tapped, no room" : "not tapped, room"}</title></path><text x="${a + px(3)}" y="${yc + f / 3}" style="font-size:${f}px" fill="${cc}">${csNow.tf} CS</text>`;
  }
  // a backtest entry (its pop-up): the entry, the stop, the take-profit levels, break even and the CS at the entry
  // (room on), what was sold where, and on the weekly the pattern entered on (blue)
  let exSvg = "";
  if (ex && B.length) {
    const at = T => Math.max(0, bars.findLastIndex(b => b.t <= T)),
      X = T => x(at(T) - s0),
      f = px(11),
      name = Object.fromEntries(invBtTpL(1)),
      pc = p => `${p > ex.px ? "+" : ""}${((p / ex.px - 1) * 100).toFixed(1)}%`,
      xe = X(ex.t) - dx / 2,
      xr = W - R,
      tps = Object.values((ex.tps || []).reduce((m, g) => (((m[g.px] ||= { ...g, f: 0 }).f += g.f), m), {})), // one line a price
      // a timeframe's CS as it stood at the entry: its price, and where its line starts: the candle on this chart
      // with the highest high inside the CS's own candle, so the line shows the structure it comes from
      csOf = tf => {
        const c = invRoom(d, tf).csAt.reduce((m, q) => (q.t <= ex.t ? q : m), null);
        if (c?.p == null || c.end == null) return { p: null };
        const e = new Date(c.end),
          from = Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - (tf === "3M" ? 3 : 1), 1) - 3 * 864e5;
        let k = -1;
        for (let i = 0; i < len && bars[i].t < c.end - 3 * 864e5; i++) if (bars[i].t >= from && (k < 0 || bars[i].h > bars[k].h)) k = i;
        return { p: c.p, x0: (k < 0 ? X(c.end) : x(k - s0)) - dx / 2 };
      },
      used = k => tps.some(g => g.k === k) || ex.beAt?.k === k,
      // the stop's line starts at the candle its level comes from: the lowest low on this chart inside the weekly
      // pattern's low week, the period before the entry, or the 6M candle of the BM's L1 (100) or start. % stop: none
      lowIn = (a, b) => {
        let k = -1;
        for (let i = 0; i < len && bars[i].t < b; i++) if (bars[i].t >= a && (k < 0 || bars[i].l < bars[k].l)) k = i;
        return k < 0 ? null : x(k - s0) - dx / 2;
      },
      half = t => ((q => lowIn(t - 3 * 864e5, Date.UTC(q.getUTCFullYear(), q.getUTCMonth() + 6, 1) - 3 * 864e5))(new Date(t))),
      slX0 = (() => {
        const k = invBtStop(),
          wkT = ex.pat?.low;
        if (k === "pat") return wkT == null ? null : (lowIn(wkT, wkT + 7 * 864e5) ?? X(wkT) - dx / 2);
        if (k === "low") return w ? lowIn(w.start ?? w.from, ex.t) : null;
        const pt = w?.bm?.pts?.[k === "100" ? 2 : k === "start" ? 0 : -1];
        return pt ? half(pt[0]) : null;
      })(),
      labs = [];
    // levels at one price share a line, their names joined
    for (const l of [
      { p: ex.px, c: "#111", t: `Entry ${ex.px.toFixed(dg)}`, d: "" },
      ...(ex.sl != null ? [{ p: ex.sl, c: "#b3261e", t: `Stop ${ex.sl.toFixed(dg)} (${pc(ex.sl)})`, d: "5 3", x0: slX0 ?? xe }] : []),
      ...tps.map(g => ({ p: g.px, c: "#0b6b3a", t: `${Math.round(g.f * 100)}% ${name[g.k]} ${g.px.toFixed(dg)} (${pc(g.px)})`, d: "5 3" })),
      ...INV_ROOM_TF.filter(k => invSel.room[k] || used(k === "M" ? "MCS" : "3MCS")).map(k => ({ ...csOf(k), c: "#111", t: invSel.room[k] ? `${k} CS` : "", d: "2 3" })),
      ...(ex.beAt ? [{ p: ex.beAt.px, c: "#111", t: `BE at ${name[ex.beAt.k]}`, d: "2 3" }] : []),
      ...(ex.trAt && ex.trAt.k !== "entry" ? [{ p: ex.trAt.px, c: "#111", t: `Trail from ${name[ex.trAt.k]}`, d: "2 3" }] : []),
      ...(ex.trSl != null ? [{ p: ex.trSl, c: "#b3261e", t: `Trailing stop ${ex.trSl.toFixed(dg)} (${pc(ex.trSl)})`, d: "5 3", x0: ex.tr != null ? X(ex.tr) : xe }] : []),
    ]) {
      const same = l.p == null ? null : labs.find(q => Math.abs(q.p - l.p) < 1e-9);
      if (same) (same.t = [same.t, l.t].filter(Boolean).join(" · ")), (same.x0 = Math.min(same.x0 ?? xe, l.x0 ?? xe));
      else if (l.p != null) labs.push(l);
    }
    for (let k = labs.length - 1; k >= 0; k--) if (!labs[k].t) labs.splice(k, 1); // a CS no level uses after all
    labs.sort((a, b) => b.p - a.p);
    let prev = -Infinity;
    for (const l of labs) prev = l.ly = Math.max(y(l.p) - px(4), prev + px(13));
    const dots = [
        ...(ex.parts || []).map(q => ({ t: q.t, p: q.px, c: "#0b6b3a", tip: `Sold ${Math.round(q.f * 100)}% at ${name[q.k]} ${q.px.toFixed(dg)} · ${invDay(q.t)}` })),
        ...(ex.be != null ? [{ t: ex.be, p: ex.beAt.px, c: "#111", tip: `Stop to break even · ${invDay(ex.be)}` }] : []),
        ...(ex.why === "be" ? [{ t: ex.xt, p: ex.xp, c: "#6b6b6b", tip: `Out at break even ${ex.xp.toFixed(dg)} · ${invDay(ex.xt)}` }] : []),
        ...(ex.why === "stop" ? [{ t: ex.xt, p: ex.xp, c: "#b3261e", tip: `Stopped at ${ex.xp.toFixed(dg)} · ${invDay(ex.xt)}` }] : []),
        ...(ex.why === "trail" ? [{ t: ex.xt, p: ex.xp, c: "#6b6b6b", tip: `Out on the weekly trailing stop ${ex.xp.toFixed(dg)} · ${invDay(ex.xt)}` }] : []),
      ],
      pat = invSel.tf === "W" ? ex.pat : null,
      col = INV_BULL,
      patSvg = !pat
        ? ""
        : pat.kind === "BM"
        ? `<path d="M${pat.pts.map(([T, p]) => `${X(T)},${y(p)}`).join("L")}" fill="none" stroke="${col}" stroke-width="1.5"/><text x="${X(pat.pts[3][0])}" y="${y(pat.pts[3][1]) - px(5)}" text-anchor="middle" style="font-size:${f}px" fill="${col}">W BM</text>`
        : `${pat.zones.map(z => `<rect x="${X(z.t) - dx / 2}" y="${Math.min(y(z.zb), y(z.zw))}" width="${Math.max(dx, xe + dx - X(z.t) + dx / 2)}" height="${Math.max(1, Math.abs(y(z.zw) - y(z.zb)))}" fill="${col}" fill-opacity=".18" stroke="${col}" stroke-opacity=".5"/>`).join("")}<path d="M${X(pat.head[0]) - dx},${y(pat.head[1])}H${X(pat.head[0]) + dx}" stroke="${col}" stroke-width="2"/><text x="${X(pat.head[0])}" y="${y(pat.head[1]) + f * 1.3}" text-anchor="middle" style="font-size:${f}px" fill="${col}">IHS</text>`;
    // the position, as a long-position tool draws it: green from the entry up to the highest take-profit level, red
    // down to the stop, from the entry week to the exit (open: to the right edge)
    const xz = ex.xt != null ? Math.max(xe + dx, X(ex.xt) + dx / 2) : xr,
      zone = (p, c) => (p == null ? "" : `<rect x="${xe}" y="${Math.min(y(p), y(ex.px))}" width="${xz - xe}" height="${Math.abs(y(p) - y(ex.px))}" fill="${c}" fill-opacity=".25" stroke="none"/>`),
      top = tps.length ? Math.max(...tps.map(g => g.px)) : null;
    exSvg = `${zone(top > ex.px ? top : null, "#0b8a45")}${zone(ex.sl, "#c62828")}${patSvg}<path d="M${xe},${T}V${H - Bm}" stroke="#111" stroke-dasharray="2 3"/>
      ${labs.map(l => `<path d="M${l.x0 ?? xe},${y(l.p)}H${xr}" stroke="${l.c}" stroke-width="1.5"${l.d ? ` stroke-dasharray="${l.d}"` : ""}/><text x="${xr - px(5)}" y="${l.ly}" text-anchor="end" style="font-size:${f}px;paint-order:stroke" stroke="#9c9c9c" stroke-width="${px(3)}" fill="${l.c}">${l.t}</text>`).join("")}
      ${dots.map(q => `<circle cx="${X(q.t)}" cy="${y(q.p)}" r="${px(4.5)}" fill="${q.c}" stroke="#fff" stroke-width="${px(1.5)}"><title>${q.tip}</title></circle>`).join("")}`;
  }
  // round prices, at least 55 screen pixels apart, never on the plot's edges. Linear: one step (1, 2 or 5 x 10^n);
  // log: round numbers per decade, skipping those too close to the last one
  const yt = [],
    pLo = invSi(lo),
    pHi = invSi(hi),
    ok = p => y(p) > T + px(8) && y(p) < H - Bm - px(20); // clear of the Log button in the bottom-right corner
  if (!invSel.log) {
    const raw = ((pHi - pLo) * px(55)) / (H - T - Bm),
      e = 10 ** Math.floor(Math.log10(raw)),
      st = [1, 2, 5, 10].map(m => m * e).find(s => s >= raw);
    for (let p = Math.ceil(pLo / st) * st; p < pHi; p += st) ok(p) && yt.push(p);
  } else
    for (let e = 10 ** Math.floor(Math.log10(Math.max(pLo, 1e-6))); e < pHi; e *= 10)
      for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9]) {
        const p = +(m * e).toPrecision(3);
        if (p > pLo && p < pHi && ok(p) && (!yt.length || y(yt[yt.length - 1]) - y(p) >= px(55))) yt.push(p);
      }
  const
    every = Math.max(1, Math.ceil((px(40) / dx) * (invSel.tf === "W" ? 1 / 52 : invSel.tf === "M" ? 1 / 12 : INV_MONTHS[invSel.tf] / 12))),
    years = B.map((b, i) => [i, new Date(b.t).getUTCFullYear()]).filter(([, yr], k, a) => k && yr !== a[k - 1][1] && yr % every === 0);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${INV_TF[invSel.tf]} candles of ${esc(invSel.t)}" style="display:block;background:#9c9c9c;border-radius:6px;--line:rgba(0,0,0,.14);--muted:#2b2b2b">
  <style>#invChartBox line,#invChartBox rect{vector-effect:non-scaling-stroke}</style>
  ${yt.map(p => `<line x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}" stroke="var(--line)"/><text x="${W - R + px(6)}" y="${y(p) + px(4)}" style="font-size:${px(11)}px" fill="var(--muted)">${p.toFixed(dg)}</text>`).join("")}
  ${years.map(([i, yr]) => `<line x1="${x(i) - dx / 2}" x2="${x(i) - dx / 2}" y1="${T}" y2="${H - Bm}" stroke="var(--line)" stroke-dasharray="2 3"/><text x="${x(i) - dx / 2 + px(3)}" y="${H - px(6)}" style="font-size:${px(11)}px" fill="var(--muted)">${yr}</text>`).join("")}
  <defs><clipPath id="invClip"><rect x="0" y="${T}" width="${W - R}" height="${H - T - Bm}"/></clipPath></defs>
  <g clip-path="url(#invClip)">${bands}${bmLeg}${candles}${bmSvg}${exSvg}</g>${axTag}
  <line id="invCross" x1="-10" x2="-10" y1="${T}" y2="${H - Bm}" stroke="var(--muted)" stroke-dasharray="3 3" pointer-events="none"/>
  <g id="invCrossY" visibility="hidden" pointer-events="none"><line x1="${L}" x2="${W - R}" y1="0" y2="0" stroke="var(--muted)" stroke-dasharray="3 3"/><rect x="${W - R + 1}" y="${-px(9)}" width="${R - 2}" height="${px(18)}" rx="${px(3)}" fill="#d1d4dc"/><text x="${W - R + px(6)}" y="${px(4)}" style="font-size:${px(11)}px" fill="#131722"></text></g></svg>`;
}
function invPlotBind(d, w, ex = null) {
  const box = $("#invChartBox"),
    info = $("#invInfo");
  if (!box) return;
  const bars = invBars(d),
    dg = invDig(bars),
    redraw = () => (box.innerHTML = invPlot(d, w, ex));
  const at = e => {
    const { W, L, R } = invPlot,
      r = box.getBoundingClientRect(),
      u = (((e.clientX - r.left) / r.width) * W - L) / (W - L - R),
      i = Math.floor(invView.i0 + u * invView.n);
    return { u, i, r, ok: u >= 0 && u < 1 && i >= 0 && i < bars.length };
  };
  box.onwheel = e => {
    e.preventDefault();
    const { u } = at(e),
      n = invView.n * (e.deltaY > 0 ? 1.15 : 1 / 1.15);
    Object.assign(invView, { i0: invView.i0 + u * invView.n - u * n, n });
    redraw();
  };
  let drag = null;
  box.onpointerdown = e => {
    drag = { x: e.clientX, y: e.clientY, i0: invView.i0, lo: invView.lo, hi: invView.hi, axis: at(e).u >= 1, moved: false };
    box.setPointerCapture(e.pointerId);
  };
  box.onpointermove = e => {
    const { W, H, L, R, T, Bm } = invPlot,
      a = at(e);
    if (drag) {
      const dy = e.clientY - drag.y;
      if (Math.abs(e.clientX - drag.x) > 3 || Math.abs(dy) > 3) drag.moved = true;
      if (!drag.moved) return;
      if (drag.axis) {
        const mid = (drag.lo + drag.hi) / 2,
          half = ((drag.hi - drag.lo) / 2) * Math.exp(dy * 0.006);
        Object.assign(invView, { lo: mid - half, hi: mid + half });
      } else {
        const shift = (dy / ((a.r.height * (H - T - Bm)) / H)) * (drag.hi - drag.lo);
        invView.i0 = drag.i0 - ((e.clientX - drag.x) / a.r.width) * (W / (W - L - R)) * invView.n;
        Object.assign(invView, { lo: drag.lo + shift, hi: drag.hi + shift });
      }
      box.style.cursor = "grabbing";
      return redraw();
    }
    const cy = $("#invCrossY"),
      fy = ((e.clientY - a.r.top) / a.r.height) * H,
      inY = fy >= T && fy <= H - Bm;
    if (cy) {
      cy.setAttribute("visibility", inY && a.u >= 0 && a.u < 1 ? "visible" : "hidden");
      cy.setAttribute("transform", `translate(0,${fy.toFixed(1)})`);
      cy.querySelector("text").textContent = invSi(invView.hi - ((fy - T) / (H - T - Bm)) * (invView.hi - invView.lo)).toFixed(dg);
    }
    const cross = $("#invCross");
    if (!a.ok) return cross && (cross.setAttribute("x1", -10), cross.setAttribute("x2", -10));
    const cx = L + (W - L - R) * ((a.i - invView.i0 + 0.5) / invView.n),
      b = bars[a.i];
    if (cross) cross.setAttribute("x1", cx), cross.setAttribute("x2", cx);
    // the candle's date and the MS of every timeframe then (as known at its start: turns at closes before it)
    const ms = (d.ms ||= PhaseA.ms(d.wk, d.mo)),
      msAt = INV_MS_TF.map(([tf]) => {
        const s = ms[tf].find(x => x.from <= b.t && b.t < x.to);
        return s ? `${tf} <b style="color:${s.dir === 1 ? "#4b77ef" : "#e75f61"}">${s.dir === 1 ? "▲" : "▼"}</b>` : "";
      })
        .filter(Boolean)
        .join(" ");
    if (info) info.innerHTML = `${invDay(b.t)}${msAt ? ` · MS ${msAt}` : ""}`;
  };
  box.onpointerleave = () => {
    $("#invCrossY")?.setAttribute("visibility", "hidden");
    $("#invCross")?.setAttribute("x1", -10);
    $("#invCross")?.setAttribute("x2", -10);
  };
  box.onpointerup = () => ((drag = null), (box.style.cursor = "crosshair"));
  box.ondblclick = () => ((invView = null), redraw());
}
function invFullSet(on) {
  invFull = on;
  const fs = document.fullscreenElement;
  if (on && !fs && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  if (!on && fs) document.exitFullscreen().catch(() => {});
  invView = null;
  invRender();
}
document.addEventListener("fullscreenchange", () => !document.fullscreenElement && invFull && invFullSet(false));
document.addEventListener("keydown", e => e.key === "Escape" && invFull && invFullSet(false));
window.addEventListener("resize", () => tab === "invlab" && invRender());
// the markets dropdown closes on a click outside it or Escape
document.addEventListener("click", e => {
  for (const dd of document.querySelectorAll(".invdd[open]")) if (e.target.isConnected && !dd.contains(e.target)) dd.open = false; // a ticked row is repainted: not outside
});
document.addEventListener("keydown", e => e.key === "Escape" && document.querySelectorAll(".invdd[open]").forEach(dd => (dd.open = false)));

// Periods marked out by the 6M filters (PhaseA.periods, the weekly server scan runs the same code), narrowed down to
// the times the market structure matches the MS filters
// the 6M BM off: the MS filters alone, from all of time ("MS" periods, no BM on the chart)
// the BM periods the filters start from: the 6M BM's, the 3M BM's (keys "3M ...", tf "3M"), or with both on the 3M
// ones while a 6M one is valid too; neither: all of time (an "MS" period)
const invZoneKey = () => `${invSel.six}:${invSel.sixBM}:${invSel.sixLvl}:${invSel.q3BM}:${invSel.q3Lvl}`;
function invZone(d) {
  const inner = invSel.six === "inner",
    p6 = invSel.sixBM ? PhaseA.periods(d.wk, d.mo, { inner, lvls: invSel.sixLvl }) : null,
    p3 = invSel.q3BM ? PhaseA.periodsOn(PhaseA.months(d.mo, 3), d.wk, { inner, lvls: invSel.q3Lvl, tf: "3M" }).map(p => ({ ...p, key: `3M ${p.key}`, tf: "3M" })) : null;
  if (!p3) return p6 || [{ key: "MS", lvl: "MS", price: null, from: -Infinity, to: Infinity, why: "" }];
  if (!p6) return p3;
  // ups: the 6M periods a 3M one runs in, for the Trade options at the 6M BM's levels
  return PhaseA.narrow(p3, { "6M": p6.map(p => ({ dir: 1, from: p.from, to: p.to })) }, { "6M": 1 }, () => "6M BM period ended").map(p => ({ ...p, ups: p6.filter(u => u.from < p.to && u.to > p.from) }));
}
function invValid(d, lvls) {
  const roomSel = Object.fromEntries(INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => [tf, 1])),
    memo = `${invZoneKey()}:${JSON.stringify(invSel.ms)}:${INV_ROOM_TF.map(tf => (invSel.room[tf] ? invLegs(tf) : 0))}:${invSel.wPat}:${invSel.wFirst}:${invPatKey()}`;
  if (d.valid?.memo !== memo) {
    const base = invZone(d),
      ms = PhaseA.narrow(base, (d.ms ||= PhaseA.ms(d.wk, d.mo)), invSel.ms),
      // room per timeframe with its own legs back
      rm = Object.fromEntries(Object.keys(roomSel).map(tf => [tf, invRoom(d, tf).spans]));
    let list = PhaseA.narrow(ms, rm, roomSel, tf => `${tf} counter structure tapped`);
    // the weekly patterns ticked (either one): while one is live
    // (with room on: dead once room is lost after its low)
    // (first after low off: blk dropped)
    if (invSel.wPat.length && list.length) list = PhaseA.narrow(list, { W: PhaseA.afterCS(invWeekly(d), Object.keys(roomSel).map(tf => invRoom(d, tf))) }, { W: 1 }, () => `weekly ${invSel.wPat.join(" / ")} ended`);
    d.valid = { memo, list };
  }
  return d.valid.list;
}
// room on one timeframe at its legs back (PhaseA.room), cached per legs
// the ticked weekly patterns' spans (PhaseA.weekly), blk kept only with First after low on
const invWeekly = d => ((d.wkp ||= {})[`${invSel.wPat}:${invPatKey()}`] ||= PhaseA.weekly(d.wk, invSel.wPat, invWMaxes(), invRevOpts())).map(s => (invSel.wFirst ? s : { ...s, blk: null }));
const invRoom = (d, tf) => ((d.room ||= {})[invLegs(tf)] ||= PhaseA.room(d.wk, d.mo, invLegs(tf)))[tf];
const invFilterOn = () => invSel.sixBM || invSel.q3BM || invMsOn() || invRoomOn() || invSel.wPat.length > 0;
function invValidHtml(d) {
  if (!invFilterOn()) return "";
  if (!d || d.loading || d.err) return `<p class="hint">Load a ticker to see its periods.</p>`;
  const ps = invValid(d, invSel.sixLvl),
    dg = invDig(d.wk),
    half = (six, k) => {
      const t = new Date(six[k].t);
      return six[k].end - six[k].t < 120 * 864e5 ? `${t.getUTCFullYear()} Q${Math.floor(t.getUTCMonth() / 3) + 1}` : `${t.getUTCFullYear()} H${t.getUTCMonth() >= 6 ? 2 : 1}`;
    };
  if (!ps.length) return `<p class="hint">No valid ${invSel.q3BM ? "3M BM " : invSel.sixBM ? "6M BM " : "MS "}period on ${esc(invSel.t)}.</p>`;
  return `<table class="invtab"><thead><tr><th>Variant</th><th>Level</th><th>BM seen</th><th>Valid from</th><th>Until</th><th>Ended by</th></tr></thead><tbody>
    ${ps.map(p => `<tr class="clickrow${p.key === invSel.per ? " sel" : ""}" data-per="${p.key}" tabindex="0"><td><i style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:${INV_LVL_COL[p.lvl]}"></i>${p.lvl}</td><td class="num">${p.price == null ? "–" : p.price.toFixed(dg)}</td><td>${p.six ? half(p.six, p.seenK) : "–"}</td><td>${invDay(p.from)}</td><td>${p.to === Infinity ? "<b>valid now</b>" : invDay(p.to)}</td><td>${p.why}</td></tr>`).join("")}</tbody></table>`;
}

// Backtest: on the candles scripts/candles_fetch.mjs puts in dev/candles/. Tickers and a period, the Analysis
// filters, then Trade: the entry, the stop loss and the take profit (PhaseA.entries).
// On localhost the files themselves; live the same ones from the bucket (lab-candles bt/, put there by
// scripts/candles_upload.mjs: gzipped, times in seconds). A ticker's file is its history (before this year), kept in
// the browser for good (IndexedDB tj-inv, still gzipped) and fetched again only when its fingerprint in the list
// changed (a split); this year's candles of all tickers are one small file, fetched again after each upload.
const invLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
let invBtRecent = {}, // this year's candles: { TICKER: [wk, mo] }
  invDbP = null;
const invDb = (mode, fn) =>
    (invDbP ||= new Promise((res, rej) => {
      const r = indexedDB.open("tj-inv", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("candles");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    })).then(db => new Promise((res, rej) => {
      const q = fn(db.transaction("candles", mode).objectStore("candles"));
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    })),
  invBtFile = async path => (d => (d ? d.arrayBuffer() : null))((await SB.storage.from("lab-candles").download(path)).data),
  invUnzip = async buf => JSON.parse(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
// the tickers there are candles for: [{ t, n, markets }], null: none
async function invBtIndex() {
  if (invLocal) return fetch("dev/candles/index.json", { cache: "no-store" }).then(r => (r.ok ? r.json() : null));
  const buf = await invBtFile("bt/index.json.gz");
  if (!buf) return null;
  const j = await invUnzip(buf);
  let r = await invDb("readonly", s => s.get("RECENT.ALL")).catch(() => null);
  if (!r || r.at !== j.at) {
    const b = await invBtFile("bt/RECENT.ALL.json.gz");
    if (b) invDb("readwrite", s => s.put((r = { at: j.at, buf: b }), "RECENT.ALL")).catch(() => {});
  }
  invBtRecent = r ? await invUnzip(r.buf) : {};
  return j.list;
}
// one ticker's candles (it: its row of the list): { name, cur, wk, mo }, rows [t ms, o, h, l, c]; null: none
async function invBtCandles(it) {
  const t = it.t;
  if (invLocal) return fetch(`dev/candles/${encodeURIComponent(t)}.json`).then(r => (r.ok ? r.json() : null));
  let c = await invDb("readonly", s => s.get(t)).catch(() => null);
  if (!c || c.h !== it.h) {
    const buf = await invBtFile(`bt/${t}.json.gz`);
    if (buf) invDb("readwrite", s => s.put((c = { h: it.h, buf }), t)).catch(() => {});
    else if (!c) return null;
  }
  const j = await invUnzip(c.buf),
    [wk, mo] = invBtRecent[t] || [[], []],
    ms = k => k.map(([t, ...p]) => [t * 1e3, ...p]);
  return { ...j, wk: ms(j.wk.concat(wk)), mo: ms(j.mo.concat(mo)) };
}

// the tickers the Backtest runs over: the markets ticked, from the local candles (dev/candles/index.json)
if (!invSel.bt || typeof invSel.bt !== "object") invSel.bt = {};
// the period tested: the last N years up to now, all the history there is, or custom dates (yyyy-mm-dd, "" = open)
const INV_BT_SPAN = [["all", "All time"], ["30", "30Y"], ["20", "20Y"], ["10", "10Y"], ["5", "5Y"], ["3", "3Y"], ["1", "1Y"], ["custom", "Custom"]];
// on: the entries ticked (limits): [kind, name, what it does]
const INV_BT_ON = [
  ["W", "Weekly zone", "A limit at the S1 of a weekly IHS (the nearest shoulder zone's body edge) or the FS of a weekly BM, while it is live"],
  ["FS", "{Z} FS", "A limit at the {Z} BM's FS"],
  ["100", "{Z} 100", "A limit at the {Z} BM's 100"],
];
// {Z} in a Trade option's name: the BM the periods come from (Analysis): 3M when the 3M BM is ticked, else 6M. Its
// FS, 100, start, BOC and -27 FC are that BM's (user, 2026-12-08: the same entries, stops and exits for the 3M BM)
const invZ = () => (invSel.q3BM ? "3M" : "6M"),
  invZt = s => s.replaceAll("{Z}", invZ()),
  invZl = list => list.map(x => x.map(invZt)),
  // with both BMs ticked the periods are the 3M BM's inside a 6M BM's: the 6M BM's own levels are options too (user,
  // 2026-12-08), keys with a U (the BM a level up). all: the names, also of options not on offer now
  invBoth = () => invSel.sixBM && invSel.q3BM,
  INV_BT_UP = {
    on: [["UFS", "6M FS", "A limit at the 6M BM's FS"], ["U100", "6M 100", "A limit at the 6M BM's 100"]],
    stop: [["U100", "6M 100", "The 6M BM's 100"], ["Ustart", "6M BM start", "The low the 6M BM's first leg started from"]],
    tp: [["UBOC", "6M BM BOC", "The body top of the 6M BM's top candle"], ["UFC27", "6M −27 FC", "The −27 of the fib from the 6M BM's high (its top, H2's wick) to its 100"]],
  },
  // an option with a filter behind it is only on offer while that filter is ticked (user, 2026-12-08): the weekly
  // zone and pattern low with a weekly pattern, a BM's FS / 100 limit with that BM and that variant, a BM's 100,
  // start, BOC and -27 FC with that BM. One picked before stays saved but doesn't count until the filter is back
  invOnOk = k => (k === "W" ? invSel.wPat.length > 0 : k[0] === "U" ? invBoth() && invSel.sixLvl.includes(k.slice(1)) : (invSel.q3BM ? invSel.q3Lvl : invSel.sixBM ? invSel.sixLvl : []).includes(k)),
  invLvOk = k => (k === "pat" ? invSel.wPat.length > 0 : k[0] === "U" ? invBoth() : ["100", "start", "BOC6", "FC27"].includes(k) ? invSel.sixBM || invSel.q3BM : true),
  invBtOnL = all => (l => [l[0], ...INV_BT_UP.on, ...l.slice(1)])(invZl(INV_BT_ON)).filter(x => all || invOnOk(x[0])),
  invBtTpL = all => [...invZl(INV_BT_TP), ...INV_BT_UP.tp].filter(x => all || invLvOk(x[0])),
  invBtStopL = all => (l => [...l.slice(0, 3), ...INV_BT_UP.stop, ...l.slice(3)])(invZl(INV_BT_STOP)).filter(x => all || invLvOk(x[0])),
  invBtOn = () => invSel.bt.on.filter(invOnOk),
  invBtStop = () => (invSel.bt.stop && invLvOk(invSel.bt.stop) ? invSel.bt.stop : ""),
  invBtBe = () => (invSel.bt.be && invLvOk(invSel.bt.be) ? invSel.bt.be : ""),
  invBtTrail = () => (invSel.bt.trail === "entry" || (invSel.bt.trail && invLvOk(invSel.bt.trail)) ? invSel.bt.trail : "");
invSel.bt = { span: INV_BT_SPAN.some(x => x[0] === invSel.bt.span) ? invSel.bt.span : "all", from: invSel.bt.from || "", to: invSel.bt.to || "", on: Array.isArray(invSel.bt.on) ? invSel.bt.on.filter(k => invBtOnL(1).some(x => x[0] === k)) : [],
  // capital: the account the entries are taken with ("" = no simulation), the most per position (an amount, or % of
  // the capital); limit: the account can run out (an entry without cash for it is skipped), off: every entry is taken
  // add: money put into the account every `every` (w | m | 3m | y), from the first entry on ("" = none)
  add: invSel.bt.add ?? "", every: ["w", "3m", "y"].includes(invSel.bt.every) ? invSel.bt.every : "m",
  cap: invSel.bt.cap ?? "", maxPer: invSel.bt.maxPer ?? "", over: invSel.bt.over ?? "", unit: invSel.bt.unit === "pct" ? "pct" : "amt", limit: invSel.bt.limit !== false,
  // ord: null a limit at the level | "mkt" a market order at the open of the week after the touch
  ord: invSel.bt.ord === "mkt" ? "mkt" : null,
  // trail: null none | "entry" | a key level (as be): the weekly trailing stop runs from there
  trail: invSel.bt.trail || null,
  // trailAt: null the low's wick | "body" its candle's body; trailBuf: % under it (null: none)
  trailAt: invSel.bt.trailAt === "body" ? "body" : null, trailBuf: invSel.bt.trailBuf || null,
  // stop loss: "" none | "pat" the weekly pattern's low | "low" the period's low | "100" / "start" the 6M BM's |
  // "pct" slPct % under the entry; buf: % under a level stop; trig: touch | close (weekly) | m | 3m | 6m
  stop: ["pat", "low", "100", "start", "pct", "U100", "Ustart"].includes(invSel.bt.stop) ? invSel.bt.stop : "", slPct: invSel.bt.slPct ?? "", buf: invSel.bt.buf ?? "", trig: ["close", "m", "3m", "6m"].includes(invSel.bt.trig) ? invSel.bt.trig : "touch",
  // take profit: the exits, like the journal's: [{ k: the key level ("" = not chosen yet), pct: % of the position }]
  tp: Array.isArray(invSel.bt.tp) ? invSel.bt.tp.map(x => ({ k: x?.k || "", pct: x?.pct ?? "" })) : [],
  // the least potential gain against the potential loss an entry needs ("" = any)
  minRatio: invSel.bt.minRatio ?? "",
  minUp: invSel.bt.minUp ?? "",
  // the stock as it stood at the entry (user, 2026-12-09; nothing from after it, so no hindsight): its price at least
  // minPx, at least minAge years of candles before it, and a run-up of at least minRun % (invRunUp)
  minPx: invSel.bt.minPx ?? "", minAge: invSel.bt.minAge ?? "", minRun: invSel.bt.minRun ?? "",
  // what the potential is measured to: "" the exits weighted by their share | "top" the highest exit
  minUpAt: invSel.bt.minUpAt === "top" ? "top" : "",
  minRatioAt: invSel.bt.minRatioAt === "top" ? "top" : "",
  // break even: the key level that moves the stop to the entry ("" = never)
  be: ["MCS", "3MCS", "BOC6", "BOC3", "FC27", "UBOC", "UFC27"].includes(invSel.bt.be) ? invSel.bt.be : "" };
// the take-profit levels: [key, name, what it is]
const INV_BT_TP = [
  ["MCS", "M CS", "The monthly counter structure, as it stands in the entry week (Legs back as set in Analysis)"],
  ["3MCS", "3M CS", "The 3M counter structure, as it stands in the entry week (Legs back as set in Analysis)"],
  ["BOC6", "{Z} BM BOC", "The body top of the {Z} BM's top candle"],
  ["BOC3", "3M BOC", "While the 3M MS is bullish: the body top of the 3M candle that made the high of the leg up"],
  ["FC27", "{Z} −27 FC", "The −27 of the fib from the {Z} BM's high (its top, H2's wick) to its 100"],
];
// the exits with a level and a % set: [{ k, f }]
const invBtTp = () => invSel.bt.tp.filter(x => invBtTpL().some(l => l[0] === x.k)).map(x => ({ k: x.k, f: Math.max(0, +x.pct || 0) / 100 })).filter(g => g.f > 0);
const INV_BT_STOP = [["", "No stop", "No stop: every entry stays open"], ["pat", "Low of the weekly pattern", "Under the IHS head / the weekly BM's low. A {Z} level entry has no pattern and runs without a stop"], ["low", "Low of the period", "The lowest low since the period started, in the weeks before the entry. An entry in the period's first week (a {Z} level touch) has none"], ["100", "{Z} 100", "The {Z} BM's 100"], ["start", "{Z} BM start", "The low the {Z} BM's first leg started from"], ["pct", "% under the entry", "A set percentage under the entry price"]],
  INV_BT_TRIG = [["touch", "Touch", "Out at the stop as soon as price reaches it"], ["close", "Weekly close", "Out at the close of a week that closes under it"], ["m", "M close", "Out at the close of a month that closes under it"], ["3m", "3M close", "Out at the close of a 3M candle that closes under it"], ["6m", "6M close", "Out at the close of a 6M candle that closes under it"]],
  INV_BT_TRIG_N = { m: 1, "3m": 3, "6m": 6 }; // the candle a close trigger reads, in months
const invMoney = v => Math.round(v).toLocaleString("en-US");
// the money added to the account as it goes: [key, name, days]; invBtAdd() -> { amt, every (ms), name } or null (none:
// it needs an account that can run out)
const INV_BT_EVERY = [["w", "week", 7], ["m", "month", 365.25 / 12], ["3m", "3 months", 365.25 / 4], ["y", "year", 365.25]],
  invBtAdd = () => {
    const b = invSel.bt,
      [, name, days] = INV_BT_EVERY.find(x => x[0] === b.every) || INV_BT_EVERY[1];
    return +b.cap > 0 && b.limit && +b.add > 0 ? { amt: +b.add, every: days * 864e5, name } : null;
  };
// -> [from, to] in ms
const invBtPeriod = () => {
  const b = invSel.bt;
  if (b.span === "custom") return [b.from ? Date.parse(b.from) : -Infinity, b.to ? Date.parse(b.to) + 864e5 : Infinity];
  const d = new Date();
  return [b.span === "all" ? -Infinity : d.setUTCFullYear(d.getUTCFullYear() - +b.span), Infinity];
};
for (const x of invSel.sets) x.p ||= invSetPlan(); // saved before strategies had a trade plan: the one set now
// what each folded section has set, for its summary line
const invBtSumT = n => {
  const b = invSel.bt,
    per = b.span === "custom" ? `${b.from || "start"} – ${b.to || "now"}` : INV_BT_SPAN.find(x => x[0] === b.span)[1];
  return `${invSel.mkts.map(k => INV_MKT[k]).join(", ")}${n ? ` · ${n} tickers` : ""} · ${per}${!(+b.cap > 0) && b.unit !== "pct" && +b.maxPer > 0 ? ` · ${invMoney(+b.maxPer)} per position` : ""}${+b.cap > 0 ? ` · capital ${invMoney(+b.cap)}${+b.maxPer > 0 ? `, ${b.limit ? "max " : ""}${b.unit === "pct" ? `${+b.maxPer}%` : invMoney(+b.maxPer)} per position` : ""}${b.limit ? "" : ", every entry taken"}${(a => (a ? `, +${invMoney(a.amt)} every ${a.name}` : ""))(invBtAdd())}` : ""}`;
};
const invBtSumA = () =>
  [
    ...INV_MS_TF.filter(([tf]) => invSel.ms[tf]).map(([tf]) => `${tf} ${invSel.ms[tf] === 1 ? "bullish" : "bearish"}`),
    invSel.sixBM ? `6M BM${invSel.sixLvl.length ? ` ${invSel.sixLvl.join(" / ")}` : ""}` : "",
    invSel.q3BM ? `3M BM${invSel.q3Lvl.length ? ` ${invSel.q3Lvl.join(" / ")}` : ""}` : "",
    ...INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => `${tf} room`),
    invSel.wPat.length ? `W ${invSel.wPat.map(k => `${k}${(m => (m ? ` ≤ ${m}w` : ""))(k === "BM" ? invWMax() : invIhsMax())}`).join(" / ")}` : "",
  ].filter(Boolean).join(" · ") || "no filters";
const invBtSumE = () => {
  const b = invSel.bt,
    st = invBtStop() === "pct" ? (+b.slPct > 0 ? `${+b.slPct}% under the entry` : "") : invBtStop() ? `${+b.buf > 0 ? `${+b.buf}% under` : "at"} the ${{ pat: "weekly pattern low", low: "period low", 100: `${invZ()} 100`, start: `${invZ()} BM start`, U100: "6M 100", Ustart: "6M BM start" }[invBtStop()]}` : "",
    when = { touch: "on a touch", close: "on a weekly close under it", m: "on a monthly close under it", "3m": "on a 3M close under it", "6m": "on a 6M close under it" }[b.trig];
  const tp = invBtTp().map(g => `${Math.round(g.f * 100)}% at ${invBtTpL(1).find(x => x[0] === g.k)[1]}`).join(", ");
  return `${b.ord === "mkt" ? "market order at open" : invBtOn().map(k => invBtOnL(1).find(x => x[0] === k)[1]).join(", ") || "no entry"}${st ? ` · stop ${st}, ${when}` : ""}${tp ? ` · sell ${tp}` : ""}${invBtBe() ? ` · break even at ${invBtTpL(1).find(x => x[0] === invBtBe())[1]}` : ""}${invBtTrail() ? ` · weekly trailing stop from ${invBtTrail() === "entry" ? "the entry" : invBtTpL(1).find(x => x[0] === invBtTrail())[1]}, ${+b.trailBuf > 0 ? `${+b.trailBuf}% under` : "at"} the ${b.trailAt === "body" ? "body" : "wick"}` : ""}${+b.minRatio > 0 ? ` · min ratio 1:${+b.minRatio}${b.minRatioAt === "top" ? " to the highest exit" : ""}` : ""}${+b.minUp > 0 ? ` · min +${+b.minUp}% potential${b.minUpAt === "top" ? " to the highest exit" : ""}` : ""}${+b.minPx > 0 ? ` · price from ${+b.minPx}` : ""}${+b.minAge > 0 ? ` · listed ${+b.minAge}y` : ""}${+b.minRun > 0 ? ` · run-up from ${+b.minRun}%` : ""}`;
};
let invBtIdx, // undefined: not loaded, null: none there
  invBtBusy = false; // the list is loading
function invBtPaint() {
  const el = $("#invBt");
  if (!el) return;
  if (invBtIdx === undefined) {
    invBtIdx = null;
    invBtBusy = true;
    invBtIndex()
      .catch(() => null)
      .then(j => ((invBtBusy = false), (invBtIdx = j), invBtPaint(), invBtResPaint()));
  }
  const list = (invBtIdx || []).filter(r => r.markets.some(m => m === "TEST" || invSel.mkts.includes(m)));
  const wasOpen = !!el.querySelector("#invBtList")?.open, // the list stays as it was left, closed at first
    miss = invBtIdx ? invSel.mkts.filter(m => !invBtIdx.some(r => r.markets.includes(m))) : [],
    sum = $("#invFoldT > summary .sumval"),
    ddOpen = $("#invBtMkts")?.open;
  if (sum) sum.textContent = invBtSumT(list.length);
  el.innerHTML = `<div class="fields" style="margin-bottom:10px"><div class="f wide"><span>Markets</span><details class="invdd" id="invBtMkts"${ddOpen ? " open" : ""}><summary>${invSel.mkts.map(k => INV_MKT[k]).join(", ")}</summary><div class="invddp fpopts">${Object.entries(INV_MKT).map(([k, l]) => `<button type="button" class="fpi ${invSel.mkts.includes(k) ? "on" : ""}" data-invbtmkt="${k}" aria-pressed="${invSel.mkts.includes(k)}"><span class="fpck">${invSel.mkts.includes(k) ? "✓" : ""}</span><b>${l}</b></button>`).join("")}</div></details></div>
      <div class="f wide"><span>Period</span><div class="segs" role="radiogroup" aria-label="Period">${INV_BT_SPAN.map(([k, l]) => `<label class="seg"><input type="radio" name="invBtSpan" value="${k}" ${invSel.bt.span === k ? "checked" : ""}/><span>${l}</span></label>`).join("")}</div></div>
      ${invSel.bt.span === "custom" ? `<div class="f"><span>From</span><input type="date" name="invBtFrom" value="${esc(invSel.bt.from)}" aria-label="Period from"/></div><div class="f"><span>Until</span><input type="date" name="invBtTo" value="${esc(invSel.bt.to)}" aria-label="Period until"/></div>` : ""}
      <div class="f"><span>Capital</span><input type="number" name="invBtCap" data-k="cap" min="0" step="any" inputmode="decimal" placeholder="5000" value="${esc(String(invSel.bt.cap))}" aria-label="Capital" title="The account the entries are taken with, in the stocks' own currency. Empty: no account (an amount per position still works)"/></div>
          <div class="f railwide"><span>Max per position</span><div style="display:flex;gap:6px"><input type="number" name="invBtCap" data-k="maxPer" min="0" step="any" inputmode="decimal" placeholder="${invSel.bt.unit === "pct" ? "20" : "1000"}" value="${esc(String(invSel.bt.maxPer))}" style="flex:1;min-width:0" aria-label="Max per position" title="Each entry buys as many whole shares as this allows. Empty: the whole capital. Without a capital: every entry gets this amount"/><select name="invBtUnit" aria-label="Max per position in" style="width:auto">${[["amt", "amount"], ["pct", "%"]].map(([k, l]) => `<option value="${k}" ${invSel.bt.unit === k ? "selected" : ""}>${l}</option>`).join("")}</select></div></div>
          <div class="f"><span>Go over by (%)</span><input type="number" name="invBtCap" data-k="over" min="0" step="any" inputmode="decimal" placeholder="0" value="${esc(String(invSel.bt.over))}" aria-label="Go over the max per position by, in %" title="To buy one share more than the max per position allows (also the first one), the position may go this much over it. Example: 500 per position, 10%: a 505 stock buys 1 share; a 110 stock buys 5 (550), a 120 stock still 4 (5 would be 600). The cash still has to cover it"/></div>
          ${+invSel.bt.cap > 0 && invSel.bt.limit ? `<div class="f railwide"><span>Add to the account</span><div style="display:flex;gap:6px"><input type="number" name="invBtCap" data-k="add" min="0" step="any" inputmode="decimal" placeholder="0" value="${esc(String(invSel.bt.add))}" style="flex:1;min-width:0" aria-label="Amount added to the account" title="Money put into the account at each interval, from the first entry on. A max per position in % then counts over the capital and what was added so far"/><select name="invBtEvery" aria-label="Added every" style="width:auto">${INV_BT_EVERY.map(([k, l]) => `<option value="${k}" ${invSel.bt.every === k ? "selected" : ""}>every ${l}</option>`).join("")}</select></div></div>` : ""}
          ${+invSel.bt.cap > 0 ? `<div class="f"><span>When the cash is out</span><div class="segs"><label class="seg" title="On: an entry is skipped when the account has no cash left for it. Off: every entry is taken at the size per position, as if the cash never runs out"><input type="checkbox" id="invBtLimit" ${invSel.bt.limit ? "checked" : ""}/><span>Skip entries</span></label></div></div>` : ""}</div>
    ${
      !invLocal && (!invBtIdx || !list.length)
        ? `<p class="hint">${invBtIdx ? "" : invBtBusy ? "Loading the candles…" : "The candles for the Backtest could not be loaded."}${invBtIdx && !list.length ? "No candles for these markets yet." : ""}</p>`
        : !invBtIdx
        ? `<p class="hint">No local candles yet. Download them first: <code>node scripts/candles_fetch.mjs</code></p>`
        : !list.length
          ? `<p class="hint">No local candles for ${invSel.mkts.map(k => INV_MKT[k]).join(", ")}: <code>node scripts/candles_fetch.mjs ${invSel.mkts.join(" ")}</code></p>`
          : `${miss.length ? `<p class="hint">No local candles for ${miss.map(k => INV_MKT[k]).join(", ")} yet: <code>node scripts/candles_fetch.mjs ${miss.join(" ")}</code></p>` : ""}
    <details class="subsec" id="invBtList"${wasOpen ? " open" : ""}><summary><span>Tickers</span><span class="sumval">${list.length}</span></summary><div class="invscanlist"><table class="invtab"><thead><tr><th>Ticker</th><th>Company</th></tr></thead><tbody>
      ${list.map(r => `<tr><td><b>${esc(r.t)}</b></td><td class="c-name">${esc(r.n)}</td></tr>`).join("")}</tbody></table></div></details>`
    }`;
  el.querySelectorAll("[data-invbtmkt]").forEach(b => (b.onclick = () => {
    const k = b.dataset.invbtmkt,
      on = invSel.mkts.includes(k);
    if (on && invSel.mkts.length === 1) return; // the last market ticked stays ticked
    invSel.mkts = Object.keys(INV_MKT).filter(m => (m === k ? !on : invSel.mkts.includes(m)));
    invSave(), invBtPaint(), invBtResPaint();
    if ($("#invBtMkts")) $("#invBtMkts").open = true; // still picking
  }));
  el.querySelectorAll('input[name="invBtCap"]').forEach(i => (i.onchange = () => ((invSel.bt[i.dataset.k] = i.value), invSave(), invBtPaint(), invBtResPaint())));
  if (el.querySelector("#invBtLimit")) el.querySelector("#invBtLimit").onchange = e => ((invSel.bt.limit = e.target.checked), invSave(), invBtPaint(), invBtResPaint());
  el.querySelectorAll('select[name="invBtEvery"]').forEach(i => (i.onchange = () => ((invSel.bt.every = i.value), invSave(), invBtPaint(), invBtResPaint())));
  el.querySelectorAll('select[name="invBtUnit"]').forEach(i => (i.onchange = () => ((invSel.bt.unit = i.value), invSave(), invBtPaint(), invBtResPaint())));
  el.querySelectorAll('input[name="invBtSpan"]').forEach(i => (i.onchange = () => ((invSel.bt.span = i.value), invSave(), invBtPaint(), invBtResPaint())));
  for (const k of ["from", "to"]) {
    const i = el.querySelector(`input[name="invBt${k === "from" ? "From" : "To"}"]`);
    if (i) i.onchange = () => ((invSel.bt[k] = i.value), invSave(), invBtPaint(), invBtResPaint());
  }
}

// the entries: every ticker of the list, its periods valid under Analysis, PhaseA.entries inside them; within the
// period tested. Runs again when a filter, the tickers, the period or the entries change.
let invBtRes = { memo: null };
let invBtKind = ""; // the entries list: only this entry pattern (a row's kind; "" = all)
let invBtSort = { k: "t", d: -1 }; // the entries list: the column it goes by, and which way (-1 highest first)
// an entry pattern's name (a row's kind)
const invBtKindL = k => ({ IHS: "W IHS", BM: "W BM", FS: `${invZ()} FS`, 100: `${invZ()} 100`, UFS: "6M FS", U100: "6M 100", MKT: "Market" })[k] || k;
// The run-up before an entry at t: from the lowest low in the 5 years before the high, to the highest high of the 5
// years before t, in %
const invRunUp = (wk, t) => {
  const Y5 = 5 * 365.25 * 864e5;
  let h = -1;
  for (let i = wk.length - 1; i >= 0 && wk[i].t >= t - Y5; i--) if (wk[i].t < t && (h < 0 || wk[i].h > wk[h].h)) h = i;
  if (h < 0) return 0;
  let lo = Infinity;
  for (let i = h; i >= 0 && wk[i].t >= wk[h].t - Y5; i--) lo = Math.min(lo, wk[i].l);
  return lo > 0 ? (wk[h].h / lo - 1) * 100 : 0;
};
const invBtStockOk = d => {
  const px = Math.max(0, +invSel.bt.minPx || 0),
    age = Math.max(0, +invSel.bt.minAge || 0) * 365.25 * 864e5,
    run = Math.max(0, +invSel.bt.minRun || 0);
  return !px && !age && !run ? null : e => e.px >= px && e.t - d.wk[0].t >= age && (!run || invRunUp(d.wk, e.t) >= run);
};
const invBtMemo = () => JSON.stringify([+invSel.bt.minPx || 0, +invSel.bt.minAge || 0, +invSel.bt.minRun || 0, invSel.six, invSel.sixBM, invSel.sixLvl, invSel.q3BM, invSel.q3Lvl, invSel.ms, invSel.room, INV_ROOM_TF.map(invLegs), invSel.wPat, invSel.wFirst, invPatKey(), invSel.mkts, invSel.bt.span, invSel.bt.from, invSel.bt.to, invBtOn(), invSel.bt.ord, invBtTrail(), invSel.bt.trailAt, +invSel.bt.trailBuf || 0, invBtStop(), invSel.bt.slPct, invSel.bt.buf, invSel.bt.trig, invBtTp(), +invSel.bt.minRatio || 0, +invSel.bt.minUp || 0, invSel.bt.minUpAt, invSel.bt.minRatioAt, invBtBe()]);
// What the Trade section asks of PhaseA.entries for a ticker's candles and its valid periods (the backtest, and the
// Screener's open entries). The weekly zone: only of the patterns ticked; the weekly patterns are only searched for
// when an entry needs them and a period is there to trade in
function invBtOpts(d, ps) {
  const tp = invBtTp(),
    has = k => invBtBe() === k || invBtTrail() === k || tp.some(g => g.k === k),
    on = invBtOn().flatMap(k => (k === "W" ? ["IHS", "BM"].filter(p => invSel.wPat.includes(p)) : [k])),
    wOn = ps.length && invSel.bt.ord !== "mkt" && on.some(k => k === "IHS" || k === "BM");
  return { on, spans: !wOn ? [] : (s => (INV_ROOM_TF.some(tf => invSel.room[tf]) ? PhaseA.afterCS(s, INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => invRoom(d, tf))) : s))(((d.wkAllM ||= {})[invPatKey()] ||= PhaseA.weekly(d.wk, ["BM", "IHS"], invWMaxes(), invRevOpts()))), mkt: invSel.bt.ord === "mkt", trail: invBtTrail(), trailBody: invSel.bt.trailAt === "body", trailBuf: Math.max(0, +invSel.bt.trailBuf || 0), stop: invBtStop(), pct: +invSel.bt.slPct || 0, buf: Math.max(0, +invSel.bt.buf || 0), trig: invSel.bt.trig, six: INV_BT_TRIG_N[invSel.bt.trig] ? ((d.mN ||= {})[invSel.bt.trig] ||= PhaseA.months(d.mo, INV_BT_TRIG_N[invSel.bt.trig])) : [], tp, be: invBtBe(), minRatio: Math.max(0, +invSel.bt.minRatio || 0), minUp: Math.max(0, +invSel.bt.minUp || 0), ok: invBtStockOk(d), minUpTop: invSel.bt.minUpAt === "top", minRatioTop: invSel.bt.minRatioAt === "top", lv: { MCS: has("MCS") ? invRoom(d, "M").csAt : [], "3MCS": has("3MCS") ? invRoom(d, "3M").csAt : [], BOC3: has("BOC3") ? (d.boc3 ||= PhaseA.bocs(d.mo, 3)) : [] } };
}
// The Screener with a trade plan (user, 2026-12-09): of the tickers valid now, only the ones with an entry open now
// that passes the Trade section's checks (its stop, the min requirements, the stock filters), from their candles (the
// backtest's). invScanTr: { key, res: { ticker: the entry (PhaseA.entries' next) | null }, done, total, loading, err }
let invScanTr = null;
const invScanTrOn = () => invSel.bt.ord === "mkt" || invBtOn().length > 0;
async function invScanTrade(ents, zs) {
  const hits = [...ents, ...zs],
    key = JSON.stringify([invBtMemo(), invScan.mkt, ents.map(h => h.t), zs.map(h => h.t)]);
  if (invScanTr?.key === key) return;
  const run = (invScanTr = { key, res: {}, fresh: {}, done: 0, total: hits.length, loading: true }),
    rows = k => k.map(([t, o, h, l, c]) => ({ t, o, h, l, c })),
    idx = invBtIdx || (await invBtIndex().catch(() => null));
  if (invScanTr !== run) return;
  if (!idx) return void ((run.loading = false), (run.err = true), invScanPaint());
  invBtIdx ||= idx;
  for (let i = 0; i < hits.length; i += 12) {
    await Promise.all(
      hits.slice(i, i + 12).map(async h => {
        const it = idx.find(r => r.t === h.t);
        if (it && !invData[h.t]?.wk) {
          const j = await invBtCandles(it).catch(() => null);
          if (j) invData[h.t] = { wk: rows(j.wk), mo: rows(j.mo), name: j.name, cur: j.cur, res: {} };
        }
      })
    );
    if (invScanTr !== run) return;
    for (const h of hits.slice(i, i + 12)) {
      const d = invData[h.t];
      if (i + hits.slice(i, i + 12).indexOf(h) < ents.length) {
        const ps = d?.wk?.length ? invValid(d, invSel.sixLvl) : [];
        run.res[h.t] = (ps.length && PhaseA.entries(d.wk, ps, { ...invBtOpts(d, ps), next: true }).find(e => e.next)) || null;
      } else run.fresh[h.t] = !d?.wk?.length || invScanFresh(d, h.ps[0].from);
      run.done++;
    }
    invScanPaint();
    await new Promise(r => setTimeout(r));
    if (invScanTr !== run) return;
  }
  run.loading = false;
  invScanPaint();
}
// At the zone and still waiting (user, 2026-12-09: a 2022 touch that ran and came back "has left the station"; "it
// should be looking for a pattern after price trading lower (new action)"): no weekly pattern (of the ones ticked) has
// formed at or after the period's lowest low yet, so the next one is the first after the low. One that had its pattern
// only counts again after a new low
function invScanFresh(d, from) {
  let lo = null;
  for (const w of d.wk) if (w.t + 7 * 864e5 > from && (!lo || w.l <= lo.l)) lo = w;
  return !lo || !PhaseA.weekly(d.wk, invSel.wPat, invWMaxes(), invRevOpts()).some(q => q.low >= lo.t);
}
async function invBtRun() {
  const run = (invBtRes = { memo: invBtMemo(), loading: true, done: 0, total: 0, rows: [] }),
    stale = () => invBtRes !== run,
    rows = k => k.map(([t, o, h, l, c]) => ({ t, o, h, l, c })),
    [t0, t1] = invBtPeriod(),
    list = (invBtIdx || []).filter(r => r.markets.some(m => m === "TEST" || invSel.mkts.includes(m)));
  run.total = list.length;
  invBtResPaint();
  const load = async it => {
    if (invData[it.t]?.wk) return;
    const j = await invBtCandles(it).catch(() => null);
    if (j) invData[it.t] = { wk: rows(j.wk), mo: rows(j.mo), name: j.name, cur: j.cur, res: {} };
  };
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    // the candles come in a dozen at a time
    if (i % 12 === 0) {
      await Promise.all(list.slice(i, i + 12).map(load));
      if (stale()) return;
    }
    const d = invData[it.t];
    const ps = d?.wk?.length ? invValid(d, invSel.sixLvl) : [];
    if (ps.length)
      for (const e of PhaseA.entries(d.wk, ps, invBtOpts(d, ps))) {
        // out: the price it counts at: what was sold at the take-profit levels, the rest where it was stopped, else
        // at the last close
        const now = d.wk[d.wk.length - 1].c;
        if (e.t >= t0 && e.t < t1) run.rows.push({ ...e, tk: it.t, name: d.name, now, out: (e.parts || []).reduce((m, q) => m + q.f * q.px, 0) + (e.rem ?? 1) * (e.xt != null ? e.xp : now) });
      }
    if (++run.done % 10 === 0) {
      invBtResPaint();
      await new Promise(r => setTimeout(r));
      if (stale()) return;
    }
  }
  run.loading = false;
  invBtResPaint();
}
// the dashboard over the entries, built like the journal's (tiles, outcomes, charts; its chart box is not a .cbody,
// which the journal's own resize handler redraws). No exit yet: every entry is
// still running, so it shows the running result in price %. pl(e) -> its result as a fraction
// the account over time: its cash and its positions at each week's close, about monthly, from the first buy
// (no capital: the profit of the positions, from 0)
// a position's price at time T (c: the weekly close then): what was sold by then at its price, the rest at c
const invBtAt = (e, T, c) => {
  let v = 0,
    r = 1;
  for (const q of e.parts || []) if (q.t <= T) (v += q.f * q.px), (r -= q.f);
  return v + r * (e.xt != null && T >= e.xt ? e.xp : c);
};
// The index itself to compare the account with (candles_fetch.mjs lists it under market BENCH). invBench: undefined
// not asked for yet, null none, else { n, wk }
let invBench;
const invBenchLoad = () => {
  if (invBench !== undefined || !invBtIdx) return;
  const it = invBtIdx.find(r => r.markets.includes("BENCH"));
  invBench = null;
  if (it) invBtCandles(it).then(d => d?.wk?.length && ((invBench = { n: it.n, wk: d.wk }), invBtResPaint())).catch(() => {});
};
// the same money in the index: the capital at the first buy, each amount added on its day, at that week's close.
// -> T => its value then; null: no index, or its candles don't go back that far
const invBenchFn = sim => {
  const wk = invBench?.wk,
    t0 = Math.min(...sim.taken.map(e => e.t));
  if (!wk || !sim.cap || !(wk[0][0] <= t0)) return null;
  const at = T => wk[Math.max(0, wk.findLastIndex(r => r[0] <= T))][4],
    buys = [{ t: t0, sh: sim.cap / at(t0) }];
  if (sim.add) for (let k = 1, t; (t = sim.add.from + k * sim.add.every) <= Date.now(); k++) buys.push({ t, sh: sim.add.amt / at(t) });
  return T => buys.reduce((m, b) => (b.t <= T ? m + b.sh : m), 0) * at(T);
};
function invBtCurve(sim) {
  const pos = [...sim.taken].sort((a, b) => a.t - b.t).map(e => ({ e, wk: invData[e.tk]?.wk || [], i: 0 })),
    now = Date.now(),
    t0 = pos[0].e.t,
    step = Math.max(30 * 864e5, (now - t0) / 240),
    sg = x => `${x > 0 ? "+" : ""}${invMoney(x)}`,
    pts = [{ v: sim.cap, d: 0, b: sim.bench ? sim.cap : undefined, x: invDay(t0).slice(0, 7), tip: `Start · ${invMoney(sim.cap)}` }];
  for (let T = t0 + step; ; T += step) {
    const last = T >= now;
    const d = sim.dep(T), // added by then
      put = sim.cap + d;
    let v = put;
    for (const q of pos) {
      if (q.e.t > T) break;
      while (q.i + 1 < q.wk.length && q.wk[q.i + 1].t <= T) q.i++;
      v += q.e.sh * ((last ? q.e.out : invBtAt(q.e, T, q.wk[q.i]?.c ?? q.e.px)) - q.e.px);
    }
    const day = invDay(Math.min(T, now)),
      bv = sim.bench ? sim.bench(Math.min(T, now)) : undefined;
    pts.push({ v, d, b: bv, x: day.slice(0, 7), tip: sim.cap ? `${day} · ${invMoney(v)} (${v >= put ? "+" : ""}${((v / put - 1) * 100).toFixed(1)}%${d ? ` on ${invMoney(put)} put in` : ""})${bv != null ? ` · ${invBench.n} ${invMoney(bv)}` : ""}` : `${day} · ${sg(v)}` });
    if (last) break;
  }
  return pts;
}
// what the account made per calendar year (user, 2026-12-08: "just profit that year"): the gain between the year's
// start and end values, the money added in it left out, over the start value plus half of what was added. The first
// year runs from the first buy, the last one to now. -> barChart rows
function invBtYears(sim) {
  const now = Date.now(),
    pos = sim.taken,
    t0 = Math.min(...pos.map(e => e.t)),
    sg = x => `${x >= 0 ? "+" : "−"}${invMoney(Math.abs(x))}`,
    val = T => {
      let v = sim.cap + sim.dep(T);
      for (const e of pos) {
        if (e.t > T) continue;
        const wk = invData[e.tk]?.wk || [];
        v += e.sh * ((T >= now ? e.out : invBtAt(e, T, wk[Math.max(0, wk.findLastIndex(w => w.t <= T))]?.c ?? e.px)) - e.px);
      }
      return v;
    },
    out = [];
  for (let y = new Date(t0).getUTCFullYear(); y <= new Date(now).getUTCFullYear(); y++) {
    const a = Math.max(t0, Date.UTC(y, 0, 1)),
      b = Math.min(now, Date.UTC(y + 1, 0, 1)),
      v0 = a === t0 ? sim.cap : val(a),
      v1 = val(b),
      add = sim.dep(b) - sim.dep(a),
      gain = v1 - v0 - add,
      base = v0 + add / 2,
      n = pos.filter(e => e.t >= a && e.t < b).length,
      part = a === t0 && b === now ? ` (${invDay(a)} to now)` : a === t0 ? ` (from ${invDay(a)})` : b === now ? " (so far)" : "";
    out.push({ v: +(base > 0 ? (gain / base) * 100 : 0).toFixed(1), x: String(y), tip: `${y}${part} · ${sg(gain)} · ${invMoney(v0)} → ${invMoney(v1)}${add ? ` · ${invMoney(add)} added` : ""} · ${n} trade${n === 1 ? "" : "s"} opened` });
  }
  return out;
}
// the Backtest's curve, drawn to fill its panel (redrawn at the box's shape after a paint and on a resize); axis in k / M
let invCurveLast = null;
const invMoneyShort = v => (Math.abs(v) >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `${+(v / 1e3).toFixed(1)}k` : `${Math.round(v)}`);
function invCurveSvg(curve, sim, h, w) {
  invCurveLast = { curve, sim };
  return lineChart(curve, { label: `${sim.cap ? "Account value" : "Profit"} over time`, fmt: invMoneyShort, zero: !sim.cap, h, w });
}
function invFitCurve() {
  const box = document.querySelector("#invBtRes .invcurve");
  if (!box || !invCurveLast || !box.clientWidth) return;
  const w = box.clientWidth < 600 ? Math.max(320, box.clientWidth) : 640; // a phone: drawn at its own size, so the text isn't shrunk
  box.innerHTML = invCurveSvg(invCurveLast.curve, invCurveLast.sim, Math.max(200, Math.round((w * box.clientHeight) / box.clientWidth)), w);
}
addEventListener("resize", () => (clearTimeout(invFitCurve.h), (invFitCurve.h = setTimeout(invFitCurve, 120))));
function invBtDash(es, pl, sim) {
  const n = es.length,
    pls = es.map(pl).sort((a, b) => a - b),
    mid = v => (v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : 0),
    pc = x => `${x > 0 ? "+" : ""}${(x * 100).toFixed(Math.abs(x) >= 10 ? 0 : 1)}%`,
    cls = x => (x > 0 ? "pos" : x < 0 ? "neg" : ""),
    up = pls.filter(x => x > 0).length,
    dn = pls.filter(x => x < 0).length,
    avg = pls.reduce((m, x) => m + x, 0) / n,
    med = mid(pls),
    exits = !!invBtStop() || !!invBtBe() || !!invBtTrail() || invBtTp().length > 0,
    cnt = (l, k) => `<div><dt>${l}</dt><dd class="num">${k} <span class="hint">(${Math.round((k / n) * 100)}%)</span></dd></div>`,
    YR = 365.25 * 864e5,
    now = Date.now(),
    held = es.reduce((m, e) => m + (now - e.t), 0) / n / YR,
    mean = v => (v.length ? v.reduce((m, x) => m + x, 0) / v.length : 0),
    wins = pls.filter(x => x > 0),
    loss = pls.filter(x => x < 0),
    // closed: stopped, out at break even, or all sold (then at its last sale)
    end = e => e.xt ?? (e.why === "tp" && e.parts?.length ? e.parts[e.parts.length - 1].t : null),
    closed = es.filter(e => end(e) != null),
    span = y => (y >= 1 ? `${y.toFixed(1)} years` : `${Math.max(1, Math.round(y * 52))} weeks`),
    curve = sim ? invBtCurve(sim) : null,
    // the biggest drop from a peak of the curve (about monthly points): in money, and of the account when there is one
    // (money added is no gain: the drop is measured without it, against the account at that peak)
    dd = (curve || []).reduce((m, p) => {
      const g = p.v - (p.d || 0);
      if (g > m.pk) (m.pk = g), (m.pv = p.v);
      // as a share: of what the account would be without the drop (its value then plus the drop; with nothing added that is the peak)
      (m.amt = Math.max(m.amt, m.pk - g)), (m.pct = Math.max(m.pct, p.v + m.pk - g > 0 ? (m.pk - g) / (p.v + m.pk - g) : 0));
      return m;
    }, { pk: -Infinity, pv: 0, amt: 0, pct: 0 }),
    // a year's return. Account: compounded from the first buy. No account: the profit over the money in positions,
    // each amount for as long as it was in (a part sold stops counting from its sale)
    yrs0 = sim ? Math.max(1 / 52, (now - Math.min(...es.map(e => e.t))) / YR) : 0,
    inUse = sim && !sim.cap ? es.reduce((m, e) => m + e.sh * e.px * ((e.parts || []).reduce((a, q) => a + q.f * (q.t - e.t), 0) + (e.rem ?? 1) * ((e.xt ?? now) - e.t)), 0) / YR : 0,
    // with money added along the way: the yearly rate at which the capital and each amount added, from its day, grow to the account now
    irr = (V = sim.value) => {
      const { from, every, amt } = sim.add,
        n = Math.floor((now - from) / every),
        f = r => {
          let s = -sim.cap;
          for (let k = 1; k <= n; k++) s -= amt / Math.pow(1 + r, (k * every) / YR);
          return s + V / Math.pow(1 + r, (now - from) / YR);
        };
      let lo = -0.99,
        hi = 10;
      for (let i = 0; i < 60; i++) (m => (f(m) > 0 ? (lo = m) : (hi = m)))((lo + hi) / 2);
      return (lo + hi) / 2;
    },
    rate = V => (sim.added ? irr(V) : V > 0 ? Math.pow(V / sim.cap, 1 / yrs0) - 1 : -1), // an account's yearly return, ending at V
    perYr = !sim ? 0 : sim.cap ? rate(sim.value) : inUse > 0 ? (sim.worth - sim.invested) / inUse : 0,
    // against the index: what the same money came to in it
    bEnd = sim?.bench ? sim.bench(now) : null,
    sgm = x => `${x >= 0 ? "+" : "−"}${invMoney(Math.abs(x))}`,
    // the profit in money: what was sold (at the levels, the stop, break even) and what the open rest stands at now
    tot = sim ? es.reduce((m, e) => m + e.sh * (e.out - e.px), 0) : 0,
    real = sim ? es.reduce((m, e) => m + e.sh * ((e.parts || []).reduce((a, q) => a + q.f * (q.px - e.px), 0) + (e.xt != null ? (e.rem ?? 1) * (e.xp - e.px) : 0)), 0) : 0,
    isBe = x => Math.abs(x) < 5e-4,
    tile = (l, v, c = "", sub = "") => `<div class="tile"><span class="eyebrow">${l}</span><b class="${c}">${v}</b>${sub ? `<small class="hint" style="margin:0">${sub}</small>` : ""}</div>`,
    seg = (k, c, l) => (k ? `<div class="bseg" style="flex:${k};background:${c}" data-tip="${l} · ${k} entr${k > 1 ? "ies" : "y"} (${Math.round((k / n) * 100)}%)"></div>` : ""),
    // per entry year: how many, and their median running result
    yrs = {};
  for (const e of es) (yrs[new Date(e.t).getUTCFullYear()] ||= []).push(pl(e));
  const ys = Object.keys(yrs).sort(),
    byYear = ys.map(y => {
      const v = yrs[y].sort((a, b) => a - b);
      return { v: +((sim ? v.reduce((m, x) => m + x, 0) / v.length : mid(v)) * 100).toFixed(1), x: `${y} (${v.length})`, tip: `Opened in ${y} · average ${pc(v.reduce((m, x) => m + x, 0) / v.length)} · median ${pc(mid(v))} · ${v.length} entr${v.length > 1 ? "ies" : "y"} · ${Math.round((v.filter(x => x > 0).length / v.length) * 100)}% in profit` };
    }),
    perYear = ys.map(y => ({ v: yrs[y].length, x: y, tip: `${y} · ${yrs[y].length} entr${yrs[y].length > 1 ? "ies" : "y"}` })),
    grpEnd = 0;
  const took = es.filter(e => end(e) != null && e.why !== "stop" && e.why !== "trail" && !(e.why === "be" && !(pl(e) > 0))).length,
    stopped = es.filter(e => end(e) != null && e.why === "stop").length,
    trailed = es.filter(e => end(e) != null && e.why === "trail").length;
  return `<div class="ov">
  <div class="ov-left">
    <div class="tiles">${
      sim?.cap
        ? tile("Account now", invMoney(sim.value), "", `<span class="${cls(sim.value - sim.cap - sim.added)}">${sgm(sim.value - sim.cap - sim.added)}</span> on ${invMoney(sim.cap + sim.added)} put in`) +
          tile("Return per year", pc(perYr), cls(perYr), bEnd != null ? `${invBench.n} ${pc(rate(bEnd))}` : `over ${span(yrs0)}`) +
          tile("Max drawdown", pc(-dd.pct), dd.amt ? "neg" : "", `−${invMoney(dd.amt)} from the peak`) +
          tile(exits ? "Win rate" : "In profit", `${Math.round((up / n) * 100)}%`, "", `average per trade ${pc(avg)}`) +
          (sim.luck ? tile("Random order", pc(rate(sim.luck.med)), cls(rate(sim.luck.med)), `${pc(rate(sim.luck.lo))} to ${pc(rate(sim.luck.hi))} per year, 200 runs`) : "")
        : tile(exits ? "Average per trade" : "Average running", pc(avg), cls(avg), `median ${pc(med)}`) +
          tile(exits ? "Win rate" : "In profit", `${Math.round((up / n) * 100)}%`, "", `avg win ${pc(mean(wins))} · avg loss ${pc(mean(loss))}`) +
          (sim
            ? tile("Max drawdown", dd.amt ? `−${invMoney(dd.amt)}` : "0", dd.amt ? "neg" : "", "profit given back from a peak") + tile("Return per year", pc(perYr), cls(perYr), "on the money in positions")
            : tile("Best / worst", `<span style="font-size:17px">${pc(pls[n - 1])} / ${pc(pls[0])}</span>`) + tile("Entries", n, "", `${new Set(es.map(e => e.tk)).size} tickers`))
    }</div>
    ${
      sim
        ? `<small class="hint" style="margin:0">${sim.cap ? `${n} positions` : `Profit <b class="${cls(sim.worth - sim.invested)}">${sim.worth > sim.invested ? "+" : ""}${invMoney(sim.worth - sim.invested)}</b> on ${invMoney(sim.invested)} invested · ${n} positions`}${sim.rows.length - n ? ` · ${sim.rows.length - n} skipped` : ""}${sim.cap ? ` · cash ${invMoney(sim.cash)}` : ""}</small>`
        : ""
    }
    <div class="panel"><span class="eyebrow">${exits ? "Result" : "Running now"}</span>
      <div class="bstack" role="img" aria-label="${up} in profit, ${dn} in loss">${seg(up, "var(--good)", "In profit")}${seg(n - up - dn, "var(--be)", "Break even")}${seg(dn, "var(--bad)", "In loss")}</div>
      <div class="blegend"><span><i style="background:var(--good)"></i>In profit <b class="num">${up}</b> <em>${Math.round((up / n) * 100)}%</em></span>${n - up - dn ? `<span><i style="background:var(--be)"></i>Break even <b class="num">${n - up - dn}</b> <em>${Math.round(((n - up - dn) / n) * 100)}%</em></span>` : ""}<span><i style="background:var(--bad)"></i>In loss <b class="num">${dn}</b> <em>${Math.round((dn / n) * 100)}%</em></span></div>
      <dl class="minis">${sim ? `<div title="Sold: at the take-profit levels, the stop or break even. Still open: the positions not sold yet, at today's price, so it can still change"><dt>Profit sold / still open</dt><dd class="num"><span class="${cls(real)}">${sgm(real)}</span> / <span class="${cls(tot - real)}">${sgm(tot - real)}</span></dd></div>` : `<div><dt>Best / worst</dt><dd class="num">${pc(pls[n - 1])} / ${pc(pls[0])}</dd></div>`}${exits && took ? cnt("Took profit", took) : ""}${exits && stopped ? cnt("Stopped out", stopped) : ""}${trailed ? cnt("Out on the trailing stop", trailed) : ""}${exits ? (closed.length ? `<div><dt>Avg holding time, closed</dt><dd class="num">${span(mean(closed.map(e => (end(e) - e.t) / YR)))}</dd></div>` : "") : `<div><dt>Avg time since entry</dt><dd class="num">${held.toFixed(1)} years</dd></div>`}${invBtStop() && es.some(e => e.sl == null) ? `<div title="The stop set has no price for these entries (the low of the period: an entry in the period's first week; the weekly pattern's low: an entry on a level), so they run without one">${cnt("Entered without a stop", es.filter(e => e.sl == null).length).slice(5)}` : ""}</dl>
    </div>
  </div>
  ${
    sim
      ? `<div class="panel ov-right">
    <span class="eyebrow">${sim.cap ? "Account" : "Positions"}</span><h2>${sim.cap ? "Account value" : "Profit"} over time</h2>
    <p class="hint" style="margin:0">${sim.cap ? `Cash plus every position at its weekly close.${exits ? "" : " No exit yet: nothing is sold, so the cash only goes down."}` : `Every position at its weekly close, against what it cost.${exits ? "" : " No exit yet: nothing is sold."}`}</p>
    ${bEnd != null ? `<div class="blegend" style="margin-top:8px" title="The ${invBench.n} bought with the same money on the same days"><span><i style="background:var(--accent)"></i>Account <b class="num">${invMoney(sim.value)}</b></span><span><i style="background:var(--muted)"></i>${invBench.n}, same money <b class="num">${invMoney(bEnd)}</b></span><span><b class="num ${cls(sim.value - bEnd)}">${invMoney(Math.abs(sim.value - bEnd))} ${sim.value >= bEnd ? "ahead" : "behind"}</b></span></div>` : ""}
    <div class="invcurve" style="flex:1;min-height:240px;position:relative">${invCurveSvg(curve, sim, 340)}</div>
  </div>`
      : `<div class="panel ov-right">
    <span class="eyebrow">By entry year</span><h2>Median running result</h2>
    <p class="hint" style="margin:0">No exit yet: each entry is held until the last close, so older entries have had more time.</p>
    <div style="margin-top:auto">${barChart(byYear, { label: "Median running result by entry year", fmt: v => `${v > 0 ? "+" : ""}${v}%` })}</div>
  </div>`
  }</div>
  <div class="jcharts" style="max-width:820px">
    ${(g => (g.length > 1 ? `<div class="panel"><h2>By entry pattern</h2><table class="trades strades"><thead><tr><th>Setup</th><th class="r">Entries</th><th class="r">${exits ? "Win rate" : "In profit"}</th><th class="r">Average</th>${sim ? `<th class="r">P&amp;L</th>` : ""}</tr></thead><tbody>${g.map(([k, v]) => `<tr><td>${invBtKindL(k)}</td><td class="num r">${v.length}</td><td class="num r">${Math.round((v.filter(e => pl(e) > 0).length / v.length) * 100)}%</td><td class="num r ${cls(mean(v.map(pl)))}">${pc(mean(v.map(pl)))}</td>${sim ? (x => `<td class="num r ${cls(x)}">${sgm(x)}</td>`)(v.reduce((m, e) => m + e.sh * (e.out - e.px), 0)) : ""}</tr>`).join("")}</tbody></table></div>` : ""))(Object.entries(es.reduce((m, e) => ((m[e.kind] ||= []).push(e), m), {})).sort((x, y) => mean(y[1].map(pl)) - mean(x[1].map(pl))))}
    ${sim?.cap ? `<div class="panel"><span class="eyebrow">By calendar year</span><h2>Account result per year</h2><p class="hint" style="margin:0">What the account gained or lost in each year, on its value at the start of that year. Open positions count at their price at the year's end${sim.added ? "; money added is left out" : ""}.</p>${barChart(invBtYears(sim), { label: "Account result per calendar year", fmt: v => `${v > 0 ? "+" : ""}${v}%` })}</div>` : sim ? `<div class="panel"><span class="eyebrow">By the year a trade was opened</span><h2>Average result per trade</h2><p class="hint" style="margin:0">Each trade counts in the year it was bought, with its whole result, wherever it ended (the number of trades in brackets). Not what the account made in that year: that is the curve above.</p>${barChart(byYear, { label: "Average result by entry year", fmt: v => `${v > 0 ? "+" : ""}${v}%` })}</div>` : `<div class="panel"><span class="eyebrow">Activity</span><h2>Entries per year</h2>${barChart(perYear, { label: "Entries per year", fmt: v => v })}</div>`}
  </div>`;
}
// one position on its own chart (fixed: some candles before the entry until a few after the exit, or now): the entry,
// the stop, the take-profit levels, what was sold where, the exit, and on the weekly the pattern entered on (blue).
// From the filters: the 6M BM's FS, 100 and BOC (its legs on the 6M), the M / 3M CS at the entry when room is on, and
// the time the setup was valid (the bar along the bottom)
const invBtPer = e => ((d => (d?.wk ? invValid(d, invSel.sixLvl) : []).find(p => p.key === e.key))(invData[e.tk]));
const INV_BT_POS_TF = { W: [26, 8], M: [18, 3], "3M": [12, 2], "6M": [10, 1] }; // candles before the entry, after the exit
// an entry laid out like the trade form (read only), as the Lab's test trades are: context, trade, exits, result, and
// its chart per timeframe (the one last looked at stays). list: the entries as the table shows them, i: the one open
let invBtPopTf = "W",
  invBtPopKeep = null, // History's timeframe and view, put back when the pop-up closes (its chart is the same one)
  invBtPopAt = null; // { list, i }
function invBtPop(list, i) {
  document.querySelector("#invBtPop")?.remove();
  document.removeEventListener("keydown", invBtPopKey);
  const e = list?.[i];
  if (!e) {
    if (invBtPopKeep) (invSel.tf = invBtPopKeep.tf), (invView = invBtPopKeep.view), (invBtPopKeep = null);
    return void (invBtPopAt = null);
  }
  invBtPopKeep ||= { tf: invSel.tf, view: invView };
  invBtPopAt = { list, i };
  const name = Object.fromEntries(invBtTpL(1)),
    kind = { IHS: "Weekly zone (IHS S1)", BM: "Weekly zone (BM FS)", FS: `${invZ()} FS`, 100: `${invZ()} 100`, UFS: "6M FS", U100: "6M 100", MKT: "Market order at open" }[e.kind],
    f2 = v => v.toFixed(2),
    pc = v => `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`,
    rel = v => pc(v / e.px - 1),
    pl = e.out / e.px - 1,
    oc = e.xt == null ? "open" : e.why === "be" && !e.parts ? "be" : pl > 0 ? "win" : pl < 0 ? "loss" : "be",
    ro = (l, v) => `<label class="f"><span>${l}</span><input type="text" readonly value="${esc(String(v))}"></label>`,
    // the exits, like the journal's rows: the share, the price, the date, at what
    // (with a position size: the whole shares sold, as PhaseA.portfolio splits them)
    shN = f => Math.round((e.sh || 0) * f),
    exits = [...(e.parts || []).map(q => [q.f, q.px, q.t, name[q.k]]), ...(e.why === "stop" || e.why === "be" || e.why === "trail" ? [[e.rem ?? 1, e.xp, e.xt, e.why === "be" ? "Break even" : e.why === "trail" ? "Trailing stop" : "Stop loss"]] : [])],
    left = e.xt == null ? (e.rem ?? 1) : 0,
    // still open: the levels it has yet to sell at (lowest first, after the ones sold), with the shares the plan sells
    // there, rounded as PhaseA.portfolio rounds the sales
    plan = (() => {
      if (e.xt != null || !left) return [];
      const tps = e.tps || [],
        done = (e.parts || []).length;
      let cum = tps.slice(0, done).reduce((m, g) => m + g.f, 0);
      return tps.slice(done).map(g => {
        const n = shN(cum + g.f) - shN(cum);
        cum += g.f;
        return [e.sh ? n / e.sh : g.f, g.px, null, name[g.k]];
      });
    })(),
    exRow = ([f, px, t, how]) => `<div class="exrow" style="grid-template-columns:${e.sh ? "90px " : ""}110px 130px 150px minmax(0,1fr);grid-template-areas:'${e.sh ? "s " : ""}a b c d'">${e.sh ? `<label style="grid-area:s"><span>Shares ${t == null ? "to sell" : "sold"}</span><input type="text" readonly value="${shN(f)}"></label>` : ""}<label style="grid-area:a"><span>% of position</span><input type="text" readonly value="${+(f * 100).toFixed(1)}"></label><label style="grid-area:b"><span>Price</span><input type="text" readonly value="${f2(px)} (${rel(px)})"></label><label style="grid-area:c"><span>Date</span><input type="text" readonly value="${t == null ? "Not yet" : invDay(t)}"></label><div class="exhow"><span>Exit strategy</span><input type="text" readonly value="${how}"></div></div>`,
    el = document.createElement("div");
  el.className = "sheet";
  el.id = "invBtPop";
  el.innerHTML = `<div class="scrim" data-x></div><div class="sheet-inner" role="dialog" aria-modal="true" aria-labelledby="invBtPopT" tabindex="-1" style="width:min(100%,1040px)">
    <form onsubmit="return false" autocomplete="off">
      <div class="formhead"><span class="chip">Backtest</span><h3 id="invBtPopT">${esc(e.tk)} long</h3><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}<b class="num">${pc(pl)}</b></span>
        <span class="row" style="gap:6px;align-items:center"><button type="button" class="btn small ghost" data-step="1" ${i >= list.length - 1 ? "disabled" : ""}>‹ Prev</button><small class="hint" style="margin:0">${list.length - i} / ${list.length}</small><button type="button" class="btn small ghost" data-step="-1" ${i <= 0 ? "disabled" : ""}>Next ›</button></span>
        <span class="fhr"><button type="button" class="btn small ghost" data-hist>Open in History</button> <button type="button" class="btn small ghost closex" data-x>Close</button></span></div>
      <fieldset><legend>Chart</legend>
        <div class="segs" role="radiogroup" aria-label="Candles" style="margin-bottom:8px;display:flex;align-items:center;gap:6px">${Object.keys(INV_BT_POS_TF).map(k => `<label class="seg"><input type="radio" name="invBtPopTf" value="${k}" ${invBtPopTf === k ? "checked" : ""}><span>${k}</span></label>`).join("")}<small id="invInfo" class="hint num" style="margin:0 0 0 10px">Scroll to zoom · drag to move · double-click to reset</small></div>
        <div id="invChartBox" style="touch-action:none;cursor:crosshair;user-select:none"></div></fieldset>
      <fieldset><legend>Trade</legend><div class="fields">
        ${ro("Entry week", invDay(e.t))}${ro("Entry on", kind)}${ro("Entry", f2(e.px))}${ro("Initial stop", e.sl == null ? "None" : `${f2(e.sl)} (${rel(e.sl)})`)}
        ${e.sh != null ? ro("Shares bought", e.skip ? `Not taken (${{ held: "already held", full: "max positions", cash: "no cash", small: "max per position under one share" }[e.skip]})` : `${e.sh} · ${invMoney(e.cost)}`) : ""}${e.sh ? ro("P&L", `${e.out > e.px ? "+" : ""}${invMoney(e.sh * (e.out - e.px))}`) : ""}
      </div></fieldset>
      ${
        exits.length || plan.length
          ? `<fieldset><legend>Exits</legend>
        ${exits.map(exRow).join("")}
        ${left > 0 ? `<p class="hint" style="margin:8px 0 0">${e.sh ? `${shN(left)} shares (${+(left * 100).toFixed(1)}%)` : `${+(left * 100).toFixed(1)}%`} still open, at ${f2(e.now)} now (${rel(e.now)}).${plan.length ? " The plan for them:" : ""}</p>` : ""}
        ${plan.map(exRow).join("")}
        ${left > 0 && (e.sl != null || e.be != null) ? `<p class="hint" style="margin:8px 0 0">${e.be != null ? `The stop is at break even (${f2(e.px)}) since ${invDay(e.be)}` : `The stop at ${f2(e.sl)} (${rel(e.sl)})`} sells what is still open when it is hit.</p>` : ""}
      </fieldset>`
          : ""
      }
      <div style="height:20px"></div>
    </form></div>`;
  document.body.appendChild(el);
  el.querySelectorAll("[data-x]").forEach(b => (b.onclick = () => invBtPop()));
  el.querySelectorAll("[data-step]").forEach(b => (b.onclick = () => invBtPop(list, i + +b.dataset.step)));
  // the moving chart, as in History: this entry's period (its 6M BM) and the entry's own levels on top
  const d = invData[e.tk],
    per = invBtPer(e) || null,
    draw = () => {
      const box = el.querySelector("#invChartBox");
      if (!d?.wk?.length) return void (box.innerHTML = `<p class="hint">No candles.</p>`);
      (invSel.tf = invBtPopTf), (invView = null);
      (box.innerHTML = invPlot(d, per, e)), invPlotBind(d, per, e);
    };
  draw();
  el.querySelectorAll('input[name="invBtPopTf"]').forEach(r => (r.onchange = () => ((invBtPopTf = r.value), draw())));
  el.querySelector("[data-hist]").onclick = () => (invBtPop(), (invSel.t = e.tk), (invSel.per = e.key), (invPerNow = false), (invView = null), (invSel.view = "ticker"), invSave(), invRender(), window.scrollTo(0, 0));
  document.addEventListener("keydown", invBtPopKey);
  el.querySelector(".sheet-inner").focus();
}
// Esc closes; the arrows step as Prev / Next do (left: the entry before it in time)
function invBtPopKey(ev) {
  const p = invBtPopAt;
  if (!p) return;
  if (ev.key === "Escape") invBtPop();
  else if ((ev.key === "ArrowLeft" || ev.key === "ArrowRight") && !/^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) {
    const j = p.i + (ev.key === "ArrowLeft" ? 1 : -1);
    if (j >= 0 && j < p.list.length) invBtPop(p.list, j);
  }
}
let invBtResH = 0; // the results' height before a repaint of the whole view emptied them
function invBtResPaint() {
  const el = $("#invBtRes");
  if (!el) return;
  const hint = !invBtIdx ? "" : invSel.bt.ord !== "mkt" && !invBtOn().length ? "Tick an entry above." : !invFilterOn() ? "Turn on a filter in Analysis: the entry is taken inside the times it is valid." : "";
  if (hint || !invBtIdx) return void (el.innerHTML = `<div class="panel"><h2>Entries</h2><p class="hint">${hint || "No local candles yet."}</p></div>`);
  if (invBtRes.memo !== invBtMemo()) return void invBtRun();
  const R = invBtRes,
    es = [...R.rows].sort((a, b) => b.t - a.t),
    name = { IHS: "W IHS", BM: "W BM", FS: `${invZ()} FS`, 100: `${invZ()} 100`, UFS: "6M FS", U100: "6M 100", MKT: "Market" },
    MAX = 400,
    // no exit yet: every entry is still running, at the last close
    pl = e => e.out / e.px - 1,
    pct = x => `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}%`,
    tpOn = invBtTp().length > 0,
    tpName = Object.fromEntries(invBtTpL(1)),
    col = x => (x > 0 ? "var(--good)" : x < 0 ? "var(--bad)" : "inherit");
  // capital set: the entries taken with that account (PhaseA.portfolio); no capital (or its limit off) but an amount
  // per position: every entry gets that amount (no account to run out). The dashboard is over the positions taken
  const b = invSel.bt,
    cap0 = +b.cap > 0 ? +b.cap : 0,
    per = +b.maxPer > 0 ? (b.unit === "pct" ? (cap0 * b.maxPer) / 100 : +b.maxPer) : 0,
    // the account limits the entries only with "Skip entries" on; off: an amount per position, as without capital
    cap = b.limit ? cap0 : 0,
    amt = cap ? 0 : per;
  let sim = null,
    list = es;
  if ((cap || amt) && es.length && !R.loading) {
    const a = cap ? invBtAdd() : null,
      po = { capital: cap || Infinity, maxPer: !cap ? amt : per || cap, over: (+b.over || 0) / 100, add: a && { ...a, to: Date.now() }, pct: a && b.unit === "pct" && +b.maxPer > 0 ? b.maxPer / 100 : 0 },
      pf = PhaseA.portfolio(R.rows, po),
      added = pf.added || 0,
      taken = pf.rows.filter(x => !x.skip),
      invested = taken.reduce((m, x) => m + x.cost, 0),
      worth = taken.reduce((m, x) => m + x.sh * x.out, 0); // what the positions came to: sold at the stop, else now
    // added: the money put in along the way; dep(T): how much of it by T
    sim = { cap, invested, worth, cash: pf.cash, rows: pf.rows, taken, added, add: a && { ...a, from: pf.from }, dep: T => (a ? a.amt * Math.max(0, Math.floor((Math.min(T, Date.now()) - pf.from) / a.every)) : 0), value: cap ? cap + added + worth - invested : worth };
    list = [...pf.rows].sort((x, y) => y.t - x.t);
    if (cap && taken.length) invBenchLoad(), (sim.bench = invBenchFn(sim));
    // was the order lucky? entries of the same week taken in random order, 200 times: the account's end each time
    // (only when the account had to pass on an entry; a fixed seed, so the figures stand still)
    if (cap && pf.rows.some(x => x.skip && x.skip !== "held")) {
      const key = JSON.stringify([R.memo, { ...po, add: a }]);
      if (R.luck?.key !== key) {
        let s = 1;
        const rnd = () => ((s = (s + 0x6d2b79f5) | 0), (t => ((t ^= t + Math.imul(t ^ (t >>> 7), t | 61)), ((t ^ (t >>> 14)) >>> 0) / 4294967296))(Math.imul(s ^ (s >>> 15), s | 1))),
          vs = Array.from({ length: 200 }, () => (q => q.rows.reduce((m, x) => m + x.sh * (x.out - x.px), cap + (q.added || 0)))(PhaseA.portfolio(R.rows, { ...po, rnd }))).sort((x, y) => x - y);
        R.luck = { key, lo: vs[0], med: (vs[99] + vs[100]) / 2, hi: vs[199] };
      }
      sim.luck = R.luck;
    }
  }
  // the open strategy's card keeps this result (only of the strategy as saved); win null: nothing closed yet
  const mine = invSel.sets[invSetCur()];
  if (mine && !R.loading && !invSetEdited(mine)) {
    const rs = sim ? sim.taken : es,
      closed = rs.filter(e => e.xt != null),
      was = invBtLast[mine.name],
      now = { n: rs.length, win: closed.length ? closed.filter(e => pl(e) > 0).length / closed.length : null, avg: rs.length ? rs.reduce((m, e) => m + pl(e), 0) / rs.length : 0 };
    if (!was || was.n !== now.n || was.win !== now.win || was.avg !== now.avg) (invBtLast[mine.name] = { ...now, at: Date.now() }), invBtLastSave();
  }
  el.style.minHeight = R.loading ? `${Math.max(el.offsetHeight, invBtResH)}px` : "";
  const SKIP = { held: "already held", full: "max positions", cash: "no cash", small: "max per position under one share" },
    dash = !es.length || R.loading ? "" : !sim ? invBtDash(es, pl) : sim.taken.length ? invBtDash(sim.taken, pl, sim) : `<div class="panel"><p class="hint">No position could be taken: the ${cap ? "capital or the " : ""}max per position doesn't buy one share.</p></div>`;
  // while it runs: only the count moves (the dashboard waits for the whole list)
  if (dash) requestAnimationFrame(invFitCurve);
  // the list by the column picked (a click on its header; again: the other way). An entry without the figure (skipped,
  // no stop, no level) goes last either way
  const riskOf = e => (e.sl != null ? 1 - e.sl / e.px : 0),
    gainOf = e => (f => (f > 0 ? e.tps.reduce((m, g) => m + g.f * (g.px / e.px - 1), 0) / f : 0))((e.tps || []).reduce((m, g) => m + g.f, 0)),
    SORT = {
      t: e => e.t,
      tk: e => e.tk,
      kind: e => `${name[e.kind]} ${e.lvl}`,
      res: pl,
      pnl: e => (e.skip ? null : e.sh * (e.out - e.px)),
      px: e => e.px,
      risk: e => riskOf(e) || null,
      gain: e => gainOf(e) || null,
      ratio: e => (riskOf(e) > 0 && gainOf(e) > 0 ? gainOf(e) / riskOf(e) : null),
      exits: e => (e.parts ? e.parts.length : 0) * 10 + (e.xt == null ? 0 : e.why === "be" ? 1 : e.why === "trail" ? 2 : 3),
      held: e => (e.xt ?? Date.now()) - e.t,
    },
    sv = SORT[invBtSort.k] || SORT.t,
    th = (k, l, r, ti) => `<th${r ? ` class="r"` : ""} data-sort="${k}" tabindex="0" role="button" style="cursor:pointer"${ti ? ` title="${ti}"` : ""} aria-sort="${invBtSort.k === k ? (invBtSort.d < 0 ? "descending" : "ascending") : "none"}">${l}${invBtSort.k === k ? (invBtSort.d < 0 ? " ▾" : " ▴") : ""}</th>`;
  list = list
    .map(e => [e, sv(e)])
    .sort((a, b) => (a[1] == null) - (b[1] == null) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) * invBtSort.d || b[0].t - a[0].t)
    .map(x => x[0]);
  // only one entry pattern (the dashboard stays over all of them)
  const kinds = [...new Set(list.map(e => e.kind))].sort();
  if (!kinds.includes(invBtKind)) invBtKind = "";
  if (invBtKind) list = list.filter(e => e.kind === invBtKind);
  el.innerHTML = `${dash}<div class="panel"><h2>Entries</h2><p class="hint">${R.loading ? `Testing… ${R.done} / ${R.total} tickers` : `${es.length} entries on ${new Set(es.map(e => e.tk)).size} of ${R.total} tickers`}</p>
    ${
      es.length && !R.loading
        ? `${kinds.length > 1 ? `<div class="segs" role="radiogroup" aria-label="Entry pattern" style="margin:0 0 10px">${["", ...kinds].map(k => `<label class="seg"><input type="radio" name="invBtKind" value="${k}" ${invBtKind === k ? "checked" : ""}/><span>${k ? name[k] : "All"}</span></label>`).join("")}</div>` : ""}<div class="invscanlist"><style>#invBtRes .strades th.r,#invBtRes .strades td.r{padding-left:14px}#invBtRes .strades td,#invBtRes .strades th{white-space:nowrap}</style><table class="trades strades"><thead><tr>${th("t", "Date")}${th("tk", "Ticker")}${th("kind", "Setup")}${th("res", "Result")}${sim ? th("pnl", "P&amp;L", 1) : ""}${th("px", "Entry", 1)}${invBtStop() ? th("risk", "−% pot", 1, "Potential loss: from the entry to the stop") : ""}${tpOn ? th("gain", "+% pot", 1, "Potential gain: from the entry to the take-profit levels, weighted by their share") : ""}${invBtStop() && tpOn ? th("ratio", "Ratio", 1, "Potential gain against potential loss") : ""}${th("exits", "Exits")}${th("held", "Held", 1)}</tr></thead><tbody>
      ${list
        .slice(0, MAX)
        .map((e, i) => {
          const x = pl(e),
            oc = e.xt == null ? "open" : e.why === "be" && !e.parts ? "be" : x > 0 ? "win" : x < 0 ? "loss" : "be",
            risk = riskOf(e),
            gain = gainOf(e), // the potential gain: to the take-profit levels, weighted by the share sold at each
            // what happened to it: the levels sold at, the stop, what is still running
            // (short: how many levels sold; which, and the shares, on hover)
            exL = [...(e.parts || []).map(q => [tpName[q.k], q.f]), ...(e.why === "stop" || e.why === "be" || e.why === "trail" ? [[e.why === "be" ? "break even" : e.why === "trail" ? "trailing stop" : "stop", e.rem ?? 1]] : []), ...(e.xt == null && e.parts ? [["open", e.rem]] : [])],
            exits = [e.parts ? `${e.parts.length} TP` : "", e.why === "stop" ? "stop" : e.why === "trail" ? "trail" : e.why === "be" ? "BE" : e.xt == null && e.parts ? "open" : ""].filter(Boolean).join(" · "),
            exTip = (e.sh ? [[`bought ${e.sh}`], ...exL.map(q => [`${Math.round(q[1] * e.sh)} ${q[0]}`])] : exL.map(q => [`${Math.round(q[1] * 100)}% ${q[0]}`])).join(", "),
            days = Math.round(((e.xt ?? Date.now()) - e.t) / 864e5);
          return `<tr class="clickrow" data-bt="${i}" tabindex="0" title="Open trade"${e.skip ? ` style="opacity:.45"` : ""}><td class="num c-date">${invDay(e.t)}</td><td class="c-pair" title="${esc(e.name || "")}">${esc(e.tk)}</td><td class="c-concept">${e.kind === e.lvl ? name[e.kind] : `${name[e.kind]} · ${e.lvl}`}</td>
            <td class="c-res"><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}<b class="num">${pct(x)}</b></span></td>
            ${sim ? `<td class="r num" style="color:${e.skip ? "inherit" : col(x)}">${e.skip ? `<span title="Not taken: ${SKIP[e.skip]}">skipped</span>` : `${e.out > e.px ? "+" : ""}${invMoney(e.sh * (e.out - e.px))}`}</td>` : ""}<td class="r num">${e.px.toFixed(2)}</td>${invBtStop() ? `<td class="r num neg">${risk > 0 ? `−${(risk * 100).toFixed(1)}%` : "—"}</td>` : ""}${tpOn ? `<td class="r num pos">${gain > 0 ? `+${(gain * 100).toFixed(1)}%` : "—"}</td>` : ""}${invBtStop() && tpOn ? `<td class="r num">${risk > 0 && gain > 0 ? `1:${(gain / risk).toFixed(1)}` : "—"}</td>` : ""}
            <td title="${exTip}">${exits || "—"}</td><td class="r num">${e.xt != null ? `${days}d` : `<span class="heldrun" title="Still open, counting">${days}d</span>`}</td></tr>`;
        })
        .join("")}</tbody></table></div>${list.length > MAX ? `<p class="hint">The first ${MAX} of ${list.length}.</p>` : ""}`
        : ""
    }`;
  // an entry opens as a trade form (read only), with its chart; from there, its stock in History
  el.querySelectorAll('input[name="invBtKind"]').forEach(i => (i.onchange = () => ((invBtKind = i.value), invBtResPaint())));
  el.querySelectorAll("[data-sort]").forEach(h => {
    const go = () => ((invBtSort = { k: h.dataset.sort, d: invBtSort.k === h.dataset.sort ? -invBtSort.d : h.dataset.sort === "tk" || h.dataset.sort === "kind" ? 1 : -1 }), invBtResPaint());
    h.onclick = go;
    h.onkeydown = ev => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), go());
  });
  el.querySelectorAll("[data-bt]").forEach(tr => {
    const go = () => invBtPop(list, +tr.dataset.bt);
    tr.onclick = go;
    tr.onkeydown = ev => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), go());
  });
}

function invRender() {
  const v = $("#view-invlab");
  if (!v) return;
  invSetsSync();
  if (invHome) return invHomePaint(v);
  const d = invData[invSel.t];
  let chart = "";
  if (d && !d.loading && !d.err) {
    chart = `<div class="panel" ${invFull ? `style="position:fixed;inset:0;z-index:100;margin:0;border-radius:0;overflow:auto"` : ""}><div class="invtools"><span class="eyebrow">${esc(invSel.t)}${d.name && d.name !== invSel.t ? ` · ${esc(d.name)}` : ""}${d.cur ? ` · ${esc(d.cur)}` : ""}</span>
      <div class="segs" role="radiogroup" aria-label="Candles">${Object.entries(INV_TF).map(([k, l]) => `<label class="seg"><input type="radio" name="invtf" value="${k}" ${invSel.tf === k ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>
      <button type="button" class="btn small ghost" id="invAuto" title="Fit: the selected period, else the last few years (double-click the chart does the same)">Fit</button>
      <button type="button" class="btn small ${invFull ? "" : "ghost"}" id="invFull" title="${invFull ? "Exit full screen (Esc)" : "Full screen"}" aria-label="Full screen" aria-pressed="${invFull}">⛶</button>${invSel.view === "scan" && !invFull ? `<button type="button" class="btn small ghost" id="invChartX" title="Close the chart" aria-label="Close the chart">✕</button>` : ""}</div>
      <p id="invInfo" class="hint num">Scroll to zoom · drag to move · drag the prices to stretch · double-click to reset</p>
      <div style="position:relative"><div id="invChartBox" style="touch-action:none;cursor:crosshair;user-select:none"></div>
      <div style="position:absolute;right:6px;bottom:6px;display:flex;gap:4px"><label class="seg" title="Each candle opens at the previous close"><input type="checkbox" id="invNoGap" ${invSel.noGap ? "checked" : ""}/><span style="padding:3px 10px;font-size:12px">No gaps</span></label>
      <label class="seg" title="Logarithmic price scale"><input type="checkbox" id="invLog" ${invSel.log ? "checked" : ""}/><span style="padding:3px 10px;font-size:12px">Log</span></label></div></div>
</div>`;
  }
  const status = !d ? "" : d.loading ? `Loading ${esc(invSel.t)}…` : d.err ? `<span style="color:var(--bad)">${esc(d.err)}</span>` : esc(d.name || invSel.t);
  // sections, as tabs like the journal's own: Backtest (later), History (one ticker: chart and its periods),
  // Screener (the S&P 500 scan for periods valid now); Analysis (the filters) is on both
  const scan = invSel.view === "scan",
    bt = invSel.view === "bt";
  // Backtest: its setup sections fold (closed until opened, kept over repaints), so the results are in view
  const fold = (id, title, sum, def = matchMedia("(min-width: 1440px)").matches) => `<details class="panel" id="${id}"${(v.querySelector(`#${id}`)?.open ?? def) ? " open" : ""}><summary style="cursor:pointer;font-family:var(--display);font-stretch:85%;font-weight:600;font-size:16px"><span style="margin-left:4px">${title}</span><span class="sumval" style="margin-left:12px">${esc(sum)}</span></summary><div style="height:14px"></div>`;
  invScanRefocus ||= !!document.activeElement?.closest?.("#invScan tr[data-scan]");
  // a timeframe's MS filter (click a checked one again to clear); its section stays as the user left it open or
  // closed, and starts open when a filter is set
  // arrows in the candle colours: bullish blue, bearish red
  const msField = tf =>
    `<div class="f wide"><span>Market structure</span><div class="segs" role="group" aria-label="${tf} market structure">${[
      [1, "▲", "#4b77ef", "Bullish"],
      [-1, "▼", "#e75f61", "Bearish"],
    ]
      .map(([dv, a, c, l]) => `<label class="seg"><input type="checkbox" name="invMs" data-tf="${tf}" value="${dv}" ${invSel.ms[tf] === dv ? "checked" : ""}/><span><b style="color:${c};font-size:.8em;margin-right:5px" aria-hidden="true">${a}</b>${l}</span></label>`)
      .join("")}</div></div>`;
  // room (3M, M): the closest structure against us within the legs back not tapped
  // the 3M BM, as the 6M one: the pattern, then its variants (either one)
  const q3Field = () =>
    `<div class="f"><span>Pattern</span><div class="segs"><label class="seg"><input type="checkbox" id="invQ3BM" ${invSel.q3BM ? "checked" : ""}/><span>BM</span></label></div></div>${invSel.q3BM ? `<div class="f wide"><span>Variants</span><div class="segs" role="group" aria-label="3M BM variants (either one)">${["FS", "100"].map(k => `<label class="seg"><input type="checkbox" name="invQ3Lvl" value="${k}" ${invSel.q3Lvl.includes(k) ? "checked" : ""}/><span>${k}</span></label>`).join("")}</div></div>` : ""}`;
  const roomField = tf =>
    `<div class="f"><span>Room</span><div class="segs"><label class="seg" title="The closest structure above price in the last legs is not tapped"><input type="checkbox" name="invRoom" data-tf="${tf}" ${invSel.room[tf] ? "checked" : ""}/><span>Room</span></label></div></div>
    ${invSel.room[tf] ? `<div class="f"><span>Legs back</span><input type="number" name="invLegs" data-tf="${tf}" min="1" max="12" step="1" value="${invLegs(tf)}" style="width:5em" aria-label="${tf} legs back"/></div>` : ""}`;
  // weekly patterns (either one, while live; inner or outer swings)
  const wPatField = () =>
    `${invSel.wPat.length ? `<div class="f wide"><span>Which</span><div class="segs"><label class="seg" title="Only the first of the ticked patterns after the period's lowest point so far"><input type="checkbox" name="invWFirst" ${invSel.wFirst ? "checked" : ""}/><span>First after low</span></label></div></div>` : ""}
    ${(sec => ["BM", "IHS"].map(k => sec(k, !invSel.wPat.includes(k) ? "" : `<div class="f"><span>Max weeks</span><input type="number" name="invWMax" data-k="${k}" min="0" step="1" inputmode="numeric" placeholder="any" value="${esc(String((k === "BM" ? invWMax() : invIhsMax()) || ""))}" style="width:6em" aria-label="Most weeks a weekly ${k} may span" title="${k === "BM" ? "The most weeks from L1 to the week the BM appears" : "The most weeks from the head to the week of the first break"}. Empty: any"/></div>${k === "IHS" ? `<div class="f"><span>Valid for (weeks)</span><input type="number" id="invIhsLive" min="0" step="1" inputmode="numeric" placeholder="any" value="${esc(String(invIhsLive() || ""))}" style="width:6em" aria-label="Weeks an IHS counts for after its first break" title="The most weeks an IHS counts for after its first break: no entry on it later than that. Empty: until it completes or fails"/></div><div class="f wide"><span>Shoulders</span><div class="segs"><label class="seg" title="A flat stretch of 1 to 3 weeks in a leg down can be the left shoulder"><input type="checkbox" name="invIhs" value="kinks" ${invSel.ihs.kinks ? "checked" : ""}/><span>Kinks</span></label><label class="seg" title="Riskier: the head's body goes under the shoulder's body, its wick does not go under the shoulder's wick"><input type="checkbox" name="invIhs" value="pullbacks" ${invSel.ihs.pullbacks ? "checked" : ""}/><span>Pullback IHS</span></label></div></div>
    ${invSel.ihs.kinks ? `<div class="f"><span>Kink pace (×)</span><input type="number" id="invIhsPace" min="0" step="0.1" inputmode="decimal" placeholder="none" value="${esc(String(invSel.ihs.kinkPace))}" style="width:6em" aria-label="Kink pace limit" title="A kink IHS must break the neck within this many times the weeks from the kink to the head, counted from the last week with its low under the kink's low. Empty: no limit"/></div>` : ""}` : ""}`)).join(""))((k, h) => `</div><div class="subsec"><div class="fields"><div class="f wide"><div class="segs"><label class="seg" title="${k === "BM" ? "A weekly BM, while it is live" : "A weekly IHS, from its first break until it completes or fails"}"><input type="checkbox" name="invWPat" value="${k}" ${invSel.wPat.includes(k) ? "checked" : ""}/><span>${k}</span></label></div></div>${h}</div></div><div class="fields">`)}`;
  const msSec = tf => {
    const was = v.querySelector(`#invMs${tf}`),
      on = invSel.ms[tf] || 0,
      rm = INV_ROOM_TF.includes(tf),
      sum = [on ? (on === 1 ? "MS bullish" : "MS bearish") : "", tf === "3M" && invSel.q3BM ? `BM${invSel.q3Lvl.length ? ` ${invSel.q3Lvl.join(" / ")}` : ""}` : "", rm && invSel.room[tf] ? `room, ${invLegs(tf)} legs` : "", tf === "W" ? invSel.wPat.map(k => `${k}${(m => (m ? ` ≤ ${m}w` : ""))(k === "BM" ? invWMax() : invIhsMax())}`).join(" / ") + (invSel.wPat.length && invSel.wFirst ? ", first after low" : "") + (invSel.wPat.includes("IHS") ? (invSel.ihs.kinks ? "" : ", no kinks") + (invSel.ihs.pullbacks ? ", pullback IHS" : "") : "") : ""].filter(Boolean).join(" · ");
    return `<details class="subsec" id="invMs${tf}"${(was ? was.open : sum) ? " open" : ""}><summary><span>${INV_MS_TF.find(x => x[0] === tf)[1]}</span><span class="sumval">${sum}</span></summary><div class="wgrp"><div class="fields">${msField(tf)}${tf === "3M" ? q3Field() : ""}${rm ? roomField(tf) : ""}${tf === "W" ? wPatField() : ""}</div></div></details>`;
  };
  invBtResH = v.querySelector("#invBtRes")?.offsetHeight || 0;
  const pageY = scrollY,
    railY = v.querySelector(".invrail")?.scrollTop || 0; // the settings rail keeps its place over the repaint
  // the trade plan: the Backtest trades it, the Screener lists the entries open now by it
  const trade = !bt && !scan ? "" : `${fold("invFoldE", "Trade", invBtSumE())}<div class="subsec" style="margin-top:0;padding-top:0;border-top:0"><h4>Entry</h4><div class="fields"><div class="f"><span>Order</span><select id="invBtOrd" aria-label="Order type"><option value="">Limit at the level</option><option value="mkt" ${invSel.bt.ord === "mkt" ? "selected" : ""}>Market order at open</option></select></div>${invSel.bt.ord === "mkt" ? `<small class="hint" style="grid-column:1/-1">Buys once per setup, at the open of the week after it appears.</small>` : `<div class="f wide"><span>Limit at</span><div class="segs" role="group" aria-label="Entry (the first one filled)">${invBtOnL().map(([k, n, ti]) => `<label class="seg" title="${ti}"><input type="checkbox" name="invBtOn" value="${k}" ${invBtOn().includes(k) ? "checked" : ""}/><span>${n}</span></label>`).join("")}</div></div>`}</div></div>
          <div class="subsec"><h4>Stop loss</h4><div class="fields"><div class="f"><span>Stop price</span><select id="invBtStop" aria-label="Stop loss level">${invBtStopL().map(([k, n, ti]) => `<option value="${k}" title="${ti}" ${invBtStop() === k ? "selected" : ""}>${n}</option>`).join("")}</select></div>
          ${invBtStop() && invBtStop() !== "pct" ? `<div class="f"><span>Buffer under it (%)</span><input type="number" id="invBtBuf" min="0" step="any" inputmode="decimal" placeholder="0" value="${esc(String(invSel.bt.buf))}" aria-label="Buffer under the stop price in %" title="The stop sits this much under the level, so a wick just through it doesn't count"/></div>` : ""}
          ${invBtStop() === "pct" ? `<div class="f"><span>How many %</span><input type="number" id="invBtSlPct" min="0" step="any" inputmode="decimal" placeholder="10" value="${esc(String(invSel.bt.slPct))}" aria-label="Stop loss in % under the entry"/></div>` : ""}
          ${invBtStop() || invBtTrail() ? `<div class="f"><span>Sell when</span><select id="invBtTrig" aria-label="Stop loss timing">${INV_BT_TRIG.map(([k, n, ti]) => `<option value="${k}" title="${ti}" ${invSel.bt.trig === k ? "selected" : ""}>${n}</option>`).join("")}</select></div>` : ""}
          <div class="f"><span>Break even at</span><select id="invBtBe" aria-label="Break even at" title="Once price reaches this level, the stop moves to the entry price, and a touch of it sells (whatever Sell when says)"><option value="">Never</option>${invBtTpL().map(([k, n]) => `<option value="${k}" ${invBtBe() === k ? "selected" : ""}>${n}</option>`).join("")}</select></div></div></div><div class="subsec"><h4>Weekly trailing stop</h4><div class="fields"><div class="f"><span>Starts</span><select id="invBtTrail" aria-label="Weekly trailing stop from" title="From this level on, the stop moves up under each new weekly higher low, never down. It sells as Sell when says"><option value="">Off</option><option value="entry" ${invBtTrail() === "entry" ? "selected" : ""}>From the entry</option>${invBtTpL().map(([k, n]) => `<option value="${k}" ${invBtTrail() === k ? "selected" : ""}>From ${n}</option>`).join("")}</select></div>${invBtTrail() ? `<div class="f"><span>Under the higher low&#39;s</span><select id="invBtTrailAt" aria-label="Trail under the higher low's wick or body"><option value="">Wick</option><option value="body" ${invSel.bt.trailAt === "body" ? "selected" : ""}>Body</option></select></div><div class="f"><span>Buffer under it (%)</span><input type="number" id="invBtTrailBuf" min="0" step="any" inputmode="decimal" placeholder="0" value="${esc(invSel.bt.trailBuf ?? "")}" title="How far under the higher low the trailing stop sits"/></div>` : ""}</div></div>
          <div class="subsec"><h4>Take profit</h4>${invSel.bt.tp.map((x, i) => `<div class="exrow" style="grid-template-columns:110px minmax(0,220px) 30px;grid-template-areas:'a b x'"><label><span>% of position</span><input type="number" min="0" max="100" step="any" inputmode="decimal" data-tpi="${i}" data-tpk="pct" value="${esc(String(x.pct))}"></label><label><span>Exit at</span><select data-tpi="${i}" data-tpk="k"><option value="">Choose level…</option>${invBtTpL().map(([k, n, ti]) => `<option value="${k}" title="${ti}" ${x.k === k ? "selected" : ""}>${n}</option>`).join("")}</select></label><button type="button" class="acx" data-tpdel="${i}" aria-label="Remove exit" title="Remove">✕</button></div>`).join("")}
          <button type="button" class="btn small" id="invBtTpAdd">+ Add exit</button>
          <small class="hint" style="display:block;margin:8px 0 0">${(t => (!t ? "Sells a share of the position at a key level." : t > 100 ? `${t}% in total: the highest levels sell what is left.` : `${t}% sold at these levels${t < 100 ? `, ${100 - t}% runs on` : ""}. A level already under the entry: its % goes to the next one up.`))(Math.round(invBtTp().reduce((m, g) => m + g.f, 0) * 100))}</small></div>
          <div class="subsec"><h4>Min requirements</h4><div class="fields" style="display:flex;flex-wrap:wrap;gap:12px 16px;align-items:flex-end"><div class="f"><span>+pot%</span><input type="number" id="invBtMinUp" min="0" step="any" inputmode="decimal" placeholder="any" value="${esc(String(invSel.bt.minUp))}" style="width:7em" aria-label="Minimum upward potential in %" title="An entry is only taken when its potential gain is at least this many % above the entry. Needs an exit; an entry without one is not taken"/></div><div class="f"><span>+pot% to</span><select id="invBtMinUpAt" style="width:13em" aria-label="What the potential is measured to"><option value="" title="The exits, weighted by their share of the position">Average of the exits</option><option value="top" title="The highest take profit level" ${invSel.bt.minUpAt === "top" ? "selected" : ""}>Highest exit</option></select></div><div class="f"><span>Min ratio (1 : x)</span><input type="number" id="invBtMinRatio" min="0" step="any" inputmode="decimal" placeholder="any" value="${esc(String(invSel.bt.minRatio))}" style="width:7em" aria-label="Minimum ratio of potential gain to potential loss" title="An entry is only taken when its potential gain is at least this many times its potential loss (to the stop). Needs a stop and an exit; an entry without either is not taken"/></div><div class="f"><span>Ratio to</span><select id="invBtMinRatioAt" style="width:13em" aria-label="What the ratio's gain is measured to"><option value="" title="The exits, weighted by their share of the position">Average of the exits</option><option value="top" title="The highest take profit level" ${invSel.bt.minRatioAt === "top" ? "selected" : ""}>Highest exit</option></select></div></div></div>
          <div class="subsec"><h4>Stock at the entry</h4><div class="fields" style="display:flex;flex-wrap:wrap;gap:12px 16px;align-items:flex-end">${[
            ["minRun", "Run-up before (%)", "The stock's rise into its high: from the lowest low in the 5 years before the high, to the highest high of the 5 years before the entry. 100 = it at least doubled"],
            ["minAge", "Listed for (years)", "Years of candles the stock has before the entry"],
            ["minPx", "Price from", "The entry price is at least this"],
          ].map(([k, l, ti]) => `<div class="f"><span>${l}</span><input type="number" name="invBtStock" data-k="${k}" min="0" step="any" inputmode="decimal" placeholder="any" value="${esc(String(invSel.bt[k]))}" style="width:7em" aria-label="${l}" title="${ti}. Measured at the entry, so nothing from after it counts"/></div>`).join("")}</div></div></details>`;
  v.innerHTML =`<div id="invStrat"></div><nav class="invnav" role="tablist" aria-label="Invest lab">${[
    ["scan", "Screener"],
    ["bt", "Backtest"],
    ["ticker", "History"],
  ]
    .map(([k, l]) =>
      `<button role="tab" type="button" data-invview="${k}" aria-selected="${k === (bt ? "bt" : scan ? "scan" : "ticker")}">${l}</button>`
    )
    .join("")}</nav>
    ${
      bt
        ? `<div class="invbench"><div class="invrail">${fold("invFoldT", "Setup", invBtSumT(0))}<div id="invBt"></div></details>`
        : scan
        ? `<div class="invbench scan"><div class="invrail">`
        : `<div class="panel"><form class="invbar" id="invForm" style="margin:0"><input type="text" id="invT" value="${esc(invSel.t)}" aria-label="Ticker" autocomplete="off" spellcheck="false" /><button class="btn small" type="submit">Load</button>${d && (d.loading || d.err) ? `<span class="hint" style="margin:0">${status}</span>` : ""}</form></div>`
    }
    ${fold("invFoldA", "Analysis", invBtSumA())}
      ${msSec("12M")}
      <details class="subsec" open><summary><span>6 Monthly</span><span class="sumval">${invSel.ms["6M"] ? (invSel.ms["6M"] === 1 ? "MS bullish" : "MS bearish") : ""}</span></summary><div class="wgrp"><div class="fields">${msField("6M")}<div class="f"><span>Pattern</span><div class="segs">
        <label class="seg"><input type="checkbox" id="invSixBM" ${invSel.sixBM ? "checked" : ""}/><span>BM</span></label></div></div>
        ${invSel.sixBM ? `<div class="f wide"><span>Variants</span><div class="segs" role="group" aria-label="Variants (either one)">${["FS", "100"].map(k => `<label class="seg"><input type="checkbox" name="invSixLvl" value="${k}" ${invSel.sixLvl.includes(k) ? "checked" : ""}/><span>${k}</span></label>`).join("")}</div></div>` : ""}</div></div></details>
      ${msSec("3M")}${msSec("M")}${msSec("W")}</details>
    ${
      bt
        ? `${trade}</div><div id="invBtRes"></div></div>`
        : scan
        ? `${trade}</div><div class="invscancol">${
            invScanPick
              ? `<div class="invsplit"><div class="panel" id="invScan"></div><div class="invchartcol">${chart || `<div class="panel"><p class="hint">${status || `Loading ${esc(invSel.t)}…`}</p></div>`}</div></div>`
              : `<div class="panel" id="invScan"></div>`
          }</div></div>`
        : `${chart}${invFilterOn() ? `<div class="panel"><h2>Valid periods</h2>${invValidHtml(d)}</div>` : ""}`}`;
  invScanPaint();
  if (!scan) invStratPaint();
  invBtPaint();
  invBtResPaint();
  if (railY && v.querySelector(".invrail")) v.querySelector(".invrail").scrollTop = railY;
  if (v.querySelector("#invBtRes") && scrollY !== pageY) scrollTo(0, pageY);
  v.querySelectorAll('input[name="invBtOn"]').forEach(i => (i.onchange = () => ((invSel.bt.on = [...invSel.bt.on.filter(k => !invOnOk(k)), ...[...v.querySelectorAll('input[name="invBtOn"]:checked')].map(x => x.value)]), invSave(), invRender())));
  if ($("#invBtStop")) $("#invBtStop").onchange = e => ((invSel.bt.stop = e.target.value), invSave(), invRender());
  if ($("#invBtOrd")) $("#invBtOrd").onchange = e => ((invSel.bt.ord = e.target.value || null), invSave(), invRender());
  if ($("#invBtTrig")) $("#invBtTrig").onchange = e => ((invSel.bt.trig = e.target.value), invSave(), invRender());
  v.querySelectorAll("[data-tpi]").forEach(i => (i.onchange = () => ((invSel.bt.tp[+i.dataset.tpi][i.dataset.tpk] = i.value), invSave(), invRender())));
  v.querySelectorAll("[data-tpdel]").forEach(b => (b.onclick = () => (invSel.bt.tp.splice(+b.dataset.tpdel, 1), invSave(), invRender())));
  // a new exit: the first level not used yet, with what is left of the position
  if ($("#invBtTpAdd")) $("#invBtTpAdd").onclick = () => (invSel.bt.tp.push({ k: (INV_BT_TP.find(l => !invSel.bt.tp.some(x => x.k === l[0])) || [""])[0], pct: Math.max(0, 100 - invSel.bt.tp.reduce((m, x) => m + (+x.pct || 0), 0)) || "" }), invSave(), invRender());
  if ($("#invBtTrailAt")) $("#invBtTrailAt").onchange = e => ((invSel.bt.trailAt = e.target.value || null), invSave(), invRender());
  if ($("#invBtTrailBuf")) $("#invBtTrailBuf").onchange = e => ((invSel.bt.trailBuf = e.target.value || null), invSave(), invRender());
  if ($("#invBtTrail")) $("#invBtTrail").onchange = e => ((invSel.bt.trail = e.target.value || null), invSave(), invRender());
  if ($("#invBtBe")) $("#invBtBe").onchange = e => ((invSel.bt.be = e.target.value), invSave(), invRender());
  v.querySelectorAll('input[name="invBtStock"]').forEach(i => (i.onchange = () => ((invSel.bt[i.dataset.k] = i.value), invSave(), invRender())));
  if ($("#invBtMinUp")) $("#invBtMinUp").onchange = e => ((invSel.bt.minUp = e.target.value), invSave(), invRender());
  if ($("#invBtMinUpAt")) $("#invBtMinUpAt").onchange = e => ((invSel.bt.minUpAt = e.target.value), invSave(), invRender());
  if ($("#invBtMinRatioAt")) $("#invBtMinRatioAt").onchange = e => ((invSel.bt.minRatioAt = e.target.value), invSave(), invRender());
  if ($("#invBtMinRatio")) $("#invBtMinRatio").onchange = e => ((invSel.bt.minRatio = e.target.value), invSave(), invRender());
  if ($("#invBtBuf")) $("#invBtBuf").onchange = e => ((invSel.bt.buf = e.target.value), invSave(), invRender());
  if ($("#invBtSlPct")) $("#invBtSlPct").onchange = e => ((invSel.bt.slPct = e.target.value), invSave(), invRender());
  v.querySelectorAll("[data-invview]").forEach(b => (b.onclick = () => ((invSel.view = b.dataset.invview), invSave(), invRender(), window.scrollTo(0, 0))));
  $("#invSixBM").onchange = e => ((invSel.sixBM = e.target.checked), invSave(), invRender());
  $("#invQ3BM").onchange = e => ((invSel.q3BM = e.target.checked), invSave(), invRender());
  v.querySelectorAll('input[name="invQ3Lvl"]').forEach(i => (i.onchange = () => ((invSel.q3Lvl = [...v.querySelectorAll('input[name="invQ3Lvl"]:checked')].map(x => x.value)), invSave(), invRender())));
  v.querySelectorAll('input[name="invSixLvl"]').forEach(i => (i.onchange = () => ((invSel.sixLvl = [...v.querySelectorAll('input[name="invSixLvl"]:checked')].map(x => x.value)), invSave(), invRender())));
  v.querySelectorAll('input[name="invMs"]').forEach(i => (i.onchange = () => ((invSel.ms[i.dataset.tf] = i.checked ? +i.value : 0), invSave(), invRender())));
  const wf = v.querySelector('input[name="invWFirst"]');
  if (wf) wf.onchange = () => ((invSel.wFirst = wf.checked), invSave(), invRender());
  v.querySelectorAll('input[name="invWMax"]').forEach(i => (i.onchange = () => ((n => (i.dataset.k === "BM" ? (invSel.ihs.max ?? (invSel.ihs = { ...invSel.ihs, max: invIhsMax() || "" }), (invSel.wMax = n)) : (invSel.ihs = { ...invSel.ihs, max: n })))(Math.max(0, Math.round(+i.value) || 0) || ""), invSave(), invRender())));
  v.querySelectorAll('input[name="invIhs"]').forEach(i => (i.onchange = () => ((invSel.ihs = { ...invSel.ihs, [i.value]: i.checked }), invSave(), invRender())));
  if ($("#invIhsLive")) $("#invIhsLive").onchange = e => ((invSel.ihs = { ...invSel.ihs, live: Math.max(0, Math.round(+e.target.value) || 0) || "" }), invSave(), invRender());
  if ($("#invIhsPace")) $("#invIhsPace").onchange = e => ((invSel.ihs = { ...invSel.ihs, kinkPace: Math.max(0, +e.target.value || 0) || "" }), invSave(), invRender());
  v.querySelectorAll('input[name="invWPat"]').forEach(i => (i.onchange = () => ((invSel.wPat = [...v.querySelectorAll('input[name="invWPat"]:checked')].map(x => x.value)), invSave(), invRender())));
  v.querySelectorAll('input[name="invRoom"]').forEach(i => (i.onchange = () => ((invSel.room[i.dataset.tf] = i.checked), invSave(), invRender())));
  v.querySelectorAll('input[name="invLegs"]').forEach(i => (i.onchange = () => ((invSel.legs[i.dataset.tf] = +i.value), invSave(), invRender())));
  const cb = $("#invChartBox");
  // the selected period, highlighted on the chart (with its BM; an MS-only period has none)
  // (a Screener row whose period the MS filters cut has another key here: its piece valid now)
  const vl = cb && invFilterOn() ? invValid(d, invSel.sixLvl) : [],
    base = k => String(k).split("#")[0],
    w = (invPerNow && vl.find(p => p.to === Infinity && base(p.key) === base(invSel.per))) || vl.find(p => p.key === invSel.per) || (scan && invScanPick ? vl.find(p => p.to === Infinity) : null) || null;
  if (cb) (cb.innerHTML = invPlot(d, w)), invPlotBind(d, w);
  // a row selects its period and frames its BM on the chart; clicking the selected row again clears it
  v.querySelectorAll("[data-per]").forEach(tr => {
    const go = () => ((invSel.per = invSel.per === tr.dataset.per ? null : tr.dataset.per), (invPerNow = false), (invView = null), invRender());
    tr.onclick = go;
    tr.onkeydown = e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go());
  });
  v.querySelectorAll('input[name="invtf"]').forEach(i => (i.onchange = () => ((invSel.tf = i.value), (invView = null), invSave(), invRender())));
  const au = $("#invAuto");
  if (au) au.onclick = () => ((invView = null), invRender());
  const lg = $("#invLog");
  if (lg) lg.onchange = () => ((invSel.log = lg.checked), invView && (invView.lo = invView.hi = null), invSave(), invRender());
  const ng = $("#invNoGap");
  if (ng) ng.onchange = () => ((invSel.noGap = ng.checked), invSave(), invRender());
  const fb = $("#invFull");
  if (fb) fb.onclick = () => invFullSet(!invFull);
  // Screener: the chart goes away, the list is full width again
  const cx = $("#invChartX");
  if (cx) cx.onclick = () => ((invScanPick = false), invRender());
  const form = $("#invForm");
  if (form)
    form.onsubmit = e => {
    e.preventDefault();
    const t = $("#invT").value.trim().toUpperCase();
    if (!t) return;
    invSel.t = t;
    invView = null;
    invSel.per = null;
    invSave();
    invLoad(t);
  };
  if (!d && SB) invLoad(invSel.t);
}
