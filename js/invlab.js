/* Invest Lab (flask toggle with Invest selected, feat "lab"): Phase A on one stock (phasea.js), with the weekly chart.
   Candles come from the stocks function (Yahoo, cached in lab-candles). */
let invSel = { t: "ADP", six: "outer", win: -1, phase: "A" };
try {
  Object.assign(invSel, JSON.parse(localStorage.getItem("tj-invlab") || "{}"), { win: -1 });
} catch {}
// 6M BM variants: the ones checked count as FS OR 100
if (!Array.isArray(invSel.sixLvl)) invSel.sixLvl = invSel.sixLvl ? [invSel.sixLvl] : [];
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
const invDay = t => (t === Infinity ? "now" : Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "–");
const invSave = () => {
  try {
    localStorage.setItem("tj-invlab", JSON.stringify({ t: invSel.t, six: invSel.six, tf: invSel.tf, phase: invSel.phase, sixBM: invSel.sixBM, sixLvl: invSel.sixLvl, view: invSel.view, mkts: invSel.mkts, ms: invSel.ms, room: invSel.room, legs: invSel.legs, wPat: invSel.wPat, wFirst: invSel.wFirst, noGap: invSel.noGap }));
  } catch {}
};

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
const INV_MKT = { SP500: "S&P 500", NASDAQ: "Nasdaq", EURONEXT: "Euronext" };
invSel.mkts = (Array.isArray(invSel.mkts) ? invSel.mkts : [invSel.mkt]).filter(k => INV_MKT[k]);
if (!invSel.mkts.length) invSel.mkts = ["SP500"];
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
    const r = await SB.from("inv_scan").select("ticker, name, close, cur, periods, err, scanned_at").overlaps("markets", invSel.mkts).order("ticker").range(a, a + 999);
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
    // period) and, with room on, after the CS now (its candle's end); first after the low: blk before the period
    const csEnd = Math.max(...INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => r.periods?.csEnd?.[tf]?.[invLegs(tf) - 1] ?? -Infinity)),
      src = invSel.wPat.length === 2 ? r.periods?.wkAll : r.periods?.wk?.[invSel.wPat[0]],
      wk = (Array.isArray(src) ? src : []).filter(v => v?.low != null && !(v.low < csEnd)),
      wFrom = wk.map(v => v.from),
      wOk = p => wk.some(v => !(v.low < p.from) && !(invSel.wFirst && v.blk >= p.from));
    if (invSel.wPat.length && !wk.length) continue;
    if (!invSel.sixBM) {
      const since = Math.max(...INV_MS_TF.filter(([tf]) => invSel.ms[tf]).map(([tf]) => r.periods.msFrom?.[tf] ?? -Infinity), ...INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => roomFrom(r, tf)), wFrom.length ? Math.min(...wFrom) : -Infinity);
      out.push({ t: r.ticker, name: r.name, close: r.close, cur: r.cur, ps: [{ key: "MS", lvl: "MS", price: null, from: since }], since });
      continue;
    }
    let ps = (r.periods?.[invSel.six] || [])
      .filter(p => (lvls.length ? lvls.includes(p.lvl) : p.lvl === "BM") && (!invSel.wPat.length || wOk(p)))
      .map(p => ({ ...p, key: `${p.lvl}@${p.from}` }))
      .sort((a, b) => b.from - a.from);
    if (ps.some(p => p.lvl === "100")) ps = ps.filter(p => p.lvl !== "FS");
    if (ps.length) out.push({ t: r.ticker, name: r.name, close: r.close, cur: r.cur, ps, since: ps[ps.length - 1].from });
  }
  return out.sort((a, b) => b.since - a.since);
}
// a row picks its stock: its chart (period framed) above the list, staying in the Screener; arrow keys step through
let invPerNow = false, // invSel.per came from a Screener row: its piece valid now, not the first one
  invScanPick = false, // a row was picked this visit (the chart shows only then)
  invScanTop = 0, // the list's own scroll, kept over repaints
  invScanRefocus = false; // a row had focus before a repaint: focus the picked one again
function invScanPaint() {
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
    hits = invScanHits();
  const ddOpen = $("#invMkts")?.open;
  el.innerHTML = `<div class="invtools"><details class="invdd" id="invMkts" style="margin-right:auto"${ddOpen ? " open" : ""}><summary>${invSel.mkts.map(k => INV_MKT[k]).join(", ")}</summary><div class="invddp fpopts">${Object.entries(INV_MKT)
    .map(([k, l]) => {
      const on = invSel.mkts.includes(k);
      return `<button type="button" class="fpi ${on ? "on" : ""}" data-invmkt="${k}" aria-pressed="${on}"><span class="fpck">${on ? "✓" : ""}</span><b>${l}</b></button>`;
    })
    .join("")}</div></details>
      ${S.local ? `<span class="hint"><b>Local data</b> (dev/scan.json) &middot; scanned ${last.slice(0, 16).replace("T", " ")}</span>` : last ? `<span class="hint">Scanned ${last.slice(0, 10)} &middot; weekly, on Saturdays</span>` : ""}</div>
    ${errs.length ? `<p class="hint">Not scanned (${errs.length}): ${errs.slice(0, 20).map(r => esc(r.ticker)).join(", ")}${errs.length > 20 ? "…" : ""}</p>` : ""}
    ${
      S.loading
        ? `<p class="hint">Loading the scan…</p>`
        : S.err
          ? `<p class="hint">Could not load the scan: ${esc(S.err)}</p>`
          : !done.length
            ? `<p class="hint">No scan yet: the server scans all ${rows.length} tickers every Saturday.</p>`
            : !invFilterOn()
              ? `<p class="hint">Turn on a filter above to find stocks.</p>`
              : !hits.length
                ? `<p class="hint">No ticker in a valid period now (${done.length} scanned).</p>`
                : `<p class="hint">${hits.length} valid now, of ${done.length} scanned.</p>
      <div class="invscanlist"><table class="invtab"><thead><tr><th>Ticker</th><th>Company</th><th>Variant</th><th class="c-x">Level</th><th class="c-x">Close</th><th class="c-x">Valid since</th></tr></thead><tbody>
      ${hits
        .map(
          // a ticker with more than one period (two BMs): one line each in Variant and Level; the row opens the newest
          h =>
            `<tr class="clickrow${h.t === invSel.t && h.ps.some(p => p.key === invSel.per) ? " sel" : ""}" data-scan="${esc(h.t)}" data-sper="${h.ps[0].key}" tabindex="0"><td><b>${esc(h.t)}</b></td><td class="c-name" title="${esc(h.name)}">${esc(h.name)}</td><td>${h.ps.map(p => `<i style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:${INV_LVL_COL[p.lvl]}"></i>${p.lvl}`).join("<br>")}</td><td class="num c-x">${h.ps.map(p => (p.price == null ? "–" : `${p.price.toFixed(2)} <small class="hint">${((h.close / p.price - 1) * 100).toFixed(1)}%</small>`)).join("<br>")}</td><td class="num c-x">${h.close.toFixed(2)}${h.cur && h.cur !== "USD" ? ` <small class="hint">${esc(h.cur)}</small>` : ""}</td><td class="c-x">${invDay(h.since)}</td></tr>`
        )
        .join("")}</tbody></table></div>`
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
function invPlot(d, w) {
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
      const a = Math.max(0, bars.findLastIndex(b => b.t <= w.from)),
        z = w.to === Infinity ? len - 1 : Math.max(a, bars.findLastIndex(b => b.t < w.to)),
        core = z - a + 1,
        n = Math.max({ W: 52, M: 36, "3M": 20, "6M": 12, "12M": 10 }[invSel.tf], Math.round(core * 1.4));
      invView = { i0: w.to === Infinity ? z + Math.max(3, Math.round(n * 0.08)) + 1 - n : a - (n - core) / 2, n };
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
    const lv = w?.bm ? [w.bm.fs, w.bm.p100, ...(w.bm.bocT === Infinity ? [] : [w.bm.boc])] : [],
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
  // the weekly patterns ticked (W chart): those live in the selected period (none selected: live now), as the Patterns
  // indicator draws them, in blue (bullish). BM: its legs, FS (solid) and 100 (dashed); IHS: its zones and head.
  if (invSel.tf === "W" && invSel.wPat.length && B.length) {
    const closed = d.wk.filter(b => b.t + 4.75 * 864e5 <= Date.now()), // the same closed weeks PhaseA.weekly reads
      runs = (d.wpe ||= [false, true].map(inner => PatternsEngine.run(closed, { inner }))),
      endT = k => (k == null ? Infinity : closed[k].t + 4.75 * 864e5),
      [t0, t1] = w ? [w.from, w.to] : [Date.now(), Infinity],
      // live in the period and formed at its zone (its low in the period), and after the CS with room on
      rooms = INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => invRoom(d, tf)),
      // its span in PhaseA.weekly (same appearance and low): blk, for First after low
      ws = invWeekly(d),
      blkOf = (a, lo) => ws.find(s => s.from === endT(a) && s.low === closed[lo].t)?.blk ?? null,
      on = (a, e, lo) =>
        endT(a) <= (t1 === Infinity ? Date.now() : t1) &&
        endT(e) > t0 &&
        (!w || (closed[lo].t >= (w.start ?? w.from) && !(blkOf(a, lo) >= (w.start ?? w.from)))) &&
        PhaseA.afterCS([{ from: endT(a), low: closed[lo].t }], rooms).length > 0,
      X = i => x(i - s0),
      f = px(11),
      col = INV_BULL,
      seen = new Set();
    for (const r of runs) {
      if (invSel.wPat.includes("BM"))
        for (const p of [...r.live, ...r.ended]) {
          if (p.dir !== 1 || !on(p.at, p.end, p.l1) || seen.has(`BM${p.h1}:${p.topT}`)) continue;
          seen.add(`BM${p.h1}:${p.topT}`);
          const e = X(p.end ?? len - 1) + dx / 2,
            P = [[p.st, p.sw], [p.h1, p.h1w], [p.l1, p.p100], [p.topT, p.top]].map(([k, v]) => [X(k), y(v)]);
          bmSvg += `<path d="M${P.map(q => q.join(",")).join("L")}" fill="none" stroke="${col}" stroke-width="1.5"/><path d="M${X(p.h1) - dx / 2},${y(p.fs)}H${e}" stroke="${col}" stroke-width="1.5"/><path d="M${X(p.l1) - dx / 2},${y(p.p100)}H${e}" stroke="${col}" stroke-dasharray="4 3"/><text x="${P[3][0]}" y="${P[3][1] - px(5)}" text-anchor="middle" style="font-size:${f}px" fill="${col}">W BM</text>`;
        }
      if (invSel.wPat.includes("IHS"))
        for (const h of [...r.revs, ...r.revDone]) {
          if (h.k !== -1 || !on(h.at, h.end, h.headT) || seen.has(`IHS${h.headT}`)) continue;
          seen.add(`IHS${h.headT}`);
          const e = X(h.end ?? len - 1) + dx / 2;
          for (const z of h.zones) bmSvg += `<rect x="${X(z.s1T) - dx / 2}" y="${Math.min(y(z.zb), y(z.zw))}" width="${Math.max(0, e - X(z.s1T) + dx / 2)}" height="${Math.abs(y(z.zw) - y(z.zb))}" fill="${col}" fill-opacity=".18" stroke="${col}" stroke-opacity=".5"/>`;
          bmSvg += `<path d="M${X(h.headT) - dx},${y(h.head)}H${X(h.headT) + dx}" stroke="${col}" stroke-width="2"/><text x="${X(h.headT)}" y="${y(h.head) + f * 1.3}" text-anchor="middle" style="font-size:${f}px" fill="${col}">IHS</text>`;
        }
    }
  }
  // the counter structure now, on every timeframe: of the room filters on (3M, M), the closest one; dashed from its
  // candle, "CS" with its timeframe (red when tapped: no room)
  const csNow = INV_ROOM_TF.filter(tf => invSel.room[tf])
    .map(tf => ({ tf, ...invRoom(d, tf).now?.cs }))
    .filter(c => c.p != null)
    .reduce((m, c) => (!m || c.p < m.p ? c : m), null);
  if (csNow && B.length) {
    const k = bars.findLastIndex(b => b.t <= csNow.t + 5 * 864e5), // Yahoo's monthly times can sit hours past the 1st
      yc = y(csNow.p),
      a = x(len - 1 - s0) + dx / 2,
      f = px(11),
      cc = csNow.tapped ? "#e75f61" : "#111";
    if (k >= 0) bmSvg += `<path d="M${x(k - s0) - dx / 2},${yc}H${a}" stroke="${cc}" stroke-width="1.5" stroke-dasharray="6 3"><title>${csNow.tf} counter structure ${csNow.p.toFixed(dg)}: ${csNow.tapped ? "tapped, no room" : "not tapped, room"}</title></path><text x="${a + px(3)}" y="${yc + f / 3}" style="font-size:${f}px" fill="${cc}">${csNow.tf} CS</text>`;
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
  <g clip-path="url(#invClip)">${bands}${bmLeg}${candles}${bmSvg}</g>${axTag}
  <line id="invCross" x1="-10" x2="-10" y1="${T}" y2="${H - Bm}" stroke="var(--muted)" stroke-dasharray="3 3" pointer-events="none"/>
  <g id="invCrossY" visibility="hidden" pointer-events="none"><line x1="${L}" x2="${W - R}" y1="0" y2="0" stroke="var(--muted)" stroke-dasharray="3 3"/><rect x="${W - R + 1}" y="${-px(9)}" width="${R - 2}" height="${px(18)}" rx="${px(3)}" fill="#d1d4dc"/><text x="${W - R + px(6)}" y="${px(4)}" style="font-size:${px(11)}px" fill="#131722"></text></g></svg>`;
}
function invPlotBind(d, w) {
  const box = $("#invChartBox"),
    info = $("#invInfo");
  if (!box) return;
  const bars = invBars(d),
    dg = invDig(bars),
    redraw = () => (box.innerHTML = invPlot(d, w));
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
  const dd = $("#invMkts");
  if (dd?.open && e.target.isConnected && !dd.contains(e.target)) dd.open = false; // a ticked row is repainted: not outside
});
document.addEventListener("keydown", e => e.key === "Escape" && $("#invMkts")?.open && ($("#invMkts").open = false));

// Periods marked out by the 6M filters (PhaseA.periods, the weekly server scan runs the same code), narrowed down to
// the times the market structure matches the MS filters
// the 6M BM off: the MS filters alone, from all of time ("MS" periods, no BM on the chart)
function invValid(d, lvls) {
  const roomSel = Object.fromEntries(INV_ROOM_TF.filter(tf => invSel.room[tf]).map(tf => [tf, 1])),
    memo = `${invSel.six}:${invSel.sixBM}:${lvls.join(",")}:${JSON.stringify(invSel.ms)}:${INV_ROOM_TF.map(tf => (invSel.room[tf] ? invLegs(tf) : 0))}:${invSel.wPat}:${invSel.wFirst}`;
  if (d.valid?.memo !== memo) {
    const base = invSel.sixBM ? PhaseA.periods(d.wk, d.mo, { inner: invSel.six === "inner", lvls }) : [{ key: "MS", lvl: "MS", price: null, from: -Infinity, to: Infinity, why: "" }],
      ms = PhaseA.narrow(base, (d.ms ||= PhaseA.ms(d.wk, d.mo)), invSel.ms),
      // room per timeframe with its own legs back
      rm = Object.fromEntries(Object.keys(roomSel).map(tf => [tf, invRoom(d, tf).spans]));
    let list = PhaseA.narrow(ms, rm, roomSel, tf => `${tf} counter structure tapped`);
    // the weekly patterns ticked (either one): while one is live
    // (with room on: its low after the CS)
    // (first after low off: blk dropped)
    if (invSel.wPat.length) list = PhaseA.narrow(list, { W: PhaseA.afterCS(invWeekly(d), Object.keys(roomSel).map(tf => invRoom(d, tf))) }, { W: 1 }, () => `weekly ${invSel.wPat.join(" / ")} ended`);
    d.valid = { memo, list };
  }
  return d.valid.list;
}
// room on one timeframe at its legs back (PhaseA.room), cached per legs
// the ticked weekly patterns' spans (PhaseA.weekly), blk kept only with First after low on
const invWeekly = d => PhaseA.weekly(d.wk, invSel.wPat).map(s => (invSel.wFirst ? s : { ...s, blk: null }));
const invRoom = (d, tf) => ((d.room ||= {})[invLegs(tf)] ||= PhaseA.room(d.wk, d.mo, invLegs(tf)))[tf];
const invFilterOn = () => invSel.sixBM || invMsOn() || invRoomOn() || invSel.wPat.length > 0;
function invValidHtml(d) {
  if (!invFilterOn()) return "";
  if (!d || d.loading || d.err) return `<p class="hint">Load a ticker to see its periods.</p>`;
  const ps = invValid(d, invSel.sixLvl),
    dg = invDig(d.wk),
    half = (six, k) => {
      const t = new Date(six[k].t);
      return `${t.getUTCFullYear()} H${t.getUTCMonth() >= 6 ? 2 : 1}`;
    };
  if (!ps.length) return `<p class="hint">No valid ${invSel.sixBM ? "6M BM " : "MS "}period on ${esc(invSel.t)}.</p>`;
  return `<table class="invtab"><thead><tr><th>Variant</th><th>Level</th><th>6M BM seen</th><th>Valid from</th><th>Until</th><th>Ended by</th></tr></thead><tbody>
    ${ps.map(p => `<tr class="clickrow${p.key === invSel.per ? " sel" : ""}" data-per="${p.key}" tabindex="0"><td><i style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:${INV_LVL_COL[p.lvl]}"></i>${p.lvl}</td><td class="num">${p.price == null ? "–" : p.price.toFixed(dg)}</td><td>${p.six ? half(p.six, p.seenK) : "–"}</td><td>${invDay(p.from)}</td><td>${p.to === Infinity ? "<b>valid now</b>" : invDay(p.to)}</td><td>${p.why}</td></tr>`).join("")}</tbody></table>`;
}

function invRender() {
  const v = $("#view-invlab");
  if (!v) return;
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
  const scan = invSel.view === "scan";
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
  const roomField = tf =>
    `<div class="f"><span>Room</span><div class="segs"><label class="seg" title="The closest structure above price in the last legs is not tapped"><input type="checkbox" name="invRoom" data-tf="${tf}" ${invSel.room[tf] ? "checked" : ""}/><span>Room</span></label></div></div>
    ${invSel.room[tf] ? `<div class="f"><span>Legs back</span><input type="number" name="invLegs" data-tf="${tf}" min="1" max="12" step="1" value="${invLegs(tf)}" style="width:5em" aria-label="${tf} legs back"/></div>` : ""}`;
  // weekly patterns (either one, while live; inner or outer swings)
  const wPatField = () =>
    `<div class="f wide"><span>Pattern</span><div class="segs" role="group" aria-label="Weekly pattern (either one)">${[
      ["BM", "A weekly BM, while it is live"],
      ["IHS", "A weekly IHS, from its first break until it completes or fails"],
    ]
      .map(([k, ti]) => `<label class="seg" title="${ti}"><input type="checkbox" name="invWPat" value="${k}" ${invSel.wPat.includes(k) ? "checked" : ""}/><span>${k}</span></label>`)
      .join("")}</div></div>
    ${invSel.wPat.length ? `<div class="f"><span>Which</span><div class="segs"><label class="seg" title="Only the first of the ticked patterns after the period's lowest point so far"><input type="checkbox" name="invWFirst" ${invSel.wFirst ? "checked" : ""}/><span>First after low</span></label></div></div>` : ""}`;
  const msSec = tf => {
    const was = v.querySelector(`#invMs${tf}`),
      on = invSel.ms[tf] || 0,
      rm = INV_ROOM_TF.includes(tf),
      sum = [on ? (on === 1 ? "MS bullish" : "MS bearish") : "", rm && invSel.room[tf] ? `room, ${invLegs(tf)} legs` : "", tf === "W" ? invSel.wPat.join(" / ") + (invSel.wPat.length && invSel.wFirst ? ", first after low" : "") : ""].filter(Boolean).join(" · ");
    return `<details class="subsec" id="invMs${tf}"${(was ? was.open : sum) ? " open" : ""}><summary><span>${INV_MS_TF.find(x => x[0] === tf)[1]}</span><span class="sumval">${sum}</span></summary><div class="wgrp"><div class="fields">${msField(tf)}${rm ? roomField(tf) : ""}${tf === "W" ? wPatField() : ""}</div></div></details>`;
  };
  v.innerHTML =`<nav class="invnav" role="tablist" aria-label="Invest lab">${[
    ["bt", "Backtest"],
    ["ticker", "History"],
    ["scan", "Screener"],
  ]
    .map(([k, l]) =>
      k === "bt"
        ? `<button role="tab" type="button" disabled title="Not built yet" style="opacity:.45;cursor:default" aria-selected="false">${l}</button>`
        : `<button role="tab" type="button" data-invview="${k}" aria-selected="${(k === "scan") === scan}">${l}</button>`
    )
    .join("")}</nav>
    ${
      scan
        ? ""
        : `<div class="panel"><span class="eyebrow">Invest lab</span>
    <form class="invbar" id="invForm"><input id="invT" value="${esc(invSel.t)}" aria-label="Ticker" autocomplete="off" spellcheck="false" /><button class="btn small" type="submit">Load</button></form>
    ${status ? `<p class="hint" style="margin-top:10px">${status}</p>` : ""}</div>`
    }
    <fieldset><legend>Analysis</legend><div class="fields"><div class="f"><span>Phase</span><div class="segs" role="radiogroup" aria-label="Phase">
      ${["A", "B"].map(k => `<label class="seg"><input type="radio" name="invphase" value="${k}" disabled/><span title="Not built yet" style="opacity:.5;cursor:default">Phase ${k}</span></label>`).join("")}</div></div></div>
      ${msSec("12M")}
      <details class="subsec" open><summary><span>6 Monthly</span><span class="sumval">${invSel.ms["6M"] ? (invSel.ms["6M"] === 1 ? "MS bullish" : "MS bearish") : ""}</span></summary><div class="wgrp"><div class="fields">${msField("6M")}<div class="f"><span>Pattern</span><div class="segs">
        <label class="seg"><input type="checkbox" id="invSixBM" ${invSel.sixBM ? "checked" : ""}/><span>BM</span></label></div></div>
        ${invSel.sixBM ? `<div class="f wide"><span>Variants</span><div class="segs" role="group" aria-label="Variants (either one)">${["FS", "100"].map(k => `<label class="seg"><input type="checkbox" name="invSixLvl" value="${k}" ${invSel.sixLvl.includes(k) ? "checked" : ""}/><span>${k}</span></label>`).join("")}</div></div>` : ""}</div></div></details>
      ${msSec("3M")}${msSec("M")}${msSec("W")}</fieldset>
    ${
      scan
        ? invScanPick
          ? `<div class="invsplit"><div class="panel" id="invScan"></div><div class="invchartcol">${chart || `<div class="panel"><p class="hint">${status || `Loading ${esc(invSel.t)}…`}</p></div>`}</div></div>`
          : `<div class="panel" id="invScan"></div>`
        : `${chart}${invFilterOn() ? `<div class="panel"><h2>Valid periods</h2>${invValidHtml(d)}</div>` : ""}`}`;
  invScanPaint();
  v.querySelectorAll("[data-invview]").forEach(b => (b.onclick = () => ((invSel.view = b.dataset.invview), invSave(), invRender(), window.scrollTo(0, 0))));
  $("#invSixBM").onchange = e => ((invSel.sixBM = e.target.checked), invSave(), invRender());
  v.querySelectorAll('input[name="invSixLvl"]').forEach(i => (i.onchange = () => ((invSel.sixLvl = [...v.querySelectorAll('input[name="invSixLvl"]:checked')].map(x => x.value)), invSave(), invRender())));
  v.querySelectorAll('input[name="invMs"]').forEach(i => (i.onchange = () => ((invSel.ms[i.dataset.tf] = i.checked ? +i.value : 0), invSave(), invRender())));
  const wf = v.querySelector('input[name="invWFirst"]');
  if (wf) wf.onchange = () => ((invSel.wFirst = wf.checked), invSave(), invRender());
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
