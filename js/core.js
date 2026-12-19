/*
 * core.js — Shared basics: the trading plan (concepts, entries, exits), formatting and small DOM helpers.
 * Loaded first; every other file uses these.
 */
const APP_VERSION = "1.4.1";
const PLAN = {
  concepts: {
    Continuation: ["First Structure", "100 level", "Fake Out", "New Action"],
    Reversal: ["S1 in 61.80% zone", "IC als S1 zone", "V-shape", "Push IC Push"],
    "Pattern in Pattern": ["Continuation", "Reversal"],
    "Daily Retrace": ["—"],
    "Push IC Push": ["Scenario 1", "Scenario 2"],
    "Weekly - 4H": ["Line Zone", "Liquidity Zone"],
  },
  faseConcepts: {
    1: ["Reversal", "Continuation", "Pattern in Pattern", "Push IC Push"],
    2: ["Reversal", "Continuation", "Pattern in Pattern", "Push IC Push", "Weekly - 4H", "Daily Retrace"],
    3: ["Reversal", "Continuation", "Pattern in Pattern", "Push IC Push", "Weekly - 4H", "Daily Retrace"],
    4: ["Continuation", "Pattern in Pattern", "Push IC Push"],
  },
  entries: ["Reversal", "Continuation", "Deceleration", "Engulfing Candle"],
  exits: [
    "Take profit",
    "Stop loss",
    "Break-even",
    "Closed at BE level",
    "Trailing stop",
    "Closed for news",
    "Closed manually",
    "Invalid, cancelled",
  ],
};
// The setup by its timeframes. A daily entry (entryTf "d") is Weekly - Daily: concept still holds the daily pattern
const setupLab = t =>
  t.entryTf === "d" ? "Weekly - Daily" : !t.concept ? "" : t.concept === "Weekly - 4H" ? "Weekly - 4H" : "Weekly - Daily - 4H";
const SETUPS = ["Weekly - Daily - 4H", "Weekly - 4H", "Weekly - Daily"];
const METHOD = { blind: "Bar replay, blind", replay: "Bar replay", scroll: "Chart scroll" };
const $ = s => document.querySelector(s);
const esc = s =>
  String(s ?? "").replace(
    /[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );
// a live trade whose limit order hasn't filled yet: no position, no result, kept out of stats
const isPend = t => t.status === "pending";
// Expired = the limit never filled; its result fields (if any) are what it would have made, so it is kept out of every count like Pending
const unfilled = t => t.status === "pending" || t.status === "expired";
const fmtR = v =>
  v == null || isNaN(v) ? "—" : (v > 0 ? "+" : "") + (market === "stocks" ? v.toFixed(1) + "%" : v.toFixed(2) + "R");
const stLbl = h =>
  market !== "stocks"
    ? h
    : h
        .replace(/Average and total R\b/g, "Average and total ROI")
        .replace(/Average R\b/g, "Average ROI")
        .replace(/Avg R\b/g, "Avg ROI")
        .replace(/Total R\b/g, "Total ROI")
        .replace(/Cumulative R\b/g, "Cumulative ROI")
        .replace(/the R realised/g, "the ROI realised")
        .replace(/Avg return\b/g, "Avg ROI")
        .replace(/Total return\b/g, "Total ROI")
        .replace(/Start · 0R/g, "Start · 0%")
        .replace(/R per period/g, "ROI per period")
        .replace(/>R</g, ">ROI<")
        .replace(/ At 1% risk, 1R is about 1% of your account\./g, "");
const fmtP = v => (v == null || isNaN(v) || !isFinite(v) ? "—" : Math.round(v * 100) + "%");
// chart links are shown as clickable links, so keep only https ones (never javascript: and the like)
// market trend is picked as Bullish / Bearish / Ranging; grades and stats keep it as with/against the trade (weekly.trend) + wRange
const trendAbs = t => {
  const r = (t.weekly || {}).trend;
  if (t.wRange || r === "range") return "range";
  return r && t.dir ? ((r === "for") === (t.dir === "long") ? "bull" : "bear") : "";
};
const trendRel = (a, dir) => ((a === "bull" || a === "bear") && dir ? ((a === "bull") === (dir === "long") ? "for" : "against") : "");
const TREND_LAB = { bull: "↑ Bullish", bear: "↓ Bearish", range: "↔ Ranging" };
// the 4H pros, keyed by the trade field each one is saved in; they can be picked with any entry (your call). (Room was dropped in 1.3.46: old trades keep it, nothing shows or writes it.)
// An Engulfing entry carries the Engulfing candle pro itself: it shows ticked and locked, and nothing is saved for it
const HPROS = [
  ["engulf", "Engulfing candle"],
  ["channel", "Channel"],
];
const engImplied = (k, e) => k === "engulf" && e === "Engulfing Candle";
// 4H entry dropdown: Reversal and Continuation come with BoS or SoM; a trade still saves entry4h and struct as two fields
const ENTRY_OPTS = [
  ["Reversal|bos", "Reversal with BoS"],
  ["Reversal|som", "Reversal with SoM"],
  ["Continuation|bos", "Continuation with BoS"],
  ["Continuation|som", "Continuation with SoM"],
  ["Engulfing Candle", "Engulfing candle"],
  ["Deceleration", "Deceleration"],
];
const entryKey = (e, s) => (e || "") + (e && s ? "|" + s : "");
const entrySplit = v => {
  const [entry4h, struct] = String(v || "").split("|");
  return { entry4h, struct: struct || "" };
};
// a saved trade whose entry isn't one of the six (no BoS/SoM logged, Pattern in Pattern) still shows what it was
const entryOpts = k =>
  !k || ENTRY_OPTS.some(o => o[0] === k)
    ? ENTRY_OPTS
    : [...ENTRY_OPTS, [k, k.replace("|bos", " with BoS").replace("|som", " with SoM")]];
const entryOptHtml = k =>
  `<option value="">Choose…</option>${entryOpts(k).map(([v, l]) => `<option value="${esc(v)}"${v === k ? " selected" : ""}>${esc(l)}</option>`).join("")}`;
// The pair's 4H OANDA chart on TradingView; the extension reads #tj-replay and starts bar replay at the trade's close date (else its date)
// a trade still running (Open) or waiting for its limit (Pending): the button edits it on the live chart instead of replaying
const tvIsLive = t => !!t && (t.status === "pending" || (t.status === "taken" && (t.r == null || isNaN(t.r))));
const tvReplayLabel = t => (tvIsLive(t) ? "Edit ↗" : "Replay ↗");
// the chart's address: /chart/<layout>/ opens your own layout (settings), plain /chart/ lets TradingView choose one
const tvChart = () => {
  const id = ((typeof docs !== "undefined" && docs.find(x => x.id === "settings")) || {}).replayLayout;
  return /^[A-Za-z0-9]{6,16}$/.test(id || "") ? `https://www.tradingview.com/chart/${id}/` : "https://www.tradingview.com/chart/";
};
const tvReplayUrl = t => {
  const p = String((t && t.pair) || "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
  // replay jumps to 00:00 UTC of the date: the close date jumps to the day after, so the whole close day shows;
  // the open date stays at its start, so the entry isn't shown yet
  const close = /^\d{4}-\d{2}-\d{2}$/.test(t.closeDate || "") ? new Date(Date.parse(t.closeDate + "T00:00:00Z") + 864e5) : null,
    day = close ? close.toISOString().slice(0, 10) : t.date;
  // &tj-trade: the extension (1.4.22+) also opens the trade in its panel for editing
  const id = /^[A-Za-z0-9_-]{1,40}$/.test(t.id || "") ? `&tj-trade=${t.id}` : "";
  // no replay date: the live chart, with only the trade for the panel (the extension reads #tj-trade= on its own)
  if (tvIsLive(t)) return p && id ? `${tvChart()}?symbol=OANDA:${p}&interval=240#${id.slice(1)}` : "";
  return p && day ? `${tvChart()}?symbol=OANDA:${p}&interval=240#tj-replay=${day}${id}` : "";
};
// the chart with the trade for the extension and no replay: also what opens when no chart is open to take it
const tvLoadUrl = t => {
  const p = String((t && t.pair) || "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase(),
    id = /^[A-Za-z0-9_-]{1,40}$/.test((t && t.id) || "") ? t.id : "";
  return p && id ? `${tvChart()}?symbol=OANDA:${p}&interval=240#tj-trade=${id}` : "";
};
// ask the extension to show a saved trade in a chart tab that is already open; resolves with whether one took it
const tvLoad = t =>
  new Promise(done => {
    const f = e => {
      if (e.source === window && e.data && "tjLoaded" in e.data) {
        clearTimeout(to);
        removeEventListener("message", f);
        done(!!e.data.tjLoaded);
      }
    };
    const to = setTimeout(() => {
      removeEventListener("message", f);
      done(false); // no extension on this page, or nothing answered
    }, 1500);
    addEventListener("message", f);
    postMessage({ tjLoad: { id: t.id } }, location.origin);
  });
const tvReplayBtn = t =>
  tvReplayUrl(t)
    ? `<a class="btn small ghost tvrp" href="${esc(tvReplayUrl(t))}" target="_blank" rel="noopener" title="${tvIsLive(t) ? "Open the live 4H chart on TradingView with this trade in the extension, to edit it" : "Open the 4H chart on TradingView; with the extension, bar replay starts at the trade's date"}">${tvReplayLabel(t)}</a>`
    : "";
// Replay opens a chart window of its own. The extension's panel there loads the trade from the address and the window
// closes when you save it. This goes first, so no extension script has to catch the click. While that window is open the
// journal is locked. TradingView cuts the link to a window it opens, so the journal can't see it close: the extension
// says so (postMessage from replay-link.js), and Unlock is there if that doesn't arrive.
let rpOff = null;
function replayLock() {
  if (rpOff) return;
  const o = document.createElement("div");
  o.className = "rplock";
  o.innerHTML = `<div class="rpbox"><b>Replay window is open</b><p>The trade is being edited there. This unlocks when you close that window.</p><button type="button" class="btn small ghost">Unlock</button></div>`;
  rpOff = () => {
    rpOff = null;
    o.remove();
    document.body.inert = false;
    const t = typeof editingId !== "undefined" && docs.find(x => x.id === editingId);
    if (t) f2Remote(t); // an open form shows what was saved in the window
  };
  o.addEventListener("keydown", e => e.stopPropagation());
  o.querySelector("button").onclick = rpOff;
  document.documentElement.appendChild(o);
  document.body.inert = true;
  o.querySelector("button").focus();
}
addEventListener("message", e => e.source === window && e.data && e.data.tjReplay === "closed" && rpOff && rpOff());
addEventListener(
  "click",
  e => {
    const a = e.target.closest && e.target.closest('a[href*="#tj-replay="], a[href*="#tj-trade="]');
    if (!a || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const inForm = a.id === "f2Replay";
    if (inForm && !$("#tradeForm2").reportValidity()) return;
    // opened now (inside the click), the size of the screen's work area, pointed at the chart once the form is saved
    const win = window.open("", "_blank", `popup=yes,width=${screen.availWidth},height=${screen.availHeight},left=0,top=0`);
    if (!win) return void window.open(a.href, "_blank"); // pop-ups blocked: a normal tab
    win.focus();
    replayLock();
    (async () => {
      // a trade open in the form: save what's in it first, so the extension starts from your changes
      if (inForm) await f2Submit(true).catch(() => {});
      win.location.href = (inForm && tvReplayUrl(docs.find(x => x.id === editingId))) || a.href;
    })();
  },
  true
);
const httpsOnly = u => (/^https:\/\//i.test(u || "") ? u : "");
const httpsLinks = o => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => httpsOnly(v)));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
/* ---------- small DOM helpers ---------- */
function seg(id, name, opts) {
  $("#" + id).innerHTML = opts
    .map(
      ([v, l]) =>
        `<label class="seg"><input type="radio" name="${name}" id="${name}-${v}" value="${v}"><span>${l}</span></label>`
    )
    .join("");
}
const radio = n => document.querySelector(`input[name="${n}"]:checked`)?.value || "";
const setRadio = (n, v) => {
  document.querySelectorAll(`input[name="${n}"]`).forEach(i => (i.checked = i.value === String(v ?? "")));
};
const num = id => {
  const v = $("#" + id).value;
  return v === "" ? null : Number(v);
};
// modal sheets: while one is open everything outside it is inert, focus moves into it, and closing gives focus back
document.querySelectorAll(".sheet").forEach(s => {
  const d = s.querySelector('[role="dialog"]');
  if (d) d.tabIndex = -1;
  let back = null,
    off = [];
  new MutationObserver(() => {
    if (!s.hidden && !off.length) {
      back = document.activeElement;
      s.inert = false; // opened over another sheet, which made it inert
      for (let n = s; n.parentElement && n !== document.body; n = n.parentElement)
        for (const x of n.parentElement.children)
          if (x !== n && !x.inert && x.id !== "toast" && x.id !== "rvZoom" && x.tagName !== "DATALIST" && x.tagName !== "SCRIPT")
            off.push(x), (x.inert = true);
      setTimeout(() => d && !s.contains(document.activeElement) && d.focus({ preventScroll: true }));
    } else if (s.hidden && off.length) {
      off.forEach(x => (x.inert = false));
      off = [];
      if (back && back.isConnected) back.focus({ preventScroll: true });
      back = null;
    }
  }).observe(s, { attributes: true, attributeFilter: ["hidden"] });
});
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove("on"), 2200);
}
