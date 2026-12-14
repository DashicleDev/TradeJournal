/* Lab tab: the Blueprint indicator (weekly phases) on price history, phase statistics and strategy tests (feat "lab").
   Candles come from the Lab's shared data account (ctrader function, action "bars"; never a user's own, possibly prop-firm,
   cTrader link) and are kept in IndexedDB too. */
const LAB_FROM = { W1: Date.parse("2012-01-01"), H1: Date.parse("2020-04-01"), H4: Date.parse("2020-04-01"), D1: Date.parse("2020-04-01") }; // broker history starts (see HANDOFF)
const LAB_PH = ["#9aa0b4", "#4a63ff", "#5aad5a", "#f5c242", "#e5484d"]; // phase 0-4, same colours as the Pine indicator
// the indicators' settings (same names and defaults as blueprint.pine, fib.pine, market_structure.pine): keep them in step
const LAB_IND = { startWeeks: 100, line: "dots", labels: true, bg: false, fibSrc: "outer", levels: true, boc: true, fc: true, fcA: 27, fcB: 68, msLine: true, swings: true, msColor: "#787b86", msTable: true, msPc: true, fibColor: "#1f3fb8", fibPc: true, fibHist: "faded", fibKeep: 10, patSrc: "outer", patPc: true, patDepth: 2, patHist: "faded", patKeep: 10, patLegs: true, patZone: true, cBM: "#2e9e5b", cBW: "#e5484d", pcColor: true, avgLen: 10, bodyMult: 1.0, distMult: 0.5, c1: "#4a63ff", c2: "#5aad5a", c3: "#f5c242", c4: "#e5484d" };
const labInd = () => ({ ...LAB_IND, ...(labSel.ind || {}), fcA: 27, fcB: 68 }); // the FCs are fixed at −27 / −68 (user, 2026-12-05)
const labEngOpts = () => {
  const s = labInd();
  return { pcColor: s.pcColor, avgLen: s.avgLen, bodyMult: s.bodyMult, distMult: s.distMult };
};
// fib completions: extensions past the cycle's extreme wick (0 = extreme wick, 100 = base body), in percent, like the Pine "FC" lines
const labFc = (o, r) => (Number.isNaN(o.ext) || Number.isNaN(o.base) || !o.dir ? NaN : o.ext + (o.dir * r / 100) * Math.abs(o.ext - o.base));
const labFcName = r => `-${r} FC`;
// FC shown only once the cycle has a confirmed BOC and phase 2 was reached since that BOC (phase 3 implies 2);
// a new BOC or a provisional leg hides them again (same as the Pine)
const labFcOn = out => {
  let on = false;
  return out.map((o, i) => {
    const p = out[i - 1];
    if (o.prov || Number.isNaN(o.boc) || !p || o.boc !== p.boc || o.bocT !== p.bocT) on = false;
    if (!o.prov && !Number.isNaN(o.boc) && (o.phase === 2 || o.phase === 3)) on = true;
    return on;
  });
};
const labPhCol = () => {
  const s = labInd();
  [s.c1, s.c2, s.c3, s.c4].forEach((c, k) => (LAB_PH[k + 1] = c));
};
const LAB_PHN = ["Unclear", "1 · Corrective", "2 · Impulsive", "3 · Pause / reversal", "4 · Extensive"];
const LAB_MAJORS = ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD", "EURJPY", "GBPJPY", "EURGBP", "XAUUSD"];
// pairs the Lab offers: the majors plus every pair in the journal
const labPairList = () => [...new Set([...trades().map(t => (t.pair || "").toUpperCase()).filter(p => /^[A-Z]{6}$/.test(p)), ...LAB_MAJORS])].sort();
let labSel = (() => {
  try {
    const s = { pair: "EURUSD", span: 104, chart: null, ...JSON.parse(localStorage.getItem("tj-lab") || "{}") };
    return { ...s, pairs: Array.isArray(s.pairs) && s.pairs.length ? s.pairs : [s.pair] }; // the Blueprint page's ticked pairs
  } catch {
    return { pair: "EURUSD", pairs: ["EURUSD"], span: 104, chart: null };
  }
})();
let labResAll = {}, // pair -> { pair, bars (all loaded weeks), open, test: { from, bars, out } }: the engine on all history
  labRes = null, // the pair whose chart is open (labResAll[labSel.chart])
  labBusy = "",
  labErr = "";

/* ---------- candle cache (IndexedDB: key "s|PAIR|PERIOD" -> rows [t, o, h, l, c, v]; "d|PAIR|PERIOD" -> the older ones; "bt|id" -> a test run) ---------- */
let labDbP = null;
const labDb = () =>
  (labDbP ||= new Promise((res, rej) => {
    const r = indexedDB.open("tj-lab", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("bars");
    r.onsuccess = () => {
      res(r.result);
      // candles stored before the shared cache (keys "PAIR|PERIOD", from a prop-firm account) are dropped: the shared ones replace them
      const s = r.result.transaction("bars", "readwrite").objectStore("bars");
      s.getAllKeys().onsuccess = e => e.target.result.filter(k => !/^(s|d|bt)\|/.test(k)).forEach(k => s.delete(k));
    };
    r.onerror = () => rej(r.error);
  }));
const labIdb = async (mode, fn) => {
  const db = await labDb();
  return new Promise((res, rej) => {
    const q = fn(db.transaction("bars", mode).objectStore("bars"));
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
};
const labGet = k => labIdb("readonly", s => s.get(k));
const labPut = (k, v) => labIdb("readwrite", s => s.put(v, k));

async function labCall(body) {
  const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "bars", ...body } });
  if (error) {
    let m = error.message;
    try {
      m = (await error.context.json()).error || m;
    } catch {}
    throw new Error(m);
  }
  return data;
}

// rows of one pair and period from t = from on, out of the Lab's shared candle cache (ctrader function, action "bars"):
// a first download of a pair takes several calls (the server fetches it from cTrader in pieces), later ones only the new candles
async function labFetch(pair, period, from, onStep, onRows) {
  const to = Date.now(),
    m = new Map(),
    f0 = LAB_FROM[period] || from;
  for (let a = from, k = 0; k < 500; k++) {
    const d = await labCall({ symbol: pair, period, from: a, to });
    for (const r of d.rows) m.set(r[0], r); // a later copy of a candle (it was still open) replaces the earlier one
    if (d.rows.length) a = d.rows[d.rows.length - 1][0];
    if (onStep && d.upto) onStep(Math.min(1, (d.upto - f0) / (to - f0 || 1))); // of the whole history, so a resumed download does not start at 0
    if (onRows) await onRows(m);
    if (!d.more) break;
    if (d.limited) throw new Error("the Lab's data limit for today is reached (it protects the data account): the rest of the candles come tomorrow");
  }
  return [...m.values()].sort((x, y) => x[0] - y[0]);
}

// the last 4H close before t: every 4 hours from 17:00 New York, none over the weekend (same rule as the ctrader function)
function labLast4h(t) {
  const H = 36e5,
    D = 864e5;
  t -= 60e3; // a minute's grace for the broker to finish the candle
  const s = t + Backtest.nyOffset(t) + 7 * H,
    day = Math.floor(s / D),
    wd = (day + 4) % 7; // 0 = Sunday; here Saturday and Sunday are the closed weekend
  let sc = wd === 6 || wd === 0 ? (day - (wd === 6 ? 0 : 1)) * D : Math.floor(s / (4 * H)) * 4 * H;
  if (sc === day * D && wd === 1) sc -= 2 * D; // Sunday 17:00 opens the week, it closes nothing
  return t - (s - sc);
}

// cached rows of one pair and period (IndexedDB), topped up from the shared cache (the last stored bar again: it may have been open);
// nothing is asked for while the stored rows were fetched after the last 4H close: no new candle can exist yet
async function labBars(pair, period, onStep) {
  const key = "s|" + pair + "|" + period,
    old = (await labGet(key)) || [];
  if (old.length && ((await labGet(key + "|at")) || 0) >= labLast4h(Date.now())) return old;
  const at = Date.now();
  const a0 = old.length ? old[old.length - 1][0] : LAB_FROM[period],
    keep = old.filter(r => r[0] < a0),
    join = m => keep.concat([...m.values()].sort((x, y) => x[0] - y[0]));
  let saved = Date.now();
  const got = await labFetch(pair, period, a0, onStep, async m => {
    if (Date.now() - saved > 3000) {
      await labPut(key, join(m)); // a refresh or close keeps what came in so far
      saved = Date.now();
    }
  });
  const rows = keep.concat(got);
  await labPut(key, rows);
  await labPut(key + "|at", at);
  return rows;
}

/* Candles older than the broker has (its D1, H4 and H1 start April 2020; user, 2026-12-08): Dukascopy's, downloaded and
   sent in by scripts/fx_fetch.py and fx_upload.mjs, served by the fxcandles function. They do not change, so a browser
   keeps them for good ("d|PAIR|PERIOD") and once a week only asks whether the file was stored again; on localhost the files the download left in dev/fx/ are read instead. */
const labLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname),
  labLocalH1 = {},
  labOldSt = {}; // pair -> when its older candles were stored, asked once a visit
async function labOld(pair, period) {
  if (labLocal) {
    const h1 = await (labLocalH1[pair] ||= fetch(`dev/fx/${pair}_H1.json`, { cache: "no-store" }).then(r => (r.ok ? r.json() : null)).catch(() => null));
    if (h1) return period === "H1" ? h1 : Backtest.resample(h1, period).bars.slice(1).map(b => [b.t, b.o, b.h, b.l, b.c]);
  }
  const key = "d|" + pair + "|" + period,
    old = await labGet(key);
  if (old && Date.now() - ((await labGet(key + "|at")) || 0) < 7 * 864e5) return old;
  // once a week: was the file stored again? Only then are the candles fetched again
  const st = await (labOldSt[pair] ||= SB.functions.invoke("fxcandles", { body: { action: "stamp", symbol: pair } }).then(r => (r.error ? null : r.data)).catch(() => null)),
    v = st && st[period];
  if (!v) return old || []; // none stored for this pair (or no connection): the broker's history alone
  if (!old || (await labGet(key + "|v")) !== v) {
    const { data, error } = await SB.functions.invoke("fxcandles", { body: { action: "bars", symbol: pair, period } });
    if (error || !data || !data.rows) return old || [];
    await labPut(key, data.rows);
    await labPut(key + "|v", v);
  }
  await labPut(key + "|at", Date.now());
  return (await labGet(key)) || [];
}
// the broker's rows with the older ones in front. The broker's first candle starts inside its history, so where the
// older feed has that candle too, its copy is the one kept
async function labBarsFull(pair, period, onStep) {
  const [got, old] = await Promise.all([labBars(pair, period, onStep), labOld(pair, period).catch(() => [])]),
    rows = got.slice();
  if (!rows.length || !old.length) return rows;
  // the broker's weekly history lacks a few weeks (the same ones on every pair, e.g. 2015-05-17): the older feed's fill them
  if (period === "W1") for (let i = rows.length - 1; i > 0; i--) if (rows[i][0] - rows[i - 1][0] > 8 * 864e5) rows.splice(i, 0, ...old.filter(r => r[0] > rows[i - 1][0] + 6 * 864e5 && r[0] < rows[i][0] - 6 * 864e5));
  const cut = rows[1] ? rows[1][0] : Infinity,
    head = old.filter(r => r[0] < cut);
  if (head.length && head.length < old.length) return head.concat(rows.slice(1)); // the older feed runs through the seam: its candle there is whole
  return old.filter(r => r[0] < rows[0][0]).concat(rows);
}

// weekly candles: closed weeks from W1, the open week built from this week's H1 candles (W1 leaves it out)
async function labWeekly(pair, onStep) {
  const w = await labBars(pair, "W1", onStep);
  const bars = w.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
  const last = bars[bars.length - 1];
  let open = false;
  if (last) {
    const from = last.t + 6.5 * 864e5; // DST moves the weekly open by an hour
    const h = from < Date.now() ? await labFetch(pair, "H1", from) : [];
    if (h.length) {
      bars.push({ t: last.t + 7 * 864e5, o: h[0][1], h: Math.max(...h.map(r => r[2])), l: Math.min(...h.map(r => r[3])), c: h[h.length - 1][4] });
      open = true;
    }
  }
  return { bars, open };
}

// load every ticked pair (cached candles, then only what is new) and run the engine on all of its history
async function labLoad(pairs = labSel.pairs.slice()) {
  if (labBusy) return;
  labErr = "";
  const errs = [];
  for (const [k, pair] of pairs.entries()) {
    labBusy = `Loading ${pairs.length > 1 ? `${k + 1}/${pairs.length} ` : ""}${pair}…`;
    const s = $("#labBusy");
    if (s) s.textContent = labBusy;
    else labRender();
    try {
      const { bars, open } = await labWeekly(pair, p => {
        labBusy = `Loading ${pairs.length > 1 ? `${k + 1}/${pairs.length} ` : ""}${pair}… ${Math.round(p * 100)}%`;
        const el = $("#labBusy");
        if (el) el.textContent = labBusy;
      });
      if (!bars.length) throw new Error("no weekly candles for " + pair + " at this broker");
      labResAll[pair] = { pair, bars, open, at: Date.now() };
      labRun(pair);
      // Situations' Daily section: daily candles built from the 1H candles (from 2020-04), only when a daily filter is on
      if (labSel.sit && labSitDailyOn(labSel.sit)) {
        labBusy = `Loading ${pairs.length > 1 ? `${k + 1}/${pairs.length} ` : ""}${pair} daily…`;
        const el = $("#labBusy");
        if (el) el.textContent = labBusy;
        const h1 = await labBars(pair, "H1");
        labResAll[pair].dR = { bars: labTfData(h1, "D1").bars };
      }
    } catch (e) {
      errs.push(`${pair}: ${e.message || e}`);
    }
  }
  labErr = errs.join(" · ");
  labBusy = "";
  if (tab === "lab") labRender();
}

// the engine on all of a pair's history, from its first weekly candle
function labRun(pair) {
  const R = labResAll[pair];
  if (!R) return;
  if (labRes === R) labWin = null;
  R.test = { from: labIso(R.bars[0].t), bars: R.bars, out: PhaseEngine.run(R.bars, { ...labEngOpts(), lastOpen: R.open }), eng: labEngOpts() };
  // the Fib indicator (fib.pine): the chart's levels
  R.test.fib = FibEngine.run(R.bars, { pcColor: labInd().pcColor, inner: labInd().fibSrc === "inner", lastOpen: R.open });
}
const labRunAll = () => Object.keys(labResAll).forEach(labRun);
const labSave = () => (fxStSync(), localStorage.setItem("tj-lab", JSON.stringify(labSel)));
// lookbacks default to all history (user, 2026-12-05): once, saved settings still at the old default of 100 move to it
if (!labSel.allHist) {
  if (labSel.sit && labSel.sit.look === 100) labSel.sit.look = null;
  labSel.allHist = true;
  labSave();
}
const labIso = t => new Date(t + 864e5).toISOString().slice(0, 10);

/* ---------- statistics ---------- */
// phase changes over closed weeks, in order, including changes inside one week (e.g. 2 -> 3 -> 4)
function labTransitions(out) {
  const m = [0, 1, 2, 3, 4].map(() => [0, 0, 0, 0, 0]);
  let cur = 0;
  for (const x of out) {
    if (!x.closed) break;
    for (const p of x.changes) {
      if (p !== cur && cur) m[cur][p]++;
      cur = p;
    }
    cur = x.phase;
  }
  return m;
}

/* ---------- view ---------- */
const labFmt = (v, d = 5) => (v == null || Number.isNaN(v) ? "—" : (+v).toFixed(d));
const labDate = t => new Date(t).toISOString().slice(0, 10);

// window of the chart (first bar, number of bars), changed by zoom / pan; null = the span preset
let labWin = null;
let labMark = null; // Situations: [first, last] week of the situation whose chart is open, marked on the chart
let labBare = false; // Situations: the chart shows candles only, no indicator
const LAB_CH = { W: 1000, H: 340, L: 8, R: 64, T: 10, Bm: 22, k: 1 };
// i0 may be negative or run past the last bar (panned beyond the data): those slots stay empty
// Situations: which indicators the chart shows (the legend's eyes), remembered with the Lab's settings
const LAB_SIT_INDS = [
  ["blueprint", "Blueprint"],
  ["ms", "Market Structure"],
  ["fib", "Fib"],
  ["patterns", "Patterns"],
];
// off by default (user, 2026-12-05): the chart shows what the filters use; the legend turns an indicator on
const labSitShow = () => ({ blueprint: false, ms: false, fib: false, patterns: false, ...((labSel.sit || {}).layers || {}) });
// the chart's settings in Situations: the indicator settings, minus what a hidden indicator draws
function labSitInd() {
  const I = labInd(),
    v = labSitShow();
  return {
    ...I,
    line: v.blueprint ? I.line : "off",
    labels: v.blueprint && I.labels,
    bg: v.blueprint && I.bg,
    levels: v.fib && I.levels,
    boc: v.fib && I.boc,
    fc: v.fib && I.fc,
    msLine: v.ms && I.msLine,
    swings: v.ms && I.swings,
    pats: v.patterns,
  };
}
// Patterns (patterns.pine) as the indicator draws them on the last bar. By nesting level: 0 full (thick legs, zone,
// FS / 100 with labels), 1 thin legs and thin FS / 100, 2+ dotted legs and a small tag; deeper than the max depth not
// shown. Ended patterns: faded, tag only or none; only the latest "kept" ones.
function labPatsSvg(P, ind, bars, s0, nB, x, y, dx, px) {
  if (!P) return "";
  const last = P.last,
    X = gi => x(gi - s0),
    ended = ind.patHist === "none" ? [] : P.ended.slice(-Math.max(1, ind.patKeep || 10)),
    sz = lv => (lv === 0 ? 12 : lv === 1 ? 10 : 8.5);
  let out = "";
  for (const p of [...ended, ...P.live]) {
    const isEnd = p.end != null,
      lv = p.lv,
      vis = lv <= (ind.patDepth ?? 2),
      op = isEnd ? 0.3 : 1,
      col = p.dir > 0 ? ind.cBM : ind.cBW,
      right = isEnd ? Math.max(p.at, p.end - 1) : last;
    if (!vis || Math.max(right, p.topT) < s0 - 1 || p.st > s0 + nB) continue;
    const name = () => {
      const f = +px(sz(lv)),
        w = f * 2,
        h = f * 1.35,
        cx = X(p.topT),
        yy = p.dir > 0 ? y(p.top) - h - +px(3) : y(p.top) + +px(3);
      return `<g opacity="${op}"><rect x="${cx - w / 2}" y="${yy}" width="${w}" height="${h}" rx="${px(3)}" fill="${col}"/><text x="${cx}" y="${yy + h * 0.74}" text-anchor="middle" style="font-size:${f.toFixed(1)}px" fill="#fff">${p.dir > 0 ? "BM" : "BW"}</text></g>`;
    };
    if (isEnd && ind.patHist === "tag") {
      out += name();
      continue;
    }
    const w = lv === 0 ? 2 : 1,
      a = X(right) + dx / 2;
    if (lv === 0 && ind.patZone) {
      const t1 = y(Math.max(p.fs, p.p100)), t2 = y(Math.min(p.fs, p.p100)), xa = X(p.at) - dx / 2;
      out += `<rect x="${xa}" y="${t1}" width="${Math.max(0, a - xa)}" height="${Math.max(0, t2 - t1)}" fill="${col}" fill-opacity="${isEnd ? 0.05 : 0.12}"/>`;
    }
    if (ind.patLegs)
      out += `<path d="M${X(p.st)},${y(p.sw)}L${X(p.h1)},${y(p.h1w)}L${X(p.l1)},${y(p.p100)}L${X(p.topT)},${y(p.top)}" fill="none" stroke="${col}" stroke-opacity="${op}" stroke-width="${w}"${lv >= 2 ? ' stroke-dasharray="1 3"' : ""}/>`;
    if (lv <= 1) {
      const f = +px(lv === 0 ? 11 : 9);
      out += `<path d="M${X(p.h1) - dx / 2},${y(p.fs)}H${a}" stroke="${col}" stroke-opacity="${op}" stroke-width="${w}"/><path d="M${X(p.l1) - dx / 2},${y(p.p100)}H${a}" stroke="${col}" stroke-opacity="${op}" stroke-width="1" stroke-dasharray="4 3"/>`;
      out += `<text x="${a + +px(3)}" y="${y(p.fs) + f / 3}" style="font-size:${f.toFixed(1)}px" fill="${col}" fill-opacity="${op}">FS</text><text x="${a + +px(3)}" y="${y(p.p100) + f / 3}" style="font-size:${f.toFixed(1)}px" fill="${col}" fill-opacity="${op}">100</text>`;
    }
    out += name();
  }
  return out;
}
// X (Situations): { msOut: Market Structure's own run, pats: Patterns (PatternsEngine.run), at: the bar of the tables }
function labChart(bars, out, fib, i0, n, X = {}) {
  // Situations: the Blueprint and Market Structure as on the situation's last week (like bar replay), nothing drawn after it
  if (X.at != null) {
    const cut = A => A && A.map((o, gi) => (gi > X.at ? { ...o, phase: 0, dot3: false, swing: 0, leg: null } : o));
    out = cut(out);
    X = { ...X, msOut: cut(X.msOut) };
  }
  const s0 = Math.max(0, Math.ceil(i0 - 0.5)),
    B = bars.slice(s0, Math.max(s0, Math.floor(i0 + n + 0.5))),
    O = out.slice(s0, s0 + B.length),
    Fo = fib.slice(s0, s0 + B.length),
    off = s0 - i0;
  const px = n => (n * (LAB_CH.k || 1)).toFixed(1); // screen pixels -> chart units
  const { W, H, L, R, T, Bm } = LAB_CH,
    ind0 = labBare ? labSitInd() : labInd(),
    fcOn = fib.map(f => f.touched && !f.prov), // Fib: FC lines once the 61.8 was touched since the fib was set
    lv = labBare && !labSitShow().fib ? [] : Fo.flatMap((o, i) => [o.lvl, o.boc, o.base, o.ext, ...(ind0.fc && fcOn[s0 + i] ? [labFc(o, ind0.fcA), labFc(o, ind0.fcB)] : [])]).filter(v => !Number.isNaN(v));
  // price range: fitted to the visible bars once (new view, double-click), then fixed: zooming and moving
  // sideways keep it; dragging up/down moves it, dragging the price axis stretches it
  if (labWin.lo == null && B.length) {
    const a0 = Math.min(...B.map(b => b.l), ...lv),
      a1 = Math.max(...B.map(b => b.h), ...lv),
      half = ((a1 - a0) * 1.08) / 2 || 1e-4;
    labWin.lo = (a0 + a1) / 2 - half;
    labWin.hi = (a0 + a1) / 2 + half;
  }
  const { lo, hi } = labWin;
  const y = v => T + ((hi - v) / (hi - lo)) * (H - T - Bm),
    dx = (W - L - R) / n,
    x = i => L + dx * (i + off + 0.5),
    bw = Math.max(1, dx * 0.6);
  const d = digitsOf(B),
    ind = ind0;
  const bg = ind.bg ? O.map((o, i) => (o.phase ? `<rect x="${x(i) - dx / 2}" y="${T}" width="${dx + 0.5}" height="${H - T - Bm}" fill="${LAB_PH[o.phase]}" fill-opacity=".15"/>` : "")).join("") : "";
  // Situations: the situation's candle on a band, a
  // label with what it is (drawn over the indicators)
  let mark = "",
    band = "",
    axTags = ""; // labels on the price axis, drawn outside the plot's clip
  if (labMark) {
    const ia = B.findIndex(b => b.t >= labMark[0]),
      iz = B.findLastIndex(b => b.t <= labMark[1]),
      xa = ia < 0 ? W : x(ia) - dx / 2,
      xz = iz < 0 ? L - dx : x(iz) + dx / 2,
      lab = labMark[2] || "",
      tw = px(lab.length * 6.6 + 14);
    // the situation is a moment (user, 2026-12-05): its candle on a band behind the candles, nothing faded
    if (xz > xa) band = `<rect x="${xa}" y="${T}" width="${xz - xa}" height="${H - T - Bm}" fill="#f5c518" fill-opacity=".28"/>`;
    // the Fib levels the situation needs: the level from where its fib was set to the candle that hit it, that candle marked
    // each fib they come from: its leg from the 100 to the 0, and those two lines, up to the last hit of that fib
    const at = t => (t < B[0].t || t > B[B.length - 1].t + 7 * 864e5 ? -1 : B.findLastIndex(b => b.t <= t)), // the bar holding t (a daily time on weekly candles)
      xAt = t => (at(t) < 0 ? (t < B[0].t ? 0 : W) : x(at(t))),
      tag = (x0, v, t) => `<text x="${x0 - +px(4)}" y="${y(v) + +px(4)}" text-anchor="end" style="font-size:${px(10)}px;fill:#131722">${t}</text>`,
      fibs = new Map();
    for (const h of labMark[3] || []) {
      const k = [h.fib.dir, h.fib.base, h.fib.ext].join("|");
      fibs.set(k, { ...h.fib, end: Math.max(h.i, (fibs.get(k) || {}).end || 0) });
    }
    const pt = labMark[4],
      cy = labMark[6];
    if (cy) {
      // the Blueprint cycle: its leg from the 100 (base) to the 0 (extreme), the 61.8 and the BOC, until the cycle changes
      const col = LAB_PH[1],
        xb = xAt(cy.baseT),
        xe = xAt(cy.extT),
        xr = xAt(cy.end) + dx / 2,
        hl = (v, x0, l, dash, c = col) => (Number.isNaN(v) ? "" : `<line x1="${x0}" x2="${xr}" y1="${y(v)}" y2="${y(v)}" stroke="${c}" stroke-width="1.5"${dash ? ` stroke-dasharray="${dash}"` : ""}/><text x="${xr - +px(3)}" y="${y(v) - +px(3)}" text-anchor="end" style="font-size:${px(10)}px;fill:${c}">${l}</text>`);
      mark += `<line x1="${xb}" y1="${y(cy.base)}" x2="${xe}" y2="${y(cy.ext)}" stroke="${col}" stroke-width="2"/>` + (cy.baseBos ? "" : hl(cy.base, xb, "100")) + hl(cy.ext, xe, "0") + hl(cy.lvl, xe, "61.8", "6 3") + hl(cy.boc, xAt(cy.bocT), "BOC", "2 3", "#131722");
      if (cy.touch) mark += `<circle cx="${xAt(cy.touch.t)}" cy="${y(cy.touch.v)}" r="${px(4.5)}" fill="#f5c518" stroke="#131722" stroke-width="1.5"/>`; // its text: in the situation's label
    }
    if (pt && pt.pts.length > 1) {
      // the situation's pattern: its legs, H1 / L1 / H2, and the FS and 100 to the situation's end
      const xe = xAt(labMark[1]) + dx / 2,
        x1 = t => xAt(t);
      // one colour for the pattern (BM blue, BW red), its points numbered: 1 at H1 (HH / LL), 2 at L1 (HL / LH), 3 at H2
      const col = pt.dir > 0 ? "#2962ff" : "#f23645";
      mark += `<path d="M${pt.pts.map(([t, v]) => `${x1(t).toFixed(1)},${y(v).toFixed(1)}`).join("L")}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"/>`;
      pt.pts.forEach(([t, v, l]) => {
        const n = { H1: 1, L1: 2, H2: 3 }[l];
        if (!n) return;
        const up = (n !== 2) === pt.dir > 0, // a high: the tag above it
          yy = Math.max(+T + +px(9), Math.min(H - Bm - +px(9), up ? y(v) - +px(12) : y(v) + +px(12))); // inside the chart
        mark += `<g><rect x="${x1(t) - +px(8)}" y="${yy - +px(8)}" width="${px(16)}" height="${px(16)}" rx="${px(3)}" fill="${col}"/><text x="${x1(t)}" y="${yy + +px(4)}" text-anchor="middle" style="font-size:${px(10)}px;font-weight:600;fill:#fff">${n}</text></g>`;
      });
      const h1 = pt.pts.find(q => q[2] === "H1"),
        l1 = pt.pts.find(q => q[2] === "L1");
      for (const [q, v, l] of [[h1, pt.fs, "FS"], [l1, pt.p100, "100"]])
        if (q && !Number.isNaN(v)) mark += `<line x1="${x1(q[0])}" x2="${xe}" y1="${y(v)}" y2="${y(v)}" stroke="#131722" stroke-width="1" stroke-dasharray="2 3"/><text x="${xe - +px(3)}" y="${y(v) - +px(3)}" text-anchor="end" style="font-size:${px(10)}px;fill:#131722">${l}</text>`;
    }
    const ps = labMark[5];
    if (ps) {
      // how long the phase lasted: a light tint behind its weeks, a strip along the bottom and its length in the date row after the situation's label (passed through within the week: no length)
      const pa = Math.max(0, xAt(ps.a) - dx / 2),
        pz = Math.min(W, xAt(ps.z) + dx / 2),
        c = LAB_PH[ps.ph],
        t = `${ps.n} week${ps.n === 1 ? "" : "s"}${ps.running ? " so far" : ""}`,
        w = +px(t.length * 6.6 + 14);
      if (pz > pa) {
        band = `<rect x="${pa}" y="${T}" width="${pz - pa}" height="${H - T - Bm}" fill="${c}" fill-opacity=".1"/>` + band;
        mark += `<rect x="${pa}" y="${H - Bm - +px(5)}" width="${pz - pa}" height="${px(5)}" fill="${c}"/>`;
        if (ps.n) {
          // in the date row under the chart, after the situation's label
          const lx = Math.max(pz, xa + +tw) + +px(4),
            px0 = lx + w > W - R ? Math.max(L, xa - w - +px(4)) : lx;
          axTags += `<g><rect x="${px0}" y="${H - Bm + +px(1)}" width="${w}" height="${px(18)}" fill="${c}"/><text x="${px0 + +px(7)}" y="${H - Bm + +px(14)}" style="font-size:${px(11)}px;fill:#fff">${t}</text></g>`;
        }
      }
    }
    for (const F of fibs.values()) {
      if (pt && F.base === pt.p100 && F.ext === pt.pts.at(-1)[1]) continue; // the pattern's own leg 3: drawn above
      const xb = xAt(F.baseT),
        xe = xAt(F.extT),
        xr = xAt(F.end);
      mark += `<line x1="${xb}" y1="${y(F.base)}" x2="${xe}" y2="${y(F.ext)}" stroke="#131722" stroke-width="2"/>`;
      for (const [v, t] of [[F.base, "100"], [F.ext, "0"]]) mark += `<line x1="${xb}" x2="${xr}" y1="${y(v)}" y2="${y(v)}" stroke="#131722" stroke-width="1"/>` + tag(xb, v, t);
    }
    // the hits: each level dashed to the candle that hit it and dotted on to its label on the price axis (never over the
    // candles; labels that would overlap are stacked); one dot per candle, on the furthest level it hit
    const dotAt = new Map(),
      tags = [];
    for (const h of labMark[3] || []) {
      const hi = at(h.i);
      if (hi < 0) continue;
      const x0 = xAt(h.fib.baseT),
        x1 = x(hi),
        yv = y(h.v),
        dv = dotAt.get(hi);
      mark += `<line x1="${x0}" x2="${x1}" y1="${yv}" y2="${yv}" stroke="#131722" stroke-width="1.5" stroke-dasharray="5 3"/><line x1="${x1}" x2="${W - R}" y1="${yv}" y2="${yv}" stroke="#131722" stroke-width="1" stroke-dasharray="1 3"/>`;
      if (dv == null || Math.abs(yv - y(h.fib.ext)) > Math.abs(dv - y(h.fib.ext))) dotAt.set(hi, yv);
      tags.push({ yv, label: h.label });
    }
    for (const [hi, yv] of dotAt) mark += `<circle cx="${x(hi)}" cy="${yv}" r="${px(4.5)}" fill="#f5c518" stroke="#131722" stroke-width="1.5"/>`;
    tags.sort((a, b) => a.yv - b.yv).forEach((t, k, A) => {
      if (k && t.yv < A[k - 1].yv + +px(19)) t.yv = A[k - 1].yv + +px(19);
      axTags += `<g><rect x="${W - R + +px(1)}" y="${t.yv - +px(9)}" width="${Math.min(+px(t.label.length * 6.6 + 14), R - +px(2))}" height="${px(18)}" rx="${px(3)}" fill="#131722"/><text x="${W - R + +px(7)}" y="${t.yv + +px(4)}" style="font-size:${px(11)}px;fill:#fff">${esc(t.label)}</text></g>`;
    });
    // the situation's label: in the date row under the chart, never over the candles
    if (lab && xz > xa) axTags += `<g><rect x="${xa}" y="${H - Bm + +px(1)}" width="${tw}" height="${px(18)}" fill="#131722"/><text x="${xa + +px(7)}" y="${H - Bm + +px(14)}" style="font-size:${px(11)}px;fill:#fff">${esc(lab)}</text></g>`;
  }
  const pline =
    ind.line !== "line"
      ? ""
      : O.map((o, i) => (i && o.phase ? `<line x1="${x(i - 1)}" y1="${y(B[i - 1].c)}" x2="${x(i)}" y2="${y(B[i].c)}" stroke="${LAB_PH[o.phase]}" stroke-width="2"/>` : "")).join("");
  // level lines: horizontal pieces only, a new value starts a new piece (no vertical joins)
  // tag: small text above the start of every piece (fib levels)
  // sizes in screen pixels: the chart is stretched to its box, so 1 px = W / box width chart units
  let lvTags = "";
  const pxu = LAB_CH.k || 1;
  // at the right end of the piece, just above the line, in the line's colour
  const fibC = ind.fibColor || "#1f3fb8",
    lvTag = (px, v, tag) => tag && (lvTags += `<text x="${(px - 2 * pxu).toFixed(1)}" y="${(y(v) - 2 * pxu).toFixed(1)}" text-anchor="end" style="font-size:${(10 * pxu).toFixed(1)}px" fill="${fibC}">${tag}</text>`);
  const step = (k, tag, src = O) => {
    let s = "",
      last = NaN,
      endX = 0;
    const close = () => !Number.isNaN(last) && lvTag(Math.min(endX, W - R), last, tag);
    src.forEach((o, i) => {
      const v = typeof k === "function" ? k(o, i) : o[k];
      if (v !== last) close();
      if (Number.isNaN(v)) return (last = NaN);
      if (v !== last) s += `M${(x(i) - dx / 2).toFixed(1)},${y(v).toFixed(1)}`;
      endX = x(i) + dx / 2;
      s += `H${endX.toFixed(1)}`;
      last = v;
    });
    close();
    return s;
  };
  const candles = B.map((b, i) => {
    const pc = i + s0 > 0 ? bars[i + s0 - 1].c : b.o,
      up = ind.pcColor ? b.c >= pc : b.c >= b.o,
      c = up ? "#4b77ef" : "#e75f61", // TradingView chart colours: body blue / red, dark border and wick
      top = y(Math.max(b.o, b.c)),
      h = Math.max(1, y(Math.min(b.o, b.c)) - top);
    return `<line x1="${x(i)}" x2="${x(i)}" y1="${y(b.h)}" y2="${y(b.l)}" stroke="#2e2e2e"/><rect x="${x(i) - bw / 2}" y="${top}" width="${bw}" height="${h}" fill="${c}" stroke="#2e2e2e"/>`;
  }).join("");
  const dots = O.map(
    (o, i) => `${ind.line === "dots" && o.phase ? `<circle cx="${x(i)}" cy="${y(B[i].c)}" r="${Math.min(4, Math.max(2, dx / 3))}" fill="${LAB_PH[o.phase]}" stroke="#000" stroke-width=".8"/>` : ""}${ind.labels && o.dot3 ? `<circle cx="${x(i)}" cy="${y(o.boc)}" r="2.5" fill="${LAB_PH[3]}" stroke="#000" stroke-width=".8"/>` : ""}`
  ).join("");
  // P1-P4 labels where the phase changes, once the bars are wide enough to read them (bullish: P2 below, the rest above)
  const tags =
    !ind.labels || (ind.line !== "dots" && ind.line !== "line") || dx < 9
      ? ""
      : O.map((o, i) => {
          const prev = i + s0 > 0 ? out[i + s0 - 1].phase : 0;
          if (!o.phase || o.phase === prev) return "";
          const above = o.phase === 2 ? o.dir === -1 : o.dir !== -1,
            yy = above ? y(B[i].h) - px(12) : y(B[i].l) + +px(12);
          return `<g><rect x="${x(i) - px(10)}" y="${yy - px(7)}" width="${px(20)}" height="${px(14)}" rx="${px(3)}" fill="${LAB_PH[o.phase]}"/><text x="${x(i)}" y="${yy + +px(4)}" text-anchor="middle" style="font-size:${px(10)}px" fill="#fff">P${o.phase}</text></g>`;
        }).join("");
  // market structure line through the confirmed swings (HH / LL, with the HL / LH between two of the same)
  let ms = "",
    swl = "";
  if (ind.msLine || ind.swings)
    (X.msOut || out).forEach(o => {
      const g = o.leg;
      if (!g || !g.from) return;
      const pts = [g.from, g.mid, g.to].filter(Boolean);
      if (pts[pts.length - 1][0] < s0 - 1 || pts[0][0] > s0 + B.length) return;
      const X = gi => x(gi - s0);
      if (ind.msLine) ms += `M${pts.map(([gi, v]) => `${X(gi).toFixed(1)},${y(v).toFixed(1)}`).join("L")}`;
      if (ind.swings) {
        const up = g.to[1] > pts[pts.length - 2][1],
          tag = (gi, v, t, above, col) => {
            const yy = above ? y(v) - px(11) : y(v) + +px(11);
            return `<g><rect x="${X(gi) - px(11)}" y="${yy - px(7)}" width="${px(22)}" height="${px(14)}" rx="${px(3)}" fill="${col}"/><text x="${X(gi)}" y="${yy + +px(4)}" text-anchor="middle" style="font-size:${px(9.5)}px" fill="#fff">${t}</text></g>`;
          };
        swl += tag(g.to[0], g.to[1], up ? "HH" : "LL", up, up ? "#2962ff" : "#f23645");
        if (g.mid) swl += tag(g.mid[0], g.mid[1], up ? "HL" : "LH", !up, up ? "rgba(242,54,69,.45)" : "rgba(41,98,255,.45)");
      }
    });
  // BOC like the indicator: one horizontal line per BOC, from the candle it comes from to where the next BOC
  // starts; not drawn while the leg is provisional (the BOC then still follows the close)
  // The 100 level the same way, from the HL / LH (or BOS swing) candle its body comes from
  const fromCandle = (vk, tk, skipProv, tag, skip) => {
    let d = "";
    const at = new Map(bars.map((b, i) => [b.t, i])),
      X = gi => x(gi - s0).toFixed(1);
    let cur = null;
    const end = gi => {
      if (cur && gi > s0 - 2 && cur.a < s0 + B.length + 1) {
        d += `M${X(cur.a)},${y(cur.v).toFixed(1)}H${X(gi)}`;
        lvTag(Math.min(W - R, +X(gi)), cur.v, tag);
      }
      cur = null;
    };
    fib.forEach((o, gi) => {
      if (Number.isNaN(o[vk]) || (skipProv && o.prov) || (skip && skip(o, gi))) return end(cur ? cur.last : gi);
      if (cur && cur.v === o[vk] && cur.t === o[tk]) return (cur.last = gi);
      end(gi);
      cur = { v: o[vk], t: o[tk], a: at.has(o[tk]) ? Math.min(at.get(o[tk]), gi) : gi, last: gi };
    });
    end(cur ? cur.last : 0);
    return d;
  };
  // the fib on the reference bar (Situations: the situation's last week, nothing drawn after it, like bar replay; else
  // the last bar) in full; old fibs, the latest "Old fibs kept" of them, faded or not drawn
  const ref = X.at ?? fib.length - 1,
    fk = gi => (fib[gi] && fib[gi].dir && !fib[gi].prov ? `${fib[gi].dir}|${fib[gi].ext}|${fib[gi].base}` : null),
    cf = fib[ref],
    isCur = gi => !!cf && !!fib[gi] && fib[gi].dir === cf.dir && fib[gi].ext === cf.ext && fib[gi].base === cf.base,
    oldKeys = new Set();
  if (ind.fibHist !== "none")
    for (let gi = ref; gi >= 0 && oldKeys.size < Math.max(1, ind.fibKeep || 10); gi--) {
      const k = fk(gi);
      if (k && !isCur(gi)) oldKeys.add(k);
    }
  const show = (gi, cur) => gi <= ref && (cur ? isCur(gi) : !isCur(gi) && oldKeys.has(fk(gi))),
    only = (cur, f) => (o, i) => (show(s0 + i, cur) ? f(o, i) : NaN);
  const fibSvg = cur => {
    const op = cur ? "" : ' stroke-opacity=".3"',
      tg = t => (cur ? t : ""), // level tags on the current fib only
      bocP = ind.boc ? fromCandle("boc", "bocT", true, "", (o, gi) => !show(gi, cur)) : "",
      b100P = ind.levels ? fromCandle("base", "baseT", false, tg("100"), (o, gi) => o.baseBos || !show(gi, cur)) : "";
    return `${ind.levels ? `<path d="${step(only(cur, o => (o.prov ? NaN : o.ext)), tg("0"), Fo)}${step(only(cur, o => (o.prov ? NaN : o.lvl)), tg("61.8"), Fo)}${b100P}" fill="none" stroke="${fibC}" stroke-width="1"${op}/>` : ""}
  ${bocP ? `<path d="${bocP}" fill="none" stroke="#000" stroke-width="2"${op}/>` : ""}
  ${ind.fc ? `<path d="${step(only(cur, (o, i) => (fcOn[s0 + i] ? labFc(o, ind.fcA) : NaN)), tg(`-${ind.fcA}`), Fo)}${step(only(cur, (o, i) => (fcOn[s0 + i] ? labFc(o, ind.fcB) : NaN)), tg(`-${ind.fcB}`), Fo)}" fill="none" stroke="${fibC}" stroke-width="1" stroke-dasharray="5 4"${op}/>` : ""}`;
  };
  const fibOld = fibSvg(false),
    fibCur = fibSvg(true);
  // Blueprint "MS line": the market structure line, cut and coloured where each phase starts (P labels at the cuts);
  // the live leg from the last swing to the close dashed (blueprint.pine f_drawPiece)
  let pms = "";
  if (ind.line === "ms") {
    const X0 = gi => x(gi - s0),
      piece = (a, va, z, vz, live) => {
        if (z <= a || z < s0 - 1 || a > s0 + B.length) return;
        const cuts = [a];
        for (let k = a + 1; k < z; k++) if (out[k].phase && out[k].phase !== out[k - 1].phase) cuts.push(k);
        cuts.push(z);
        for (let k = 0; k + 1 < cuts.length; k++) {
          const x1 = cuts[k], x2 = cuts[k + 1], at = g => va + ((vz - va) * (g - a)) / (z - a), ph = out[x1].phase || 0;
          pms += `<line x1="${X0(x1)}" y1="${y(at(x1))}" x2="${X0(x2)}" y2="${y(at(x2))}" stroke="${LAB_PH[ph]}" stroke-width="2"${live ? ' stroke-dasharray="5 4"' : ""}/>`;
          if (ind.labels && k > 0 && dx >= 9) {
            const above = ph === 2 ? out[x1].dir === -1 : out[x1].dir === 1,
              yy = above ? y(at(x1)) - +px(10) : y(at(x1)) + +px(10);
            pms += `<g><rect x="${X0(x1) - +px(9)}" y="${yy - +px(6)}" width="${px(18)}" height="${px(12)}" rx="${px(3)}" fill="${LAB_PH[ph]}"/><text x="${X0(x1)}" y="${yy + +px(3.5)}" text-anchor="middle" style="font-size:${px(8.5)}px" fill="#fff">P${ph}</text></g>`;
          }
        }
      };
    let last = null;
    out.forEach(o => {
      const g = o.swing && o.leg;
      if (!g || !g.from) return;
      const pts = [g.from, g.mid, g.to].filter(Boolean);
      for (let k = 0; k + 1 < pts.length; k++) piece(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1], false);
      last = g.to;
    });
    const lb = X.at ?? bars.length - 1;
    if (last) piece(last[0], last[1], lb, bars[lb].c, true);
  }
  // tables on the situation's last week (X.at), like the indicators on their last bar: the Blueprint's phase top right,
  // Market Structure's bottom right
  let tables = "";
  if (labBare) {
    const cell = (xr, yy, txt, bg, w) => `<rect x="${xr - w}" y="${yy}" width="${w}" height="${px(18)}" fill="${bg}"/><text x="${xr - w / 2}" y="${yy + +px(12.5)}" text-anchor="middle" style="font-size:${px(11)}px" fill="#fff">${txt}</text>`;
    const xr = W - R - +px(4);
    if (ind.line !== undefined && labSitShow().blueprint) {
      const ph = out[X.at ?? out.length - 1].phase || 0;
      tables += cell(xr, T + +px(4), `Phase ${["Unclear", "1 - Corrective", "2 - Impulsive", "3 - Pause / reversal", "4 - Extensive"][ph]}`, ph ? LAB_PH[ph] : "#787b86", +px(150));
    }
    if (ind.msTable && labSitShow().ms && X.msOut) {
      const m = X.msOut[X.at ?? X.msOut.length - 1],
        f = (v, none) => (v === 1 ? "Bullish" : v === -1 ? "Bearish" : none),
        c = v => (v === 1 ? "#2962ff" : v === -1 ? "#f23645" : "#787b86"),
        y0 = H - Bm - +px(4) - 3 * +px(18);
      tables += cell(xr, y0, `Structure: ${f(m.structure, "None")}`, c(m.structure), +px(130)) + cell(xr, y0 + +px(18), `Trend: ${f(m.trend, "Neutral")}`, c(m.trend), +px(130)) + (m.bos ? cell(xr, y0 + 2 * +px(18), "BOS", "#000", +px(130)) : "");
    }
  }
  const yt = [0, 0.25, 0.5, 0.75, 1].map(f => lo + (hi - lo) * f);
  const years = B.map((b, i) => [i, new Date(b.t).getUTCFullYear()]).filter(([i, yr], k, a) => k && yr !== a[k - 1][1]);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Weekly candles of ${esc(labRes.pair)} with the phase of each week" style="display:block;background:#9c9c9c;border-radius:6px;--line:rgba(0,0,0,.14);--muted:#2b2b2b">
  <style>#labChartBox line,#labChartBox path,#labChartBox rect,#labChartBox circle{vector-effect:non-scaling-stroke}</style>
  ${yt.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${W - R + +px(6)}" y="${y(v) + +px(4)}" style="font-size:${px(11)}px" fill="var(--muted)">${labFmt(v, d)}</text>`).join("")}
  ${years.map(([i, yr]) => `<line x1="${x(i) - dx / 2}" x2="${x(i) - dx / 2}" y1="${T}" y2="${H - Bm}" stroke="var(--line)" stroke-dasharray="2 3"/><text x="${x(i) - dx / 2 + +px(3)}" y="${H - px(6)}" style="font-size:${px(11)}px" fill="var(--muted)">${yr}</text>`).join("")}
  <defs><clipPath id="labClip"><rect x="0" y="${T}" width="${W - R}" height="${H - T - Bm}"/></clipPath></defs>
  <g clip-path="url(#labClip)">${bg}${band}${candles}
  ${fibOld}
  ${fibCur}
  ${ms ? `<path d="${ms}" fill="none" stroke="${esc(ind.msColor)}" stroke-width="2" stroke-linejoin="round"/>` : ""}
  ${lvTags}${pline}${dots}${tags}${swl}${labPatsSvg(ind.pats && X.pats && { ...X.pats, last: X.at ?? bars.length - 1 }, ind, bars, s0, B.length, x, y, dx, px)}${pms}${mark}</g>${axTags}${tables}
  <line id="labCross" x1="-10" x2="-10" y1="${T}" y2="${H - Bm}" stroke="var(--muted)" stroke-dasharray="3 3" pointer-events="none"/>
  <g id="labCrossY" visibility="hidden" pointer-events="none"><line x1="${L}" x2="${W - R}" y1="0" y2="0" stroke="var(--muted)" stroke-dasharray="3 3"/><rect x="${W - R + 1}" y="${-px(9)}" width="${R - 2}" height="${px(18)}" rx="${px(3)}" fill="#d1d4dc"/><text x="${W - R + +px(6)}" y="${px(4)}" style="font-size:${px(11)}px" fill="#131722"></text></g></svg>`;
}
const digitsOf = B => (B.some(b => b.c > 20) ? 3 : 5);

// full screen: the chart panel covers the window (and the browser goes full screen); the chart gets taller to fill it
let labFull = false;
function labFullSet(on) {
  labFull = on;
  const fs = document.fullscreenElement;
  if (on && !fs && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  if (!on && fs) document.exitFullscreen().catch(() => {});
  labRender();
}
document.addEventListener("fullscreenchange", () => !document.fullscreenElement && labFull && labFullSet(false));
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (labCog && document.getElementById("labIndPanel")) return (labCog = false), labRender(); // Esc closes the settings first, then full screen
  if (labFull) labFullSet(false);
});
window.addEventListener("resize", () => {
  const box = (labFull || (labBare && labSel.view === "sit")) && document.getElementById("labChartBox");
  if (box) box.innerHTML = labChartNow();
});

const labHeadH = () => document.querySelector("body > header, header")?.offsetHeight || 0; // the app's sticky header
function labChartNow() {
  LAB_CH.H = labFull ? Math.max(340, Math.round((LAB_CH.W * (innerHeight - 90)) / Math.max(300, innerWidth - 40))) : 340;
  // the chart is stretched to its box: k = chart units per screen pixel, so text, tags and margins keep their
  // screen size (price column 60 px, years row 20 px) at any width
  const boxW = labFull ? innerWidth - 40 : document.getElementById("labChartBox")?.clientWidth || (document.getElementById("view-lab")?.clientWidth || LAB_CH.W) - 36;
  LAB_CH.k = LAB_CH.W / Math.max(200, boxW);
  // Situations: 90% of its width, at most the window's height under the app's sticky header (screen pixels)
  if (labBare && !labFull) LAB_CH.H = Math.round(LAB_CH.k * Math.max(300, Math.min(innerHeight - labHeadH() - (innerWidth >= 1000 ? 110 : 200), Math.max(200, boxW) * 0.9)));
  LAB_CH.R = Math.round(60 * LAB_CH.k);
  LAB_CH.Bm = Math.round(20 * LAB_CH.k);
  LAB_CH.T = Math.round(10 * LAB_CH.k);
  const t = labRes.test,
    len = t.bars.length;
  if (!labWin) {
    // Situations: at least a year, wide enough for the whole situation with some weeks before it and about a third
    // of the view after it (what came next)
    const a = labMark ? t.bars.findIndex(b => b.t >= Math.min(labMark[0], ...(labMark[3] || []).map(h => h.fib.baseT), ...(labMark[4] ? [labMark[4].pts[0][0]] : []), ...(labMark[6] ? [labMark[6].baseT] : []))) : -1, // with the fibs the situation's levels come from
      z = labMark ? t.bars.findLastIndex(b => b.t <= labMark[1]) : -1,
      n = Math.min(len, labBare ? Math.max(52, Math.round((z - a + 1) * 1.5) + 6) : labSel.span),
      pre = Math.max(4, Math.round((n - (z - a + 1)) * 0.3));
    labWin = { i0: a < 0 ? len - n : Math.max(0, Math.min(len - n, a - pre)), n };
  }
  labWin.n = Math.max(Math.min(len, 8), Math.min(len * 2, labWin.n));
  const keep = Math.min(3, len); // drag past either end, keeping a few bars in view
  labWin.i0 = Math.max(keep - labWin.n, Math.min(len - keep, labWin.i0));
  return labChart(t.bars, t.out, t.fib, labWin.i0, labWin.n, { pats: t.pats, msOut: t.msOut, at: t.at });
}
// a week's details as one line: shown on hover, copied on click (to paste when something looks wrong)
function labWeekLine(i) {
  const t = labRes.test,
    b = t.bars[i],
    o = t.out[i],
    d = digitsOf(t.bars),
    sd = v => (v === 1 ? "bullish" : v === -1 ? "bearish" : "none");
  if (labBare) return `${labRes.pair} ${t.tf === "D" ? "day" : "week"} ${labIso(b.t)}: O ${labFmt(b.o, d)} H ${labFmt(b.h, d)} L ${labFmt(b.l, d)} C ${labFmt(b.c, d)}`;
  return `${labRes.pair} week ${labIso(b.t)}: O ${labFmt(b.o, d)} H ${labFmt(b.h, d)} L ${labFmt(b.l, d)} C ${labFmt(b.c, d)} · phase ${o.phase}${o.changes.length ? ` (changes ${o.changes.join(" > ")})` : ""} · cycle ${o.dir > 0 ? "bullish" : o.dir < 0 ? "bearish" : "none"} · structure ${sd(o.structure)} · trend ${sd(o.trend)}${o.swing ? ` · new ${o.swing > 0 ? "HH" : "LL"}` : ""}${o.bos ? " · BOS" : ""} · 61.8 ${labFmt(o.lvl, d)} · BOC ${labFmt(o.boc, d)} · ${labFcName(labInd().fcA)} ${labFmt(labFc(o, labInd().fcA), d)} · ${labFcName(labInd().fcB)} ${labFmt(labFc(o, labInd().fcB), d)}${o.dot3 ? " · BOC touched" : ""}${o.prov ? " · provisional" : ""}${o.closed ? "" : " · open week"} · test from ${t.from} · rules ${PhaseEngine.RULES}`;
}
// short version for hovering: one line, so the chart never moves
function labWeekShort(i) {
  const t = labRes.test,
    b = t.bars[i],
    o = t.out[i],
    d = digitsOf(t.bars),
    sd = v => (v === 1 ? "↑" : v === -1 ? "↓" : "–");
  if (labBare) return `${labIso(b.t)} · O ${labFmt(b.o, d)} H ${labFmt(b.h, d)} L ${labFmt(b.l, d)} C ${labFmt(b.c, d)}`;
  return `${labIso(b.t)} · P${o.phase}${o.changes.length > 1 ? ` (${o.changes.join(">")})` : ""} · cycle ${sd(o.dir)} · MS ${sd(o.structure)} · trend ${sd(o.trend)}${o.swing ? ` · ${o.swing > 0 ? "HH" : "LL"}` : ""}${o.bos ? " · BOS" : ""} · 61.8 ${labFmt(o.lvl, d)} · 100 ${labFmt(o.base, d)} · BOC ${labFmt(o.boc, d)} · FC ${labFmt(labFc(o, labInd().fcA), d)} / ${labFmt(labFc(o, labInd().fcB), d)} · C ${labFmt(b.c, d)}`;
}
function labChartBind() {
  const box = $("#labChartBox"),
    info = $("#labInfo");
  if (!box) return;
  const { W, L, R } = LAB_CH;
  const redraw = () => (box.innerHTML = labChartNow());
  // pointer position -> fraction of the plot width and bar index
  const at = e => {
    const r = box.getBoundingClientRect(),
      f = ((e.clientX - r.left) / r.width) * W;
    const u = (f - L) / (W - L - R);
    const i = Math.floor(labWin.i0 + u * labWin.n);
    return { u, i, px: r.width, ok: u >= 0 && u < 1 && i >= 0 && i < labRes.test.bars.length };
  };
  box.onwheel = e => {
    e.preventDefault();
    const { u } = at(e),
      anchor = labWin.i0 + u * labWin.n,
      n = labWin.n * (e.deltaY > 0 ? 1.15 : 1 / 1.15);
    labWin = { ...labWin, n, i0: anchor - u * n };
    redraw();
  };
  let drag = null;
  box.onpointerdown = e => {
    const { u } = at(e);
    drag = { x: e.clientX, y: e.clientY, i0: labWin.i0, lo: labWin.lo, hi: labWin.hi, axis: u >= 1, moved: false };
    box.setPointerCapture(e.pointerId);
  };
  box.onpointermove = e => {
    if (drag) {
      const r = box.getBoundingClientRect(),
        plotPx = (r.height * (LAB_CH.H - LAB_CH.T - LAB_CH.Bm)) / LAB_CH.H,
        dy = e.clientY - drag.y;
      const dxBars = ((e.clientX - drag.x) / at(e).px) * (W / (W - L - R)) * labWin.n;
      if (Math.abs(e.clientX - drag.x) > 3 || Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved) {
        if (drag.axis) {
          // price scale: drag down = squeeze, around the middle
          const mid = (drag.lo + drag.hi) / 2,
            half = ((drag.hi - drag.lo) / 2) * Math.exp(dy * 0.006);
          labWin.lo = mid - half;
          labWin.hi = mid + half;
        }
        else {
          labWin.i0 = drag.i0 - dxBars;
          const shift = (dy / plotPx) * (drag.hi - drag.lo); // drag down = see higher prices
          labWin.lo = drag.lo + shift;
          labWin.hi = drag.hi + shift;
        }
        redraw();
        box.style.cursor = "grabbing";
      }
      return;
    }
    const { i, ok, u } = at(e);
    // horizontal line + price at the cursor, anywhere over the plot
    const cy = $("#labCrossY");
    if (cy) {
      const r = box.getBoundingClientRect(),
        fy = ((e.clientY - r.top) / r.height) * LAB_CH.H,
        inY = fy >= LAB_CH.T && fy <= LAB_CH.H - LAB_CH.Bm;
      cy.setAttribute("visibility", inY && u >= 0 && u < 1 ? "visible" : "hidden");
      if (inY) {
        cy.setAttribute("transform", `translate(0,${fy.toFixed(1)})`);
        const price = labWin.hi - ((fy - LAB_CH.T) / (LAB_CH.H - LAB_CH.T - LAB_CH.Bm)) * (labWin.hi - labWin.lo);
        cy.querySelector("text").textContent = labFmt(price, digitsOf(labRes.test.bars));
      }
    }
    const cross = $("#labCross");
    if (!ok) return cross && cross.setAttribute("x1", -10);
    const cx = L + (W - L - R) * ((i - labWin.i0 + 0.5) / labWin.n);
    if (cross) cross.setAttribute("x1", cx), cross.setAttribute("x2", cx);
    info.textContent = labWeekShort(i);
  };
  box.onpointerleave = () => {
    const cy = $("#labCrossY"),
      cross = $("#labCross");
    if (cy) cy.setAttribute("visibility", "hidden");
    if (cross) cross.setAttribute("x1", -10), cross.setAttribute("x2", -10);
  };
  box.onpointerup = e => {
    const d = drag;
    drag = null;
    box.style.cursor = "crosshair";
    if (d && !d.moved) {
      const { i, ok } = at(e);
      if (ok && navigator.clipboard)
        navigator.clipboard.writeText(labWeekLine(i)).then(() => toast("Week details copied: paste them in the chat"), () => {});
    }
  };
  box.ondblclick = () => {
    labWin = null;
    redraw();
  };
}

// indicator settings, the same as the Blueprint (Pine) inputs: behind the cog on the chart
let labCog = false;
// indicator settings, the same as the Pine indicator's: Style (what is drawn) and Rules (re-runs the engine)
// its styles live here, not in app.css, so a cached stylesheet can never leave the panel unstyled
(() => {
  if (document.getElementById("labset-css")) return;
  const st = document.createElement("style");
  st.id = "labset-css";
  st.textContent = `/* Lab: indicator settings panel (Style / Rules) */
.labset {
  position: absolute;
  top: 0;
  right: 72px;
  z-index: 5;
  width: 320px;
  max-width: calc(100% - 16px);
  max-height: min(70vh, 460px);
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  font-size: 13px;
  color: var(--ink);
}
.labset .ls-top,
.labset .ls-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
}
.labset .ls-top { border-bottom: 1px solid var(--line); }
.labset .ls-foot { border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
.labset .ls-body { overflow: auto; padding: 4px 12px 10px; }
.labset .ls-segs { gap: 4px; flex-wrap: nowrap; }
.labset .ls-segs label.seg span { padding: 4px 10px; font-size: 13px; }
.labset .ls-x {
  border: 0;
  background: none;
  color: var(--muted);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 6px;
}
.labset .ls-x:hover { color: var(--ink); }
.labset .ls-sec { padding: 8px 0 4px; }
.labset .ls-sec + .ls-sec { border-top: 1px solid var(--line); }
.labset .ls-h {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  margin-bottom: 2px;
}
.labset .ls-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  min-height: 32px;
}
.labset .ls-tog { display: flex; align-items: center; gap: 8px; cursor: pointer; flex: 1; }
.labset .ls-tog input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
.labset .ls-num { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); }
.labset .ls-num input {
  width: 56px;
  padding: 3px 6px;
  font-size: 13px;
  text-align: right;
}
.labset .ls-sws { display: inline-flex; gap: 8px; }
.labset .ls-sw { display: inline-flex; align-items: center; gap: 3px; color: var(--muted); font-size: 12px; }
.labset input[type="color"] {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: none;
  cursor: pointer;
}`;
  document.head.appendChild(st);
})();
let labCogTab = "style";
// only: one indicator's settings (Situations' legend ⚙: blueprint, ms, fib, patterns), no Style / Rules tabs
function labIndPanel(only = null) {
  const I = labInd(),
    sw = (k, t) => `<input type="color" data-ind="${k}" value="${I[k]}" title="${t}" aria-label="${t}">`,
    tog = (k, l, extra = "") => `<div class="ls-row"><label class="ls-tog"><input type="checkbox" data-ind="${k}" ${I[k] ? "checked" : ""}><span>${l}</span></label>${extra}</div>`,
    num = (k, l, st, mn, unit = "", hint = "") =>
      `<div class="ls-row"><label for="labI-${k}" ${hint ? `title="${hint}"` : ""}>${l}</label><span class="ls-num"><input type="number" id="labI-${k}" data-ind="${k}" value="${I[k]}" step="${st}" min="${mn}">${unit}</span></div>`,
    sec = (t, body) => `<div class="ls-sec"><div class="ls-h">${t}</div>${body}</div>`;
  const radio = (k, l, opts) =>
    `<div class="ls-row"><span>${l}</span><div class="segs ls-segs" role="radiogroup" aria-label="${l}">${opts
      .map(([v, t]) => `<label class="seg"><input type="radio" name="labI-${k}" data-ind="${k}" value="${v}" ${I[k] === v ? "checked" : ""}><span>${t}</span></label>`)
      .join("")}</div></div>`;
  // Start N back: the situation's lookback (Weekly), the same for every indicator on the chart
  const lookRow = l =>
    `<div class="ls-row"><label for="lsLookI" title="The situation's lookback (Weekly): every indicator on the chart starts there">${l}</label><span class="ls-num"><input type="number" id="lsLookI" data-lslook value="${(labSel.sit || {}).look ?? ""}" step="1" min="5" placeholder="All"></span></div>`;
  const S = {};
  S.phases = sec("Phases", `
      <div class="ls-row"><span>Line</span><div class="segs ls-segs" role="radiogroup" aria-label="Line">${[["dots", "Price dots"], ["line", "Price line"], ["ms", "MS line"], ["off", "Off"]]
        .map(([v, l]) => `<label class="seg"><input type="radio" name="labI-line" data-ind="line" value="${v}" ${I.line === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>
      ${tog("labels", "Phase labels P1–P4")}
      ${tog("bg", "Background shading")}
      <div class="ls-row"><span>Colours</span><span class="ls-sws">${[1, 2, 3, 4].map(n => `<span class="ls-sw">${n}${sw("c" + n, ["", "1 Corrective", "2 Impulsive", "3 Pause / reversal", "4 Extensive"][n])}</span>`).join("")}</span></div>`);
  S.fib = sec("Fib", `
      ${only ? "" : `<div class="ls-row"><span>Swings</span><div class="segs ls-segs" role="radiogroup" aria-label="Fib swings">${[["outer", "Outer"], ["inner", "Inner"]]
        .map(([v, l]) => `<label class="seg"><input type="radio" name="labI-fibSrc" data-ind="fibSrc" value="${v}" ${I.fibSrc === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>`}
      ${tog("levels", "0 · 61.8 · 100")}
      ${tog("boc", "BOC (outer)")}
      ${tog("fc", "Fib completions −27 / −68")}
      ${only ? `<div class="ls-row"><span>Colour</span>${sw("fibColor", "Fib colour")}</div>
      ${radio("fibHist", "Old fibs", [["faded", "Faded"], ["none", "None"]])}
      ${num("fibKeep", "Old fibs kept", 1, 1)}` : ""}`);
  S.ms = sec("Market structure", `
      ${tog("msLine", "MS line", sw("msColor", "MS line colour"))}
      ${tog("swings", "Swing labels HH · HL · LL · LH")}
      ${only ? tog("msTable", "Table") : ""}`);
  // the TradingView inputs, in its order (Situations' legend ⚙)
  S.patterns = sec("Patterns", `
      ${only ? "" : radio("patSrc", "Swings", [["outer", "Outer"], ["inner", "Inner"]])}
      ${lookRow("Start N candles back (outer)")}
      ${tog("patPc", "Candle colour vs previous close")}
      ${num("patDepth", "Max nesting depth shown", 1, 0, "", "0 = only the outermost patterns")}
      ${radio("patHist", "Ended patterns", [["faded", "Faded"], ["tag", "Tag only"], ["none", "None"]])}
      ${num("patKeep", "Ended patterns kept", 1, 1)}
      ${tog("patLegs", "Legs 1-3")}
      ${tog("patZone", "Zone between FS and 100")}
      <div class="ls-row"><span>Colours</span><span class="ls-sws"><span class="ls-sw">BM${sw("cBM", "BM colour")}</span><span class="ls-sw">BW${sw("cBW", "BW colour")}</span></span></div>`);
  S.msRules = sec("Rules", `
      ${lookRow("Start N candles back")}
      ${tog("msPc", "Candle colour vs previous close")}`);
  S.fibRules = sec("Rules", `
      ${lookRow("Start N candles back")}
      ${tog("fibPc", "Candle colour vs previous close")}`);
  S.bpRules = sec("Rules", `
      ${lookRow("Start N weeks back")}
      ${tog("pcColor", "Candle colour vs previous close")}`);
  S.history = sec("History", `
      ${tog("pcColor", "Candle colour vs previous close")}`);
  S.impulse = sec("Impulsive close (phase 4)", `
      ${num("avgLen", "Average body over", 1, 1, "wk")}
      ${num("bodyMult", "Min body", 0.1, 0, "× avg")}
      ${num("distMult", "Min close past BOC", 0.1, 0, "× avg")}`);
  const style = S.phases + S.fib + S.ms,
    rules = S.history + S.impulse;
  if (only) {
    const body = { blueprint: S.phases + S.bpRules + S.impulse, ms: S.ms + S.msRules, fib: S.fib + S.fibRules, patterns: S.patterns }[only];
    return `<div id="labIndPanel" class="labset" role="dialog" aria-label="${esc(LAB_SIT_INDS.find(([k]) => k === only)[1])} settings">
    <div class="ls-top"><b style="font-size:13px">${esc(LAB_SIT_INDS.find(([k]) => k === only)[1])}</b><button type="button" class="ls-x" id="labCogX" aria-label="Close settings">×</button></div>
    <div class="ls-body">${body}</div>
    <div class="ls-foot"><span>Kept for the next visit</span></div>
  </div>`;
  }
  return `<div id="labIndPanel" class="labset" role="dialog" aria-label="Indicator settings">
    <div class="ls-top"><div class="segs ls-segs" role="tablist">${[["style", "Style"], ["rules", "Rules"]]
      .map(([v, l]) => `<label class="seg"><input type="radio" name="labCogTab" value="${v}" data-cogtab ${labCogTab === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>
      <button type="button" class="ls-x" id="labCogX" aria-label="Close settings">×</button></div>
    <div class="ls-body">${labCogTab === "style" ? style : rules}</div>
    <div class="ls-foot">${labCogTab === "rules" ? `<span>Changes here re-run the phases</span>` : "<span></span>"}<button type="button" class="btn small ghost" id="labIndReset">Reset all</button></div>
  </div>`;
}

// Situations: the chart's indicator legend, top left like TradingView's: a name per indicator, an eye to show or
// hide it, ⚙ for its settings
function labSitLegend() {
  const v = labSitShow(),
    eye = on =>
      on
        ? `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`
        : `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4 4l16 16" stroke="currentColor" stroke-width="1.6"/></svg>`,
    gear = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  return `<div class="ls-legend" role="group" aria-label="Indicators">${LAB_SIT_INDS.map(
    ([k, l]) => `<div class="ls-leg${v[k] ? "" : " off"}"><span>${l}</span>
      <button type="button" data-lsshow="${k}" aria-pressed="${v[k]}" title="${v[k] ? "Hide" : "Show"} ${l}" aria-label="${v[k] ? "Hide" : "Show"} ${l}">${eye(v[k])}</button>
      <button type="button" data-lscog="${k}" aria-expanded="${labCog === k}" title="${l} settings" aria-label="${l} settings">${gear}</button></div>`
  ).join("")}</div>`;
}
// the weekly chart panel (span buttons, ⚙, full screen, close) of the Blueprint page and Situations: r = labRes
function labChartPanel(r, title, close) {
  return `<div class="panel" ${labFull ? `style="position:fixed;inset:0;z-index:100;margin:0;border-radius:0;overflow:auto"` : ""}><div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><span class="eyebrow">${title}</span>
    <div class="row" style="gap:6px">${labBare ? `<div class="segs" role="radiogroup" aria-label="Candles">${[["W", "Weekly"], ["D", "Daily"]].map(([v, l]) => `<label class="seg"><input type="radio" name="lsCtf" data-lsctf="${v}" ${(labSel.sit.ctf || "W") === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>` : ""}${labBare ? "" : [
      [52, "1Y"],
      [104, "2Y"],
      [260, "5Y"],
      [1e9, "All"],
    ]
      .map(([n, l]) => `<button type="button" class="btn small ${labSel.span === n ? "" : "ghost"}" data-labspan="${n}">${l}</button>`)
      .join("")}${labBare ? "" : `<button type="button" class="btn small ${labCog ? "" : "ghost"}" id="labCog" title="Indicator settings" aria-label="Indicator settings" aria-expanded="${labCog}">⚙</button>`}<button type="button" class="btn small ${labFull ? "" : "ghost"}" id="labFull" title="${labFull ? "Exit full screen (Esc)" : "Full screen"}" aria-label="Full screen" aria-pressed="${labFull}">⛶</button>${close}</div></div>
    <div style="position:relative">${labCog ? labIndPanel(labBare ? labCog : null) : ""}${labBare ? labSitLegend() : ""}
      <div id="labInfo" class="hint num" style="position:absolute;top:0;left:8px;right:72px;margin:0;font-size:12px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;background:var(--paper);opacity:.92;padding:2px 6px;border-radius:6px">Scroll to zoom · drag to move · double-click to reset · click a week to copy its details</div>
      <div id="labChartBox" style="touch-action:none;cursor:crosshair;user-select:none">${labChartNow()}</div>
    </div>
    <p class="hint" ${labFull || labBare ? "hidden" : ""}>Dots: phase at the weekly close (${[1, 2, 3, 4].map(p => `<span style="color:${LAB_PH[p]}">●</span> ${p}`).join(" ")}). Fib: blue lines 0, 61.8 and 100, black: BOC, blue dashed: fib completions (once the 61.8 is touched). Small yellow dot: BOC touched on the way to phase 4.</p></div>`;
}

// the Blueprint page: a row per ticked pair (its state now), the chart of one pair, phase changes over all of them
function labView() {
  const sel = labSel.pairs.filter(p => labResAll[p] && labResAll[p].test && labResAll[p].test.out.length);
  if (!sel.length) return "";
  const struct = v => (v === 1 ? "Bullish" : v === -1 ? "Bearish" : "None"),
    I = labInd();
  const rows = sel
    .map(p => {
      const R = labResAll[p],
        o = R.test.out,
        cur = o[o.length - 1],
        d = digitsOf(R.test.bars),
        fc = I.fc && labFcOn(o).at(-1),
        open = labSel.chart === p;
      return `<tr${open ? ' style="background:var(--soft,rgba(127,127,127,.08))"' : ""}><th style="text-align:left">${esc(p)}</th>
        <td><span class="btn small" style="background:${LAB_PH[cur.phase]};color:#fff;border-color:transparent;pointer-events:none">${LAB_PHN[cur.phase]}</span></td>
        <td>${struct(cur.structure)}</td><td>${struct(cur.trend)}${cur.bos ? " · <b>BOS</b>" : ""}${cur.prov ? ` <span class="hint" style="margin:0">provisional</span>` : ""}</td>
        <td class="r num">${labFmt(cur.lvl, d)}</td><td class="r num">${cur.baseBos ? "—" : labFmt(cur.base, d)}</td><td class="r num">${labFmt(cur.boc, d)}</td>
        <td class="r num">${fc ? `${labFmt(labFc(cur, I.fcA), d)} / ${labFmt(labFc(cur, I.fcB), d)}` : "—"}</td>
        <td class="hint" style="margin:0">${labDate(cur.t)}${cur.closed ? "" : " · open"}</td>
        <td class="r"><button type="button" class="btn small ${open ? "" : "ghost"}" data-labchart="${esc(p)}">${open ? "Close chart" : "Open chart"}</button></td></tr>`;
    })
    .join("");
  // phase changes summed over the pairs
  const m = [0, 1, 2, 3, 4].map(() => [0, 0, 0, 0, 0]);
  let closedN = 0;
  for (const p of sel) {
    const o = labResAll[p].test.out,
      t = labTransitions(o);
    t.forEach((r, f) => r.forEach((n, k) => (m[f][k] += n)));
    closedN += o.filter(x => x.closed).length;
  }
  const row = f => {
    const tot = m[f].reduce((a, b) => a + b, 0);
    return `<tr><th style="text-align:left"><span style="color:${LAB_PH[f]}">●</span> ${f}</th>${[1, 2, 3, 4]
      .map(t => (t === f ? `<td class="r hint">—</td>` : `<td class="r num">${m[f][t] ? `${m[f][t]} <small class="hint">${fmtP(m[f][t] / tot)}</small>` : "0"}</td>`))
      .join("")}<td class="r num">${tot}</td></tr>`;
  };
  labRes = sel.includes(labSel.chart) ? labResAll[labSel.chart] : null;
  labMark = null;
  labBare = false;
  const r = labRes;
  return `<div class="panel"><span class="eyebrow">Now · weekly · all history</span>
    <div class="tbl"><table><thead><tr><th style="text-align:left">Pair</th><th style="text-align:left">Phase</th><th style="text-align:left">Structure</th><th style="text-align:left">Trend</th><th class="r">61.8</th><th class="r">100</th><th class="r">BOC</th><th class="r">${labFcName(I.fcA)} / ${labFcName(I.fcB)}</th><th style="text-align:left">Week of</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">The engine runs on each pair's full history, from its first weekly candle. An open week: phase 4 only counts at the weekly close. Engine rules ${esc(PhaseEngine.RULES)}.</p></div>
  ${r ? labChartPanel(r, `Weekly chart · ${esc(r.pair)}`, `<button type="button" class="btn small ghost" data-labchart="${esc(r.pair)}" title="Close the chart">✕</button>`) : ""}
  <div class="panel"><span class="eyebrow">Phase changes · ${sel.length} pair${sel.length > 1 ? "s" : ""} · ${closedN} closed weeks</span>
    <div class="tbl"><table><thead><tr><th style="text-align:left">From \\ to</th><th class="r">1</th><th class="r">2</th><th class="r">3</th><th class="r">4</th><th class="r">Total</th></tr></thead><tbody>${[1, 2, 3, 4].map(row).join("")}</tbody></table></div>
    <p class="hint">Every change counts, also several inside one week (2 → 3 → 4). Percentages are of all changes out of that phase. A new swing that restarts phase 1 while already in phase 1 is not a change.</p></div>`;
}

/* ---------- Journal check: Blueprint against the phase and weekly MS logged on the user's own trades ---------- */
let labChk = null; // { rows: [{ t (trade), c (PhaseEngine.check or null) }] } after a run
const labChkTrades = () => trades().filter(t => /^[A-Z]{6}$/.test((t.pair || "").toUpperCase()) && t.date && (t.fase || (t.weekly && t.weekly.ms)));
// weekly candles of every traded pair (a pair already loaded on the Blueprint page is reused; else the cached candles, topped up), then the check
async function labChkRun() {
  if (labBusy) return;
  labErr = "";
  const ts = labChkTrades(),
    pairs = [...new Set(ts.map(t => t.pair.toUpperCase()))].sort(),
    W = {},
    errs = [];
  for (const [k, p] of pairs.entries()) {
    labBusy = `Loading ${k + 1}/${pairs.length} ${p}…`;
    const el = $("#labBusy");
    if (el) el.textContent = labBusy;
    try {
      const T = labResAll[p] && labResAll[p].test;
      if (T) W[p] = { bars: T.bars, out: T.out };
      else {
        const bars = (await labBars(p, "W1")).map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
        W[p] = { bars, out: PhaseEngine.run(bars, labEngOpts()) };
      }
    } catch (e) {
      errs.push(p + ": " + ((e && e.message) || e));
    }
  }
  labChk = {
    rows: ts.map(t => {
      const w = W[t.pair.toUpperCase()];
      return { t, c: w ? PhaseEngine.check(w.bars, w.out, t.date, { fase: t.fase, ms: t.weekly && t.weekly.ms, dir: t.dir === "long" ? 1 : t.dir === "short" ? -1 : 0 }) : null };
    }),
  };
  labBusy = "";
  labErr = errs.join(" · ");
  if (tab === "lab") labRender();
}
function labChkView(signed) {
  const n = labChkTrades().length;
  const head = `<div class="panel"><span class="eyebrow">Lab</span><h2>Journal check</h2>
    <p class="hint">Runs Blueprint on the weekly candles of every pair you traded and compares it with the phase and weekly MS you logged on each trade. A tag agrees when it matches the engine at the close of the week before the trade, or at any moment in the trade's own week.</p>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
      <button type="button" class="btn" id="labChkGo" ${labBusy || !signed || !n ? "disabled" : ""}>${labChk ? "Run again" : "Run check"}</button>
      <span class="hint" id="labBusy" style="margin:0">${esc(labBusy)}</span>
      <span class="hint" style="margin:0">${n} forex trade${n === 1 ? "" : "s"} with a logged phase or weekly MS</span>
    </div>
    ${labErr ? `<p class="hint" style="color:#e5484d">${esc(labErr)}</p>` : ""}
    ${!signed ? `<p class="hint">Sign in to load candles.</p>` : ""}</div>`;
  if (!labChk) return head;
  const seen = labChk.rows.filter(r => r.c),
    cell = (a, k) => {
      const j = a.filter(r => r.c[k] != null),
        ok = j.filter(r => r.c[k]).length;
      return `<td class="r num">${j.length ? `${ok} / ${j.length} <small class="hint">${fmtP(ok / j.length)}</small>` : "—"}</td>`;
    },
    line = (l, a) => `<tr><th style="text-align:left">${l}</th><td class="r num">${a.length}</td>${cell(a, "phaseOk")}${cell(a, "msOk")}</tr>`;
  const groups = [
    ["All trades", seen],
    ["Live", seen.filter(r => r.t.mode === "live")],
    ["Backtest", seen.filter(r => r.t.mode === "backtest")],
    ...[1, 2, 3, 4].map(f => [`<span style="color:${LAB_PH[f]}">●</span> Logged phase ${f}`, seen.filter(r => Number(r.t.fase) === f)]),
  ].filter(g => g[1].length);
  const bad = seen.filter(r => r.c.phaseOk === false || r.c.msOk === false).sort((a, b) => (a.t.date < b.t.date ? 1 : -1)),
    red = (no, x) => (no ? `<b style="color:#e5484d">${x}</b>` : x),
    ph = c => [...(c.prev ? [c.prev.phase] : []), ...(c.cur ? c.cur.changes : [])].map(p => p || "unclear").join(" → ") || "—",
    msN = { for: "With", against: "Against" };
  const rows = bad
    .map(
      ({ t, c }) => `<tr class="clickrow" data-edit="${esc(t.id)}" tabindex="0" title="Open trade"><td class="num">${esc(t.date)}</td>
        <td><b>${esc(t.pair)}</b> ${esc(t.dir || "")}${t.mode === "backtest" ? ` <span class="hint" style="margin:0">backtest</span>` : ""}</td>
        <td class="num">${t.fase || "—"}</td><td class="num">${red(c.phaseOk === false, ph(c))}</td>
        <td>${msN[t.weekly && t.weekly.ms] || "—"}</td><td>${red(c.msOk === false, c.ms.map(m => msN[m]).join(" / ") || "—")}</td>
        <td class="r"><button type="button" class="btn small ghost" data-labchk="${esc(t.pair.toUpperCase())}|${esc(t.date)}">Chart</button></td></tr>`
    )
    .join("");
  const miss = labChk.rows.length - seen.length;
  return `${head}<div class="panel"><span class="eyebrow">Agreement · ${seen.length} trades</span>
    <div class="tbl"><table><thead><tr><th style="text-align:left"></th><th class="r">Trades</th><th class="r">Phase agrees</th><th class="r">Weekly MS agrees</th></tr></thead><tbody>${groups.map(g => line(g[0], g[1])).join("")}</tbody></table></div>
    <p class="hint">${miss ? `${miss} trade${miss === 1 ? "" : "s"} left out: no weekly candles around the trade date. ` : ""}Engine rules ${esc(PhaseEngine.RULES)}, on each pair's full history.</p></div>
  <div class="panel"><span class="eyebrow">Disagreements · ${bad.length}</span>
    ${bad.length ? `<div class="tbl"><table><thead><tr><th style="text-align:left">Date</th><th style="text-align:left">Trade</th><th style="text-align:left">Your phase</th><th style="text-align:left">Engine phase</th><th style="text-align:left">Your weekly MS</th><th style="text-align:left">Engine</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">Engine phase: the phase at the close of the week before the trade, then every phase entered in the trade's week. Red is where the engine never matched your tag. Click a row to open the trade; Chart opens the pair on the Blueprint page at that date.</p>` : `<p class="hint">None: the engine matched every logged tag.</p>`}</div>`;
}
function labChkBind() {
  const go = $("#labChkGo");
  if (go) go.onclick = () => labChkRun();
  $("#view-lab")
    .querySelectorAll("[data-labchk]")
    .forEach(
      b =>
        (b.onclick = async e => {
          e.stopPropagation(); // not the row's "open trade"
          const [p, date] = b.dataset.labchk.split("|");
          if (!labSel.pairs.includes(p)) labSel.pairs.push(p);
          labSel.view = "phases";
          labSel.chart = p;
          labSave();
          if (!labResAll[p]) await labLoad([p]);
          const R = labResAll[p];
          if (R && R.test) {
            const i = R.test.bars.findIndex(x => x.t + 7 * 864e5 > Date.parse(date + "T12:00:00Z"));
            labWin = { i0: Math.max(0, (i < 0 ? R.test.bars.length : i) - 45), n: 60 };
          }
          labRender();
        })
    );
}

/* ---------- the Lab's data account: one cTrader login, linked by an admin, fetches the candles for everyone ---------- */
let labData = null, // { linked, label, broker, is_live, today, cap, admin } from the ctrader function
  labDataP = null;
async function labDataLoad() {
  try {
    const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "data_status" } });
    if (!error && data && !data.error) labData = data;
  } catch {}
  labDataShow();
}
function labDataShow() {
  const el = $("#labData"),
    d = labData;
  if (!el || !d) return;
  el.innerHTML =
    (d.linked ? `Candles: ${esc(d.label)}${d.is_live ? "" : " demo"} · ${d.today}${d.cap ? ` of ${d.cap}` : ""} requests today` : "No data account linked yet") +
    (d.admin ? ` <button type="button" class="linkbtn" data-lcdata>${d.linked ? "Link another" : "Link data account"}</button>` : "");
}
async function labDataLink() {
  if (!confirm("Sign in at cTrader with the separate cTrader ID that only has the demo account. If cTrader signs you in with your own cTrader ID, sign out there first: an ID with prop-firm accounts is refused.")) return;
  try {
    const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "data_start", redirect_uri: acCtBack() } });
    if (error || (data && data.error)) throw new Error((data && data.error) || error.message);
    sessionStorage.setItem("tj-ctlink", "data");
    location.href = data.url;
  } catch (e) {
    toast("Could not start cTrader sign-in: " + e.message);
  }
}
document.addEventListener("click", e => e.target.closest && e.target.closest("[data-lcdata]") && labDataLink());
// back from cTrader with ?code= after "Link data account"
(async () => {
  const code = new URLSearchParams(location.search).get("code");
  let mine = false;
  try {
    mine = sessionStorage.getItem("tj-ctlink") === "data";
    if (mine) sessionStorage.removeItem("tj-ctlink");
  } catch {}
  if (!code || !mine || typeof SB === "undefined" || !SB) return;
  history.replaceState(null, "", acCtBack()); // the code works once; keep it out of the address bar
  try {
    let m;
    const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "data_exchange", code, redirect_uri: acCtBack() } });
    if (error) {
      m = error.message;
      try {
        m = (await error.context.json()).error || m;
      } catch {}
    }
    if (m || (data && data.error)) throw new Error(m || data.error);
    toast(`Lab data account linked: ${data.label}`);
  } catch (e) {
    toast("Data account not linked: " + e.message);
  }
  labData = null;
  labDataP = null;
  labSel.view = "phases";
  labSave();
  if (typeof show === "function") show("lab");
})();

// Situations: built step by step; lists the market situations a filter finds, to check on the chart (no trades).
// The weeks come from the Blueprint engine on each pair's full history, with the ⚙ settings of the Blueprint page.
function labSitView() {
  const S = (labSel.sit = { phase: [], cont: false, fibHit: [], d: { cont: false, fibHit: [], inner: false }, look: null, pairs: [...labSel.pairs], period: null, from: "2020-04-01", to: "", ...labSel.sit }),
    signed = typeof SB !== "undefined" && SB,
    _ = S.cont || (S.fibHit = S.fibHit.filter(k => !LAB_SIT_PATK.includes(k))), // the pattern's levels only with a pattern (older settings had the weekly fib's 100)
    ph = [1, 2, 3, 4].map(n => `<label class="seg"><input type="checkbox" data-lsph="${n}" ${S.phase.includes(n) ? "checked" : ""}><span>${n}</span></label>`).join(""),
    I0 = labInd(),
    sw = [["outer", "Outer"], ["inner", "Inner"]].map(([v, l]) => `<label class="seg"><input type="radio" name="lsSwing" data-lsswing="${v}" ${I0.fibSrc === v && I0.patSrc === v ? "checked" : ""}><span>${l}</span></label>`).join(""),
    seg = (A, k, l, attr) => `<label class="seg"><input type="checkbox" ${attr}="${k}" ${A.includes(k) ? "checked" : ""}><span>${l}</span></label>`,
    fh = LAB_SIT_FIB.filter(f => !LAB_SIT_PATK.includes(f[0])).map(([k, l]) => `<label class="seg"><input type="checkbox" data-lsfib="${k}" ${S.fibHit.includes(k) ? "checked" : ""}><span>${l}</span></label>`).join(""),
    pt = `<label class="seg"><input type="checkbox" id="lsCont" ${S.cont ? "checked" : ""}><span>Continuation</span></label>`;
  // wide screens: the filters in one bar, then the chart with the week list on its right, together one
  // window high under the app's header (the list scrolls); narrow: everything stacked, the chart above the list
  return `<style>
    #view-lab{--ls-top:${labHeadH() + 12}px}
    .ls-bar{display:flex;flex-wrap:wrap;gap:12px 16px;align-items:flex-end}
    .ls-bar>.f{margin:0}
    .ls-scope{display:grid;grid-template-columns:160px 1fr;column-gap:20px;margin-top:20px;padding-top:16px;border-top:1px solid var(--line)}
    .ls-rail{display:flex;flex-direction:column;gap:14px;padding-right:20px;border-right:2px solid var(--accent)}
    .ls-rail .f{margin:0}
    .ls-tf{font-family:var(--display);font-stretch:78%;font-weight:600;font-size:22px;line-height:1}
    .ls-ind{display:grid;grid-template-columns:auto 1fr;column-gap:20px;align-items:end}
    .ls-ind+.ls-ind{margin-top:12px}
    .ls-ind>h3{margin:0;font-size:14px;font-weight:600;align-self:start;padding-top:1px;min-width:76px}
    .ls-ind>div{display:flex;flex-wrap:wrap;gap:12px 20px;align-items:flex-end}
    .ls-ind .f{margin:0}
    @media (max-width:599px){
      .ls-scope,.ls-ind{grid-template-columns:1fr;row-gap:10px}
      .ls-rail{border-right:0;padding:0 0 12px;border-bottom:2px solid var(--accent)}
    }
    .ls-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px}
    .ls-head b{font-family:var(--display);font-stretch:78%;font-weight:600;font-size:22px;color:var(--ink)}
    .ls-head>span{color:var(--muted);font-weight:500}
    .ls-split{display:grid;gap:16px;margin-top:16px}
    .ls-list{display:flex;flex-direction:column}
    .ls-scroll{overflow:auto;min-height:0;flex:1}
    .ls-list table{width:100%}
    .ls-list th,.ls-list td{padding-left:6px;padding-right:6px;white-space:nowrap}
    .ls-list thead th{position:sticky;top:0;z-index:1;background:var(--surface)}
    .ls-list tbody tr{cursor:pointer}
    .ls-list tbody tr:hover{background:rgba(127,127,127,.06)}
    .ls-list tbody tr[aria-selected="true"]{background:rgba(127,127,127,.16);box-shadow:inset 3px 0 0 var(--accent)}
    .ls-ph{display:inline-flex;align-items:center;gap:6px}
    .ls-list td.ls-phc{white-space:normal;min-width:84px}
    .ls-phc .ls-ph{gap:3px;margin-right:8px}
    .ls-ph i{width:9px;height:9px;border-radius:50%;display:inline-block}
    .ls-legend{position:absolute;top:26px;left:8px;z-index:2;display:flex;flex-direction:column;gap:1px;font-size:13px;color:#131722}
    .ls-leg{display:flex;align-items:center;gap:2px;padding:1px 4px;border-radius:4px;width:max-content}
    .ls-leg>span{margin-right:4px}
    .ls-leg.off>span{color:rgba(19,23,34,.45)}
    .ls-leg button{all:unset;cursor:pointer;display:inline-flex;padding:2px;border-radius:3px;color:#131722;opacity:0}
    .ls-leg:hover,.ls-leg:focus-within{background:rgba(255,255,255,.35)}
    .ls-leg:hover button,.ls-leg:focus-within button,.ls-leg.off button[data-lsshow],.ls-leg button[aria-expanded="true"]{opacity:1}
    .ls-leg button:hover{background:rgba(0,0,0,.1)}
    .ls-leg button:focus-visible{outline:2px solid #2962ff;opacity:1}
    .ls-scroll{max-height:60vh}
    @media (min-width:1000px){
      .ls-split{grid-template-columns:1fr minmax(300px,400px);align-items:start}
      .ls-list{max-height:calc(100vh - var(--ls-top,16px) - 16px)}
      .ls-scroll{max-height:none}
    }
    .ls-chart>.panel,.ls-list.panel{margin:0}
  </style>
  <div class="panel"><h2 style="margin:0 0 12px">Situations</h2>
    <div class="ls-bar">
      <div class="f" style="flex:1 1 260px;max-width:420px"><span>Pairs</span>${labPairsPick(S.pairs)}</div>
      <div class="f"><span>Period</span>${labPeriodPick(S)}</div>
      <div class="row" style="gap:8px;align-items:center">
        <button type="button" class="btn" id="lsGo" ${labBusy || !signed || !S.pairs.length ? "disabled" : ""}>${S.pairs.every(p => labResAll[p]) ? "Refresh" : "Load"}</button>
        <span class="hint" id="labBusy" style="margin:0">${esc(labBusy)}</span>
      </div>
    </div>
    <div class="ls-scope" role="group" aria-labelledby="lsTfW">
      <div class="ls-rail"><div class="ls-tf" id="lsTfW">Weekly</div>
        <div class="f"><span>Lookback (candles)</span><input type="number" min="5" step="1" id="lsLook" value="${S.look ?? ""}" placeholder="All history" style="width:136px" title="For every weekly indicator: each week is read as the indicators show it with Start N candles back set to this, on a chart at that week. Empty: all history."></div>
        <div class="f"><span>Swings</span><div class="segs" role="radiogroup" aria-label="Weekly swings" title="For every weekly indicator that reads swings (Fib, Patterns): outer = the market structure, inner = the line chart (closes only)">${sw}</div></div></div>
      <div>
        <div class="ls-ind" role="group" aria-label="Blueprint"><h3>Blueprint</h3><div>
          <div class="f"><span>Phase</span><div class="segs">${ph}</div></div>
        </div></div>
        <div class="ls-ind" role="group" aria-label="Fib"><h3>Fib</h3><div>
          <div class="f"><span>Hit</span><div class="segs" title="Levels the current weekly fib has hit by the weekly close, since it was set (a new fib starts over); with Continuation, the fib of the pattern's leg 3. An FC is the previous fib's: once hit, it stays hit through the fib that follows. Ticked: all of them. None: any week.">${fh}</div></div>
        </div></div>
        <div class="ls-ind" role="group" aria-label="Patterns"><h3>Patterns</h3><div>
          <div class="f"><span>Pattern</span><div class="segs" title="A weekly continuation live at the weekly close on the side the phase looks for (a BM for longs, a BW for shorts); each situation is one whole pattern (smaller ones inside it don't count). Not ticked: any week.">${pt}</div></div>
          <div class="f"><span>Hit</span><div class="segs" title="The pattern's own levels leg 4 has come back to by the weekly close (wicks): its FS and its 100 (L1's body). Ticking one turns Continuation on.">${LAB_SIT_FIB.filter(f => LAB_SIT_PATK.includes(f[0])).map(([k, l]) => seg(S.fibHit, k, l, "data-lsfib")).join("")}</div></div>
        </div></div>
      </div>
    </div>
    <div class="ls-scope" role="group" aria-labelledby="lsTfD">
      <div class="ls-rail"><div class="ls-tf" id="lsTfD">Daily</div>
        <div class="f"><span>Swings</span><div class="segs" role="radiogroup" aria-label="Daily swings" title="For the daily Patterns: outer = the market structure, inner = the line chart (closes only)">${[[false, "Outer"], [true, "Inner"]].map(([v, l]) => `<label class="seg"><input type="radio" name="lsDSwing" data-lsdswing="${v ? 1 : 0}" ${!!S.d.inner === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div></div>
      <div>
        <div class="ls-ind" role="group" aria-label="Daily Fib"><h3>Fib</h3><div>
          <div class="f"><span>Hit</span><div class="segs" title="Levels of the daily BM / BW's leg 3 (L1 to H2) hit on a day of the week: the 61.8 by leg 4, an FC by leg 5. Ticked: all of them, on the same day's pattern.">${LAB_SIT_FIB.filter(f => !LAB_SIT_PATK.includes(f[0])).map(([k, l]) => `<label class="seg"><input type="checkbox" data-lsdfib="${k}" ${S.d.fibHit.includes(k) ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>
        </div></div>
        <div class="ls-ind" role="group" aria-label="Daily Patterns"><h3>Patterns</h3><div>
          <div class="f"><span>Pattern</span><div class="segs" title="A daily BM or BW live at a daily close on any day of the week. Not ticked (and no daily Fib): any week."><label class="seg"><input type="checkbox" id="lsDCont" ${S.d.cont ? "checked" : ""}><span>Continuation</span></label></div></div>
          <div class="f"><span>Hit</span><div class="segs" title="The daily pattern's own levels leg 4 has come back to on a day of the week (wicks): its FS and its 100 (L1's body).">${LAB_SIT_FIB.filter(f => LAB_SIT_PATK.includes(f[0])).map(([k, l]) => `<label class="seg"><input type="checkbox" data-lsdfib="${k}" ${S.d.fibHit.includes(k) ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>
        </div></div>
      </div>
    </div>
    ${labSitDailyOn(S) && S.pairs.some(p => labResAll[p] && labResAll[p].test && !labResAll[p].dR) ? `<p class="hint" style="margin:8px 0 0">Refresh to load the daily candles (built from the 1H candles).</p>` : ""}
    ${labErr ? `<p class="hint" style="color:#e5484d;margin:8px 0 0">${esc(labErr)}</p>` : ""}
    ${!signed ? `<p class="hint" style="margin:8px 0 0">Sign in to load candles.</p>` : ""}</div>
  ${labSitBody(S)}`;
}
// the weeks of the ticked pairs whose phase at the weekly close is a ticked phase (none ticked: every week), inside the period
function labSitWeeks(S) {
  const from = Date.parse(S.from || "2020-04-01"),
    to = S.to ? Date.parse(S.to) + 864e5 : Infinity,
    P = S.period && S.period.years.length ? S.period : null,
    [mA, mB] = P ? Backtest.subMonths(P.sub) : [0, 12],

    fibs = S.fibHit.length && !S.cont ? labSitFib : () => null, // with Continuation the Fib levels are the pattern's (labSitLegHits)
    inPeriod = t => {
      const d = new Date(t + 864e5); // the week's Monday (bars start Sunday evening UTC)
      if (d < from || d >= to) return false;
      return !P || (P.years.includes(d.getUTCFullYear()) && d.getUTCMonth() >= mA && d.getUTCMonth() < mB);
    };
  return S.pairs.flatMap(pair => {
    const R = labResAll[pair];
    if (!R || !R.test) return [];
    const d = digitsOf(R.test.bars),
      O = labSitOut(R, S.look),
      // the phase it matches: the phase at the close, else one the candle passed through (a phase 2 that reaches the BOC
      // is phase 3 there, even when it closes as phase 4); and the side that phase looks for (labSitSide)
      PH = O.map((o, i) => (!S.phase.length || S.phase.includes(o.phase) ? o.phase : labSitPath(O, R.bars, i).find(c => S.phase.includes(c)))),
      SD = O.map((o, i) => labSitSide({ ph: PH[i], a: o })),
      // with Continuation: the weekly pattern on that side (a BM for longs, a BW for shorts, user 2026-12-05)
      PU = S.cont && labSitPats(R, S.look, undefined, 1),
      PD = S.cont && labSitPats(R, S.look, undefined, -1),
      P = S.cont ? O.map((o, i) => (SD[i] > 0 ? PU[i] : SD[i] < 0 ? PD[i] : null)) : null,
      F = fibs(R, S.look),
      // with Continuation: the Fib levels of the pattern's leg 3 (its fib starts at L1 or later), so a 61.8 hit is leg 4's
      // an FC is the previous leg's: leg 5 runs past H2 and the next pattern takes over, so the FCs of the pattern it
      // replaced carry into it
      prevOf = [],
      fhOf = i => {
        if (F) return F[i];
        if (!P || !P[i] || !S.fibHit.length) return null;
        const h = labSitLegHits(R.bars, P[i], i),
          q = prevOf[i] && labSitLegHits(R.bars, prevOf[i], i);
        return q ? { ...h, fc1: h.fc1 || q.fc1, fc2: h.fc2 || q.fc2 } : h;
      };
    // a replaced pattern's FCs carry only into the next one of the same direction
    if (P) for (let i = 1, prev = null; i < P.length; i++) prevOf[i] = prev = P[i] && P[i - 1] && P[i].dir === P[i - 1].dir ? (P[i].key !== P[i - 1].key ? P[i - 1] : prev) : null;
    return O.flatMap((o, i) => {
      const ph = PH[i];
      if (!o.phase || !ph || (P && !P[i]) || !inPeriod(o.t)) return [];
      const fh = fhOf(i);
      return !S.fibHit.length || (fh && S.fibHit.every(k => fh[k])) ? [{ pair, o, i, ph, side: SD[i], d, p: P && P[i], O, fh, inPeriod }] : [];
    });
  });
}
// situations: moments, not spans (user, 2026-12-05): the week where everything first holds, after a week where it didn't
// or when a new weekly pattern takes over { pair, d, a = z (that week's Blueprint), n: 1, phases, p (the weekly pattern
// with Continuation), fh, unit }. With the Daily section on: labSitDays.
// the phases a week entered, in order (the engine's changes). One candle can pass several: a phase 2 that reaches the BOC
// is phase 3 there and can close as phase 4, and a phase 2 that touches the BOC and comes back to the 61.8 in the same
// candle was phase 3 there too: the engine keeps it phase 2 without logging it, so it is added here as 3 then 2 (user,
// 2026-12-05)
function labSitPath(O, B, i) {
  const o = O[i],
    p = O[i - 1];
  if (o.changes && o.changes.length) return o.changes;
  if (p && p.phase === 2 && o.phase === 2 && p.dir && p.boc === o.boc && !Number.isNaN(p.boc) && B[i] && (p.dir > 0 ? B[i].h >= p.boc : B[i].l <= p.boc)) return [3, 2];
  return [];
}
// a week where the phase moved on: it closed in another phase or entered one
const labSitMoved = (O, B, k, ph) => O[k].phase !== ph || labSitPath(O, B, k).length > 0;
// what a phase did next: the first later week where it moved on { path: the phases entered that week, in order, ph: the
// last, n: weeks later } (none yet: null). ph: the situation's phase; one the candle only passed through moves on in that
// same week (n: 0)
function labSitNext(O, B, i, ph = O[i].phase) {
  if (ph !== O[i].phase) {
    const P = labSitPath(O, B, i),
      path = P.slice(P.lastIndexOf(ph) + 1);
    return { path, ph: path.at(-1), n: 0 };
  }
  for (let k = i + 1; k < O.length; k++)
    if (labSitMoved(O, B, k, O[i].phase)) {
      const P = labSitPath(O, B, k),
        path = P.length ? P : [O[k].phase];
      return { path, ph: path.at(-1), n: k - i };
    }
  return null;
}
// the side a situation looks for (user, 2026-12-05): phases 2 and 4 with the weekly cycle, 1 and 3 against it (a bullish
// cycle: 1 shorts, 2 longs, 3 shorts, 4 longs). 1 long, -1 short, 0 none
const labSitSide = r => {
  const ph = r.ph || r.a.phase,
    d = r.a.dir || 0;
  return !ph || !d ? 0 : ph === 2 || ph === 4 ? d : -d;
};
function labSitRuns(S) {
  const pi = Object.fromEntries(S.pairs.map((p, k) => [p, k]));
  if (labSitDailyOn(S)) return labSitDays(S).sort((x, y) => pi[x.pair] - pi[y.pair] || x.a.t - y.a.t);
  const runs = [];
  let last = null; // the week before: a situation is the first week of a run (same pattern) that matches
  for (const w of labSitWeeks(S)) {
    const cont = last && last.pair === w.pair && last.i === w.i - 1 && (last.p && last.p.key) === (w.p && w.p.key);
    last = w;
    if (!cont) runs.push({ pair: w.pair, d: w.d, a: w.o, z: w.o, zi: w.i, n: 1, ph: w.ph, phases: [w.ph], p: w.p, fh: w.fh, unit: "week", next: labSitNext(w.O, labResAll[w.pair].bars, w.i, w.ph) });
  }
  return runs.sort((x, y) => pi[x.pair] - pi[y.pair] || x.a.t - y.a.t);
}
// the Blueprint per week with a lookback: at every week the engine starts `look` weeks back (the Blueprint's Start N
// weeks back on a chart at that week, like the strategy runner's lookback). Empty: all history (the Blueprint page's run).
function labSitOut(R, look) {
  if (!(look > 0)) return R.test.out;
  const key = look + "|" + JSON.stringify(labEngOpts());
  if (R.sitRoll && R.sitRoll.key === key && R.sitRoll.test === R.test) return R.sitRoll.out;
  const B = R.bars,
    W = 7 * 864e5,
    last = B.length - 1,
    pad = (labEngOpts().avgLen || 10) + 5; // weeks before the start: the average body
  const out = B.map((b, i) => {
    const e = PhaseEngine.create({ ...labEngOpts(), start: b.t + W - look * W });
    let o = null;
    for (let k = Math.max(0, i - look - pad); k <= i; k++) o = e.step(B[k], !(R.open && k === last));
    return o;
  });
  R.sitRoll = { key, test: R.test, out };
  return out;
}
// the weekly Patterns per week: { pat: "BM" / "BW", key } for the outermost continuation live at that week's close (a situation is a whole
// pattern: smaller ones inside it don't split it) (null: none), as the
// chart's Patterns shows it on a chart at that week. Empty lookback: one run over all history (every pattern's
// at..end); a lookback: a run per week from that many candles back (like the chart's Start N back).
// dir: only BMs (1) or BWs (-1); 0: either
function labSitPats(R, look, inner = labInd().patSrc === "inner", dir = 0) {
  const I = labInd(),
    o = { inner, pcColor: I.patPc },
    key = [look, o.inner, o.pcColor].join("|"),
    C = (R.sitPats = R.sitPats && R.sitPats.key === key && R.sitPats.bars === R.bars ? R.sitPats : { key, bars: R.bars });
  if (C[dir]) return C[dir];
  const ok = p => !dir || p.dir === dir;
  const B = R.bars,
    // key: the pattern (its direction and H1); st: leg 1's first bar; dir, l1 (L1's bar), p100, top / topT (leg 3's extreme: H2)
    tag = p => (p ? { pat: p.dir > 0 ? "BM" : "BW", key: p.dir + "|" + p.h1, st: p.st, sw: p.sw, h1: p.h1, h1w: p.h1w, fs: p.fs, dir: p.dir, l1: p.l1, brk: p.brk, p100: p.p100, top: p.top, topT: p.topT } : null);
  let out;
  if (look > 0) out = B.map((b, i) => tag(PatternsEngine.run(B.slice(0, i + 1), { ...o, from: Math.max(0, i - look + 2) }).live.find(ok)));
  else {
    const { live, ended } = PatternsEngine.run(B, o),
      all = [...ended, ...live].filter(ok);
    out = B.map((b, i) => tag(all.filter(p => p.at <= i && (p.end == null || p.end > i)).reduce((a, p) => (!a || p.at < a.at ? p : a), null)));
  }
  return (C[dir] = out);
}
// Situations' Daily section: on when Continuation or a Fib level is ticked there
const labSitDailyOn = S => !!(S.d && (S.d.cont || S.d.fibHit.length));
// with the Daily section on, a situation is one daily continuation: a daily BM / BW (the Daily swings) inside a weekly
// situation (its week matches the Weekly filters at the weekly close), going its way (the weekly pattern's direction, else
// the weekly fib's), its leg 1 in or after the first week of that weekly situation, and with Daily Fib levels ticked, all
// of them hit on its leg 3 (an FC: also the pattern it replaced). The situation is the daily close where that first
// holds (again after a day it didn't, or for a new daily or weekly pattern). It carries what the weekly ones do (a = z:
// the weekly Blueprint of the day's week, at the day's time) plus the daily pattern (dm: { j, p, fh }), unit "day", and
// wa = wz: the day's weekly bar.
function labSitDays(S) {
  const M = {};
  for (const w of labSitWeeks(S)) (M[w.pair] = M[w.pair] || new Map()).set(w.i, w);
  const runs = [],
    wk = Backtest.KEY.W1;
  for (const pair of S.pairs) {
    const R = labResAll[pair],
      W = M[pair];
    if (!R || !R.dR || !W) continue;
    const B = R.dR.bars,
      PS = { 1: labSitPats(R.dR, null, !!S.d.inner, 1), "-1": labSitPats(R.dR, null, !!S.d.inner, -1), 0: labSitPats(R.dR, null, !!S.d.inner) }, // per direction
      at = new Map(R.bars.map((b, i) => [wk(b.t), i])),
      start = new Map(); // a matching week -> the time its weekly situation started
    for (let i = 0, st = null; i < R.bars.length; i++) {
      const w = W.get(i),
        pw = W.get(i - 1);
      if (!w) st = null;
      else start.set(i, (st = st == null || (w.p && pw && w.p.key !== pw.p.key) ? R.bars[i].t : st));
    }
    let r = null;
    const prevs = { 1: null, "-1": null, 0: null }; // per direction: the pattern the live one replaced
    for (let j = 1; j < B.length; j++) {
      for (const k of [1, -1, 0]) {
        const P = PS[k];
        prevs[k] = P[j] && P[j - 1] && P[j].key !== P[j - 1].key ? P[j - 1] : P[j] && P[j - 1] ? prevs[k] : null;
      }
      const i = at.get(wk(B[j].t)),
        w = i == null ? null : W.get(i),
        dir = w ? w.side || (w.p && w.p.dir) || w.o.dir || 0 : 0, // the side the weekly phase looks for
        p = PS[dir][j],
        prev = prevs[dir];
      let ok = !!(w && p && B[p.st] && B[p.st].t >= start.get(i)),
        fh = null;
      if (ok && S.d.fibHit.length) {
        const h = labSitLegHits(B, p, j),
          q = prev && labSitLegHits(B, prev, j);
        fh = q ? { ...h, fc1: h.fc1 || q.fc1, fc2: h.fc2 || q.fc2 } : h;
        ok = S.d.fibHit.every(k => fh[k]);
      }
      if (!ok) {
        r = null;
        continue;
      }
      const cont = r && r.zj === j - 1 && r.dm.p.key === p.key && (r.p && r.p.key) === (w.p && w.p.key);
      if (cont) {
        r.zj = j; // still holding: the same situation
        continue;
      }
      const o = { ...w.o, t: B[j].t };
      r = { pair, d: w.d, a: o, z: o, zj: j, wa: i, wz: i, n: 1, ph: w.ph, phases: [w.ph], p: w.p, fh: w.fh, dm: { j, p, fh }, unit: "day", next: labSitNext(w.O, R.bars, i, w.ph) };
      runs.push(r);
    }
  }
  return runs;
}
// Continuation's Fib: the pattern's leg 3, from its 100 (L1's body) to H2 (leg 3's extreme), as of week i. After H2, leg 4
// hits the 61.8 / 100 (against the leg) and, once the 61.8 was touched, leg 5 the −27 / −68 FC (with it). Always by the
// wicks: with inner swings the 100 is L1's close and a close there breaks the pattern, so closes could never hit it while
// the pattern lives (inner only decides how the pattern is found). { k: { a: L1, i: the hit's bar, v: the level, fib } }.
function labSitLegHits(B, p, i) {
  const d = p.dir,
    base = p.p100,
    ext = p.top,
    z = p.topT;
  if (!d || !(i > z) || Number.isNaN(base) || Number.isNaN(ext)) return {};
  const rng = Math.abs(ext - base),
    lvl = ext - d * 0.618 * rng,
    fc = r => ext + (d * r) / 100 * rng,
    fib = { dir: d, base, ext, baseT: B[p.l1].t, extT: B[z].t },
    h = {},
    hit = (k, j, v) => h[k] || (h[k] = { a: p.l1, i: j, v, fib });
  for (let j = z + 1; j <= i; j++) {
    const b = B[j],
      back = d > 0 ? b.l : b.h, // against the leg
      fwd = d > 0 ? b.h : b.l; // with the leg
    if (h["61.8"] && d * (fwd - fc(27)) >= 0) hit("fc1", j, fc(27));
    if (h["61.8"] && d * (fwd - fc(68)) >= 0) hit("fc2", j, fc(68));
    if (d * (back - lvl) <= 0) hit("61.8", j, lvl);
    if (d * (back - base) <= 0) hit("100", j, base);
    if (!Number.isNaN(p.fs) && d * (back - p.fs) <= 0) hit("fs", j, p.fs); // the FS: leg 4 back to it
  }
  return h;
}
// the weekly Fib per week: which of its levels the current fib has hit by that week's close, since it was set (a new fib
// starts over): { "61.8", "100", fc1, fc2 } each the hit (see hits) or none. An FC is the previous fib's: hit once that
// fib's 61.8 was touched, and it stays hit through the next fib. Every touch is by the wicks (a wick is a touch, also with inner swings, user 2026-12-05). As the chart's Fib shows it on a chart
// at that week (lookback: a run per week).
const LAB_SIT_FIB = [["61.8", "61.8"], ["fs", "FS"], ["100", "100"], ["fc1", "−27 FC"], ["fc2", "−68 FC"]];
// of those, the pattern's own levels (in its Patterns row, they need a pattern): the rest are its Fib's
const LAB_SIT_PATK = ["fs", "100"];
function labSitFib(R, look) {
  const I = labInd(),
    o = { pcColor: I.fibPc, inner: I.fibSrc === "inner" },
    key = [look, o.inner, o.pcColor].join("|");
  if (R.sitFib && R.sitFib.key === key && R.sitFib.bars === R.bars) return R.sitFib.out;
  const B = R.bars,
    W = 7 * 864e5,
    hits = F => {
      // a hit: { a: the bar its fib was set, i: the bar that hit it, v: the level } (the first hit of that fib)
      let id = null,
        a0 = 0,
        h = {},
        prev = {}; // the FCs the previous fib reached: they carry into this one
      const hit = (into, k, i, v, f) => into[k] || (into[k] = { a: a0, i, v, fib: { dir: f.dir, base: f.base, baseT: f.baseT, ext: f.ext } });
      const fcs = (f, b, i, into) => {
        // an FC belongs to the fib it extends: hit once that fib's 61.8 was touched
        if (!f || !f.dir || !into["61.8"]) return;
        const x = f.dir > 0 ? b.h : b.l,
          beyond = v => !Number.isNaN(v) && f.dir * (x - v) >= 0;
        if (beyond(labFc(f, 27))) hit(into, "fc1", i, labFc(f, 27), f);
        if (beyond(labFc(f, 68))) hit(into, "fc2", i, labFc(f, 68), f);
      };
      return F.map((f, i) => {
        const k = [f.dir, f.ext, f.base].join("|"),
          b = B[i];
        if (k !== id) {
          if (id !== null) fcs(F[i - 1], b, i, h); // the candle that moved the fib still counts for the old one
          prev = { fc1: h.fc1, fc2: h.fc2 };
          id = k;
          a0 = i;
          h = {};
        }
        if (f.dir) {
          const lo = b.l,
            hi = b.h,
            back = f.dir > 0 ? lo : hi; // against the leg
          if (f.touched) hit(h, "61.8", i, f.lvl, f); // the indicator's own touch (a wick)
          if (!Number.isNaN(f.base) && f.dir * (back - f.base) <= 0) hit(h, "100", i, f.base, f);
          fcs(f, b, i, h);
        }
        return { ...h, fc1: h.fc1 || prev.fc1, fc2: h.fc2 || prev.fc2 };
      });
    };
  const out = look > 0 ? B.map((b, i) => hits(FibEngine.run(B.slice(0, i + 1), { ...o, start: b.t - look * W }))[i]) : hits(FibEngine.run(B, o));
  R.sitFib = { key, bars: R.bars, out };
  return out;
}
// the list of situations and the chart of the picked one (S.chart = { pair, t: its first week }; not in the list: the first)
function labSitBody(S) {
  const loaded = S.pairs.filter(p => labResAll[p] && labResAll[p].test);
  if (!loaded.length) return S.pairs.length ? `<div class="panel"><p class="hint" style="margin:0">Load the pairs to list their situations.</p></div>` : "";
  const W = labSitRuns(S),
    MAX = 500,
    missing = S.pairs.length - loaded.length,
    many = loaded.length > 1, // one pair: no Pair column (the chart says which)
    on = r => S.chart && S.chart.pair === r.pair && S.chart.t === r.a.t,
    dot = p => `<i style="background:${LAB_PH[p]}"></i>`,
    or = a => (a.length > 1 ? `${a.slice(0, -1).join(", ")} or ${a.at(-1)}` : a[0]),
    lvs = a => a.map(k => LAB_SIT_FIB.find(f => f[0] === k)[1]).join(" and "),
    fibK = a => a.filter(k => !LAB_SIT_PATK.includes(k)),
    patK = a => a.filter(k => LAB_SIT_PATK.includes(k)),
    rule = [S.phase.length ? `the Blueprint is in phase ${or(S.phase)} (or passed through it in that candle)` : "the Blueprint has a phase", S.cont ? "a weekly continuation on the side the phase looks for is live (a BM for longs, a BW for shorts)" : "", fibK(S.fibHit).length ? `${S.cont ? "the fib of its leg 3 (L1 to H2)" : "the weekly fib"} has hit ${lvs(fibK(S.fibHit))}` : "", patK(S.fibHit).length ? `its leg 4 has come back to its ${lvs(patK(S.fibHit))}` : ""].filter(Boolean).join(" and "),
    daily = labSitDailyOn(S),
    how = daily
      ? `Each is the daily close where a daily BM or BW (${S.d.inner ? "inner" : "outer"} swings) first lines up inside a weekly situation: a week where, at the weekly close, ${rule}. The daily goes the side the weekly phase looks for, its leg 1 is in or after the weekly situation's first week${fibK(S.d.fibHit).length ? `, the fib of its leg 3 has hit ${lvs(fibK(S.d.fibHit))}` : ""}${patK(S.d.fibHit).length ? `, its leg 4 has come back to its ${lvs(patK(S.d.fibHit))}` : ""}. Every daily BM or BW that lines up is listed once (again if it stops and lines up later).`
      : `Each is the weekly close where, for the first time, ${rule}: the first such week after one that didn't match${S.cont ? ", or the first one of a new BM or BW" : ""}.`;
  if (W.length && !W.some(on)) S.chart = { pair: W[0].pair, t: W[0].a.t };
  if (!W.length) S.chart = null;
  const rows = W.slice(0, MAX)
    .map(
      (r, k) => `<tr data-lsrow="${k}" aria-selected="${on(r)}"><td class="num">${labIso(r.a.t)}${r.z.closed || daily ? "" : ` <span class="hint" style="margin:0" title="The week is still open: this can change at its close">open</span>`}</td>
      ${many ? `<th style="text-align:left;font-weight:500">${esc(r.pair)}</th>` : ""}
      <td class="ls-phc" title="The phases in the order they came">${r.phases.map(p => `<span class="ls-ph">${dot(p)}${p}</span>`).join("")}</td>
      ${S.phase.length ? `<td class="ls-phc" title="The weekly phase that came next, and how many weeks later">${r.next ? `${r.next.path.map(p => `<span class="ls-ph">${dot(p)}${p}</span>`).join(`<span class="hint" style="margin:0">→</span>`)}<span class="hint num" style="margin:0">${r.next.n ? r.next.n + "w" : "same week"}</span>` : `<span class="hint" style="margin:0">—</span>`}</td>` : ""}
      <td title="${r.a.dir > 0 ? "Bullish" : r.a.dir < 0 ? "Bearish" : "No"} cycle, phase ${r.ph || r.a.phase}">${labSitSide(r) > 0 ? `<b style="color:#089981">Long</b>` : labSitSide(r) < 0 ? `<b style="color:#f23645">Short</b>` : "—"}${r.p ? ` <span class="hint" style="margin:0">${r.p.pat}</span>` : ""}</td></tr>`
    )
    .join("");
  const list = `<div class="panel ls-list" id="lsList"><p style="margin:0 0 6px">${W.length} situation${W.length === 1 ? "" : "s"}${loaded.length > 1 ? ` in ${loaded.length} pairs` : ""}${missing ? `, ${missing} not loaded` : ""}${W.length > MAX ? `, the first ${MAX} shown` : ""}</p>
    <p class="hint" style="margin:0 0 10px">${how} ↑ ↓ steps through them.</p>
    ${W.length ? `<div class="ls-scroll" id="lsScroll"><table><thead><tr><th style="text-align:left">${daily ? "Day" : "Week"}</th>${many ? `<th style="text-align:left">Pair</th>` : ""}<th style="text-align:left">Phase</th>${S.phase.length ? `<th style="text-align:left">Then</th>` : ""}<th style="text-align:left" title="The side the phase asks for: phases 2 and 4 go with the cycle, 1 and 3 against it">Look for</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="hint">Nothing matches. Tick other phases or widen the period.</p>`}
    <p class="hint" style="margin:8px 0 0">${S.look > 0 ? `Each week is read as the indicators show it with Start ${S.look} candles back.` : "Each week is read with the indicators on all history."} The chart highlights the situation and draws what the filters use; the indicators can be turned on in its legend.</p></div>`;
  return `<div class="ls-split">${labSitChart(W.find(on))}${list}</div>`;
}
// the chart's indicators for a situation, set for its last week tz: each like its TradingView indicator on a chart whose
// last candle is tz: Start N back for all of them = the situation's lookback counted from tz (empty: all history), each
// with its own candle colour: Blueprint, Market Structure, Fib and Patterns. Patterns (patterns.pine,
// PatternsEngine) and the tables as on tz (like TradingView's bar replay there); the other indicators draw every week.
function labSitChartRun(R, tz, look) {
  const I = labInd(),
    key = [tz, look, JSON.stringify(I)].join("|");
  if (R.sitChart && R.sitChart.key === key && R.sitChart.test0 === R.test) return R.sitChart.R;
  const W = 7 * 864e5,
    Z = Math.max(0, R.bars.findIndex(b => b.t === tz)),
    out = look > 0 ? PhaseEngine.run(R.bars, { ...labEngOpts(), start: tz + W - look * W, lastOpen: R.open }) : R.test.out,
    msOut = PhaseEngine.run(R.bars, { ...labEngOpts(), pcColor: I.msPc, start: look > 0 ? tz - look * W : -Infinity, lastOpen: R.open }),
    fib = FibEngine.run(R.bars, { pcColor: I.fibPc, inner: I.fibSrc === "inner", start: look > 0 ? tz - look * W : -Infinity, lastOpen: R.open }),
    pats = PatternsEngine.run(R.bars.slice(0, Z + 1), { inner: I.patSrc === "inner", pcColor: I.patPc, from: look > 0 ? Z - look + 2 : 0 });
  R.sitChart = { key, test0: R.test, R: { ...R, test: { ...R.test, out, fib, msOut, pats, at: Z } } };
  return R.sitChart.R;
}
// the Situations chart on daily candles (the Weekly / Daily switch): the weekly Blueprint's phase and levels on each of
// its days, Market Structure, Fib and Patterns run on the daily candles (the Daily section's swings), cut after the
// situation's last day
function labSitChartRunD(R, zt) {
  const D = R.dR,
    I = labInd(),
    inner = !!labSel.sit.d.inner,
    key = [zt, inner, JSON.stringify(I)].join("|");
  if (R.sitChartD && R.sitChartD.key === key && R.sitChartD.D === D && R.sitChartD.test0 === R.test) return R.sitChartD.R;
  const wk = Backtest.KEY.W1,
    O = R.test.out,
    wi = new Map(R.bars.map((b, i) => [wk(b.t), i])),
    none = { ...O[0], phase: 0, lvl: NaN, boc: NaN, base: NaN, ext: NaN, dir: 0 },
    out = D.bars.map(b => {
      const o = O[wi.get(wk(b.t))];
      return o ? { ...o, dot3: false, swing: 0, leg: null, changes: [], bos: false } : none;
    }),
    Z = Math.max(0, D.bars.findLastIndex(b => b.t <= zt)),
    msOut = PhaseEngine.run(D.bars, { ...labEngOpts(), pcColor: I.msPc }),
    fib = FibEngine.run(D.bars, { pcColor: I.fibPc, inner }),
    pats = PatternsEngine.run(D.bars.slice(0, Z + 1), { inner, pcColor: I.patPc, from: 0 });
  R.sitChartD = { key, D, test0: R.test, R: { ...R, test: { ...R.test, bars: D.bars, out, fib, msOut, pats, at: Z, tf: "D" } } };
  return R.sitChartD.R;
}
// the daily candles for the chart's Daily view (from the 1H candles), loaded on demand
async function labSitLoadD(pair) {
  const R = labResAll[pair];
  if (!R || R.dR || labBusy) return;
  labBusy = `Loading ${pair} daily…`;
  labRender();
  try {
    R.dR = { bars: labTfData(await labBars(pair, "H1"), "D1").bars };
  } catch (e) {
    labErr = `${pair}: ${e.message || e}`;
  }
  labBusy = "";
  labWin = null;
  if (tab === "lab") labRender();
}
// the chart of the picked situation: its weeks marked, the indicators set for its last week; that week's phase and
// levels in the title
function labSitChart(r) {
  const R0 = r && labResAll[r.pair],
    dv = labSel.sit.ctf === "D" && R0 && R0.dR, // the Daily view
    day = r && r.unit === "day",
    zt = r && (day ? r.z.t : r.z.t + 7 * 864e5 - 1), // the situation's last moment
    R = R0 && R0.test ? (dv ? labSitChartRunD(R0, zt) : labSitChartRun(R0, day ? R0.bars[r.wz].t : r.z.t, labSel.sit.look)) : null;
  labRes = R;
  // each view draws its own timeframe only (user, 2026-12-05): the weekly pattern and weekly Fib hits on weekly candles,
  // the daily pattern and daily Fib hits (the Daily section's) on daily candles
  const inner = labInd().fibSrc === "inner",
    leg = h => {
      if (h.fib.extT) return h.fib; // Continuation: the pattern's leg, its ends known
      const F = h.fib,
        B = R0.bars,
        a = B.findIndex(b => b.t >= F.baseT),
        x = B.findIndex((b, j) => j >= a && j <= h.i && (inner ? b.c : F.dir > 0 ? b.h : b.l) === F.ext); // the 0: the leg's extreme
      return { ...F, baseT: a < 0 ? B[h.a].t : B[a].t, extT: B[x < 0 ? h.a : x].t };
    },
    name = k => LAB_SIT_FIB.find(f => f[0] === k)[1],
    dm = r && r.dm,
    DT = j => R0.dR.bars[Math.max(0, Math.min(R0.dR.bars.length - 1, j))].t,
    T = j => R0.bars[Math.max(0, Math.min(R0.bars.length - 1, j))].t,
    hits = !r ? [] : dv ? (dm && dm.fh ? labSel.sit.d.fibHit.flatMap(k => (dm.fh[k] ? [{ i: DT(dm.fh[k].i), v: dm.fh[k].v, label: name(k), fib: dm.fh[k].fib }] : [])) : []) : r.fh ? labSel.sit.fibHit.flatMap(k => (r.fh[k] ? [{ i: T(r.fh[k].i), v: r.fh[k].v, label: name(k), fib: leg(r.fh[k]) }] : [])) : [];
  // the view's pattern, legs 1-3 (leg 1 start, H1, L1, H2) and its FS / 100 (bar times)
  const P = dv ? dm && dm.p : r && r.p,
    pat = P ? { dir: P.dir, name: P.pat, pts: [[(dv ? DT : T)(P.st), P.sw, ""], [(dv ? DT : T)(P.h1), P.h1w, "H1"], [(dv ? DT : T)(P.l1), P.brk, "L1"], [(dv ? DT : T)(P.topT), P.top, "H2"]].filter(q => !Number.isNaN(q[1])), fs: P.fs, p100: P.p100 } : null;
  // on daily candles a weekly situation is its week's days; on weekly candles a daily one is its week
  // with a phase ticked (weekly view): the Blueprint cycle the phase belongs to, as at the moment: its leg (100 to 0),
  // 61.8 and BOC, drawn on until the cycle changes
  // and how long the phase lasted from the moment (its first week) to the week before the next phase
  let cyc = null,
    span = null;
  if (R && !dv && labSel.sit.phase.length) {
    const O = R.test.out,
      Z = R.test.at;
    let e = Z;
    while (e + 1 < O.length && !labSitMoved(O, R.test.bars, e + 1, O[Z].phase)) e++;
    if (O[Z] && r.ph && r.ph !== O[Z].phase) span = { a: R.test.bars[Z].t, z: R.test.bars[Z].t, ph: r.ph, n: 0 }; // passed through within the week
    else if (O[Z] && O[Z].phase) span = { a: R.test.bars[Z].t, z: R.test.bars[e].t, ph: O[Z].phase, n: e - Z + 1, running: e === O.length - 1 };
  }
  if (R && !dv && labSel.sit.phase.length && !pat) {
    // (with a pattern drawn, its own levels say it: no Blueprint cycle on top, user 2026-12-05)
    const B = R.test.bars,
      O = R.test.out,
      Z = R.test.at,
      c = O[Z];
    if (c && c.dir && !Number.isNaN(c.ext) && !Number.isNaN(c.base)) {
      let e = Z;
      while (e + 1 < O.length && O[e + 1].ext === c.ext && O[e + 1].base === c.base) e++;
      const a = Math.max(0, B.findIndex(b => b.t >= c.baseT)),
        x = B.findIndex((b, j) => j >= a && j <= Z && (c.dir > 0 ? b.h : b.l) === c.ext);
      cyc = { dir: c.dir, base: c.base, ext: c.ext, lvl: c.lvl, boc: c.boc, baseT: B[a].t, extT: B[x < 0 ? Z : x].t, bocT: Number.isNaN(c.bocT) ? B[a].t : c.bocT, end: B[e].t, baseBos: c.baseBos };
      // phase 2: the 61.8 touch (its first week)
      if (c.phase === 2 && (r.ph || 2) === 2) cyc.touch = { t: B[Z].t, v: c.lvl, label: "61.8 touched" };
      // phase 3: the BOC touch (the BOC as it stood before that week)
      if ((r.ph || c.phase) === 3) {
        const boc = O[Z - 1] && !Number.isNaN(O[Z - 1].boc) ? O[Z - 1].boc : c.boc;
        if (!Number.isNaN(boc)) cyc.touch = { t: B[Z].t, v: boc, label: "BOC touched" };
      }
      // phase 4: the candle that broke, at its close: past the 0 (a new extreme), past the BOC, or a phase 2 that failed
      // (closed back past its break level), each against the cycle as it stood before that week
      if ((r.ph || c.phase) === 4 && O[Z - 1] && O[Z - 1].dir) {
        const q = O[Z - 1],
          v = B[Z].c,
          past = l => !Number.isNaN(l) && q.dir * (v - l) > 0;
        cyc.touch = { t: B[Z].t, v, label: past(q.ext) ? "Closed past the 0" : past(q.boc) ? "Closed past the BOC" : "Phase 2 failed" };
      }
    }
  }
  labMark = labRes ? [dv || !day ? r.a.t : R0.bars[r.wa].t, dv ? zt : day ? R0.bars[r.wz].t : r.z.t, [P ? (dv ? "D " : "") + P.pat : "", cyc && cyc.touch ? cyc.touch.label : "", labSitSide(r) > 0 ? "look for longs" : labSitSide(r) < 0 ? "look for shorts" : ""].filter(Boolean).join(", ") || "Here", hits, pat, span, cyc] : null;
  labBare = true;
  if (!labRes) return "";
  const title = `<span class="ls-head" style="display:flex"><b>${esc(r.pair)}</b><span class="num">${labIso(r.a.t)}, ${day ? "daily" : "weekly"} close${r.z.closed || day ? "" : ", open week"}</span></span>`;
  return `<div class="ls-chart">${labChartPanel(labRes, title, "")}</div>`;
}
function labSitBind() {
  const S = labSel.sit;
  $("#view-lab").querySelectorAll("[data-lsctf]").forEach(
    el =>
      (el.onchange = () => {
        S.ctf = el.dataset.lsctf;
        labSave();
        labWin = null;
        const r = labRes && labResAll[labRes.pair];
        if (S.ctf === "D" && r && !r.dR) labSitLoadD(r.pair);
        else labRender();
      })
  );
  labPairsBind(() => S.pairs, ps => (S.pairs = ps));
  labPeriodBind(() => (labSave(), labRender()), S);
  $("#view-lab").querySelectorAll("[data-lsph]").forEach(
    el =>
      (el.onchange = () => {
        const n = +el.dataset.lsph;
        S.phase = (S.phase.includes(n) ? S.phase.filter(x => x !== n) : [...S.phase, n]).sort();
        labSave();
        labRender();
      })
  );
  $("#view-lab").querySelectorAll("[data-lsswing]").forEach(
    el =>
      (el.onchange = () => {
        labSel.ind = { ...(labSel.ind || {}), fibSrc: el.dataset.lsswing, patSrc: el.dataset.lsswing };
        labSave();
        labRunAll(); // the Fib runs with the engine
        labWin = null;
        labRender();
      })
  );
  $("#view-lab").querySelectorAll("[data-lsfib]").forEach(
    el =>
      (el.onchange = () => {
        const k = el.dataset.lsfib;
        S.fibHit = S.fibHit.includes(k) ? S.fibHit.filter(x => x !== k) : LAB_SIT_FIB.map(f => f[0]).filter(x => x === k || S.fibHit.includes(x));
        if (S.fibHit.some(x => LAB_SIT_PATK.includes(x))) S.cont = true; // the pattern's levels need a pattern
        labSave();
        labRender();
      })
  );
  const dc = $("#lsDCont");
  if (dc) dc.onchange = () => ((S.d = { ...S.d, cont: dc.checked }), labSave(), labRender());
  $("#view-lab").querySelectorAll("[data-lsdswing]").forEach(el => (el.onchange = () => ((S.d = { ...S.d, inner: el.dataset.lsdswing === "1" }), labSave(), labRender())));
  $("#view-lab").querySelectorAll("[data-lsdfib]").forEach(
    el =>
      (el.onchange = () => {
        const k = el.dataset.lsdfib,
          f = S.d.fibHit;
        S.d = { ...S.d, fibHit: f.includes(k) ? f.filter(x => x !== k) : LAB_SIT_FIB.map(q => q[0]).filter(x => x === k || f.includes(x)) };
        labSave();
        labRender();
      })
  );
  const ct = $("#lsCont");
  if (ct) ct.onchange = () => ((S.cont = ct.checked), S.cont || (S.fibHit = S.fibHit.filter(x => !LAB_SIT_PATK.includes(x))), labSave(), labRender());
  $("#view-lab").querySelectorAll("[data-lslook]").forEach(el => (el.onchange = () => ((S.look = el.value === "" ? null : Math.max(5, Math.round(+el.value))), (labWin = null), labSave(), labRender())));
  const lk = $("#lsLook");
  if (lk) lk.onchange = () => ((S.look = lk.value === "" ? null : Math.max(5, Math.round(+lk.value))), (labWin = null), labSave(), labRender());
  const go = $("#lsGo");
  if (go) go.onclick = () => labLoad(S.pairs.slice());
  $("#view-lab").querySelectorAll("[data-lsrow]").forEach(tr => (tr.onclick = () => labSitPick(+tr.dataset.lsrow)));
  labSitShowRow();
  $("#view-lab").querySelectorAll("[data-lsshow]").forEach(
    b =>
      (b.onclick = () => {
        S.layers = { ...labSitShow(), [b.dataset.lsshow]: !labSitShow()[b.dataset.lsshow] };
        labSave();
        labRender();
      })
  );
  $("#view-lab").querySelectorAll("[data-lscog]").forEach(b => (b.onclick = () => ((labCog = labCog === b.dataset.lscog ? false : b.dataset.lscog), labRender())));
  if (labRes) {
    labChartPanelBind();
    // the chart was sized before the page had its layout: size it to its box now
    const box = $("#labChartBox");
    if (box) box.innerHTML = labChartNow();
  }
}
// pick the k-th listed situation: its chart, the list keeps its scroll and shows the row
function labSitPick(k) {
  const S = labSel.sit,
    W = labSitRuns(S).slice(0, 500),
    r = W[Math.max(0, Math.min(W.length - 1, k))];
  if (!r) return;
  S.chart = { pair: r.pair, t: r.a.t };
  labWin = null; // a new view, around the marked week
  labSave();
  const l0 = $("#lsScroll"),
    st = l0 ? l0.scrollTop : 0,
    y = scrollY;
  labRender();
  const l = $("#lsScroll");
  if (l) l.scrollTop = st;
  scrollTo(scrollX, y);
  labSitShowRow();
}
// the picked week's row in view inside the list (the list scrolls, the page does not)
function labSitShowRow() {
  const l = $("#lsScroll"),
    r = l && l.querySelector('tr[aria-selected="true"]');
  if (!r || l.scrollHeight <= l.clientHeight) return;
  const L = l.getBoundingClientRect(),
    R = r.getBoundingClientRect(),
    head = l.querySelector("thead").getBoundingClientRect().height;
  if (R.top < L.top + head) l.scrollTop -= L.top + head - R.top + 8;
  else if (R.bottom > L.bottom) l.scrollTop += R.bottom - L.bottom + 8;
}
// ↑ / ↓: the previous / next listed situation (not while typing in a field)
document.addEventListener("keydown", e => {
  if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || typeof tab === "undefined" || tab !== "lab" || labSel.view !== "sit" || labFull) return;
  if (e.target.closest && e.target.closest("input,select,textarea,[contenteditable]")) return;
  const cur = document.querySelector('#lsList tr[aria-selected="true"]');
  if (!cur) return;
  e.preventDefault();
  labSitPick(+cur.dataset.lsrow + (e.key === "ArrowDown" ? 1 : -1));
});

/* ---------- the Forex Lab, redone on the Invest Lab's shape: filters per timeframe narrow down the times a setup is
   valid (History: one pair, its chart and those periods). The old lab under labRender's return is kept, not shown ---------- */
// The Lab's Analysis runs on one market at a time: forex here, stocks in js/invfx.js. A market: { key, tfs (the funnel,
// top down: key, name, short, candle period; one with no filter is skipped), open (the chart's first timeframe; else the second), fine (the lowest timeframe: where a touch is
// timed), data (symbol -> candles and reads), tab / view (where it is drawn), state() (its saved choices, the fx* fields),
// draw(), load(symbol), first() (the symbol to open on), pick(symbol, off) (the symbol control, id fxPair), sym(typed),
// digits(bars), tabs (Backtest / History / Screener, or History only), days (times are shown as dates) }. fxUse(key) makes one the current market: the
// names below are its own.
const FX_MARKETS = {
  fx: {
    key: "fx", open: "D", cols: { M: "#000", W: "#1f4fd8", D: "#fff", H4: "#4d4d4d" }, tfs: [["M", "Monthly", "M"], ["W", "Weekly", "W", "W1"], ["D", "Daily", "D", "D1"], ["H4", "4 Hour", "4H", "H4"]], fine: "H4", units: [["pips", "pips"], ["ticks", "ticks"]], data: {}, tab: "lab", view: "#view-lab", tabs: true,
    dur: { W: 5 * 864e5, D: 864e5, H4: 4 * 36e5 }, // the last candle's length (the others end where the next starts)
    state: () => labSel, draw: () => labRender(), load: s => fxLoadFx(s), first: () => labSel.pair || "EURUSD", sym: s => s, digits: B => digitsOf(B),
    pick: s => `<select id="fxPair" aria-label="Pair" style="width:auto">${fxPairList().map(p => `<option${p === s ? " selected" : ""}>${p}</option>`).join("")}</select>`,
  },
};
let fxM, FX_TF, FX_TFN, fxData, fxS;
function fxUse(key) {
  if (fxM && fxM.key !== key) fxView = null;
  fxM = FX_MARKETS[key];
  (FX_TF = fxM.tfs), (FX_TFN = Object.fromEntries(FX_TF.map(q => [q[0], q]))), (fxData = fxM.data), (fxS = fxM.state());
}
function labRender() {
  fxUse("fx");
  fxRender();
}
fxUse("fx");
const fxLoad = s => fxM.load(s);
// History's pairs: the 28 majors and crosses, gold, and any other pair in the journal
const FX_PAIRS = "AUDCAD AUDCHF AUDJPY AUDNZD AUDUSD CADCHF CADJPY CHFJPY EURAUD EURCAD EURCHF EURGBP EURJPY EURNZD EURUSD GBPAUD GBPCAD GBPCHF GBPJPY GBPNZD GBPUSD NZDCAD NZDCHF NZDJPY NZDUSD USDCAD USDCHF USDJPY XAUUSD".split(" ");
const fxPairList = () => [...new Set([...FX_PAIRS, ...labPairList()])].sort();
let fxView = null, // the chart's view { i0, n (candles), lo, hi (prices) }; null = fit
  fxFull = false; // the chart over the whole screen
// closed candles, each with its end; the running one is left out
const fxClosed = (rows, dur) => rows.map((r, i) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], end: rows[i + 1]?.[0] ?? r[0] + dur })).filter(b => b.end <= Date.now());
// which came first inside each candle of the higher timeframes, its low or its high (lf: the low), read off the lowest
// timeframe's candles. The engine uses it where one candle both makes a new low and reaches a BOC
function fxOrder(bars, fine) {
  const L = bars[fine];
  for (const tf in bars) {
    if (tf === fine) continue;
    let j = 0;
    for (const b of bars[tf]) {
      while (j < L.length && L[j].t < b.t) j++;
      let lo = Infinity,
        hi = -Infinity,
        il = -1,
        ih = -1;
      for (let q = j; q < L.length && L[q].t < b.end; q++) {
        if (L[q].l < lo) (lo = L[q].l), (il = q);
        if (L[q].h > hi) (hi = L[q].h), (ih = q);
      }
      if (il >= 0 && il !== ih) b.lf = il < ih;
    }
  }
}
// one pair's candles per timeframe (the broker's with the older ones in front), the monthly ones made from the daily
async function fxBarsOf(pair, onStep) {
  const M = FX_MARKETS.fx,
    bars = {};
  for (const [tf, , short, period] of M.tfs.filter(q => q[3])) {
    bars[tf] = fxClosed(await labBarsFull(pair, period, p => onStep && onStep(short, p)), M.dur[tf]);
    if (!bars[tf].length) throw new Error(`no ${short} candles for ${pair} at this broker`);
  }
  // monthly candles from the daily ones (user, 2026-12-11). A day starts at 17:00 New York: it is of the month it
  // ends in. The running month is left out: a month is closed once a day of the next one is there
  const mo = [];
  for (const b of bars.D) {
    const q = new Date(b.t + 3 * 36e5),
      key = q.getUTCFullYear() * 12 + q.getUTCMonth(),
      last = mo[mo.length - 1];
    if (last && last.key === key) (last.h = Math.max(last.h, b.h)), (last.l = Math.min(last.l, b.l)), (last.c = b.c), (last.end = b.end);
    else mo.push({ key, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, end: b.end });
  }
  bars.M = mo.slice(0, -1);
  fxOrder(bars, M.fine);
  return bars;
}
async function fxLoadFx(pair) {
  const M = FX_MARKETS.fx,
    d = (M.data[pair] = { loading: `Loading ${pair}…` });
  labRender();
  try {
    d.bars = await fxBarsOf(pair, (short, p) => {
      d.loading = `Loading ${pair} ${short}… ${Math.round(p * 100)}%`;
      const el = $("#fxBusy");
      if (el) el.textContent = d.loading;
    });
  } catch (e) {
    d.err = e.message || String(e);
  }
  d.loading = "";
  if (tab === "lab") labRender();
}
/* Analysis on the new forex engine (js/fx.js, built from the Glossary): the user adds timeframes, each with its own
   options; a period is valid while every ticked option of every added timeframe holds, read at candle closes.
   fxS.fxA = { dir (1 long | -1 short | 0 both), rows: [{ tf, look, ms, trend, cont, rev, conf, outer, inner, ib, fib, room, zones }] }
   A row is Structure (what has to be there: ms, trend, cont / rev "valid", room) plus Zones of interest (user,
   2026-12-11): zones = [{ z: "fs" | "100" | "s1" | "fib", n, h, x }], each with the states it may be in: not reached,
   holding (touched, no close of this timeframe past it), closed through. A zone of a pattern asks for that pattern.
   A new kind of zone needs only its entry in FX_ZDEF and the engine's two facts (touched, holding) */
const fxTfIdx = tf => FX_TF.findIndex(q => q[0] === tf); // 0: the highest
/* Setups (user, 2026-12-11: "this situation, or that one"): several Analyses side by side, their periods in one list.
   fxS.fxSets = [{ name, a }], fxS.fxSetI = the one on screen. fxS.fxA is always the Analysis on screen (the entry of
   fxS.fxSets for it is only brought up to date when another one is opened); with no fxS.fxSets there is just that one.
   fxAUse: the Analysis being read while the periods of every setup are worked out */
let fxAUse = null;
const fxSetI = () => Math.min(Math.max(0, (fxS.fxSets || []).length - 1), Math.max(0, fxS.fxSetI | 0)),
  fxSets = () => (L => L.map((q, j) => ({ name: (q.name || `Strategy ${j + 1}`).replace(/^Setup (\d+)/, "Strategy $1"), a: (j === fxSetI() ? fxS.fxA : q.a) || {} })))(Array.isArray(fxS.fxSets) && fxS.fxSets.length ? fxS.fxSets : [{}]);
// open setup j (keep: the picked period stays, it is of that setup)
function fxSetGo(j, keep) {
  const L = fxS.fxSets;
  if (!L || !L[j] || j === fxSetI()) return;
  L[fxSetI()].a = fxS.fxA;
  fxS.fxA = L[j].a || { dir: 1, rows: [] };
  fxS.fxSetI = j;
  if (!keep) fxS.fxPer = null;
  fxView = null;
  labSave();
}
// a new setup after the others: empty, or a copy of the one on screen
function fxSetAdd(copy) {
  const L = (fxS.fxSets = Array.isArray(fxS.fxSets) && fxS.fxSets.length ? fxS.fxSets : [{ name: "Strategy 1" }]),
    cur = fxSets()[fxSetI()];
  L.push({ name: copy ? `${cur.name} copy` : `Strategy ${L.length + 1}`, a: copy ? JSON.parse(JSON.stringify(fxA())) : { dir: 1, rows: [] } });
  fxSetGo(L.length - 1);
}
function fxSetDel() {
  const L = fxS.fxSets,
    i = fxSetI();
  if (!L || L.length < 2) return;
  L.splice(i, 1);
  fxS.fxSetI = Math.min(i, L.length - 1);
  fxS.fxA = L[fxS.fxSetI].a || { dir: 1, rows: [] };
  fxS.fxPer = null;
  fxView = null;
  labSave();
}
/* Saved setups (user, 2026-12-11: "entries we can save, so we can mix match strategies with setups"): a setup is an
   entry and a stop, kept in its own named list (fxS.fxSetups: [{ name, entry, stop }], fxS.fxSetupI the open one) and
   not with a strategy. The open one applies to every strategy's periods. First use: the entry and stop the open
   strategy had become "Setup 1" */
const fxSetups = () => {
    if (!Array.isArray(fxS.fxSetups) || !fxS.fxSetups.length) fxS.fxSetups = [{ name: "Setup 1", entry: (fxS.fxA || {}).entry, stop: (fxS.fxA || {}).stop }];
    if (fxS.fxSetups.some(q => fxSetupTwo(q.entry) || fxSetupTwo(q.stop))) {
      const was = fxS.fxSetups,
        open = was[Math.min(was.length - 1, Math.max(0, fxS.fxSetupI | 0))],
        // a level's continuation line (k 0) or its reversal line (k 1; null: it has none)
        one = (x, k) => (([c, r]) => (k ? r && { ...x, tf: r.tf, pt: r.pt, at: r.at } : { ...x, ...c }))(fxSetupLines(x)),
        only = x => x && (one(x, 0).pt ? one(x, 0) : one(x, 1) || one(x, 0)),
        clean = q => JSON.parse(JSON.stringify(q, (k, v) => (k === "r" ? undefined : v)));
      fxS.fxSetups = [];
      was.forEach((q, j) => {
        const nm = q.name || `Setup ${j + 1}`,
          E = q.entry && fxSetupLines(q.entry);
        if (q === open) fxS.fxSetupI = fxS.fxSetups.length;
        // an entry with both lines: a setup each, the stop's line of the same pattern with it. Else one setup
        if (E && E[0].pt && E[1]) fxS.fxSetups.push(...[0, 1].map(k => clean({ ...q, name: `${nm} ${k ? "IHS" : "BM"}`.slice(0, 24), entry: one(q.entry, k), stop: (q.stop && one(q.stop, k)) || undefined })));
        else fxS.fxSetups.push(clean({ ...q, entry: only(q.entry), stop: only(q.stop) }));
      });
    }
    return fxS.fxSetups;
  },
  // Until 2026-12-11 an entry and a stop had two lines, the continuation's and the reversal's (r), and a period took
  // the line of the pattern it rested on. Now a setup is one entry level and one stop level, and every setup is live
  // (fxPick): such a saved setup becomes two, "... BM" and "... IHS"
  fxSetupTwo = x => !!x && (!!(x.r && x.r.pt) || x.pt === "fs+s1" || x.pt === "100+head"),
  fxSetupLines = x => (role => [{ tf: x.tf, pt: role ? role[0] : x.pt, at: x.at }, x.r && x.r.pt ? x.r : role ? { tf: x.tf, pt: role[1], at: x.at } : null])({ "fs+s1": ["fs", "s1"], "100+head": ["100", "head"] }[x.pt]),
  fxSetupI = () => Math.min(fxSetups().length - 1, Math.max(0, fxS.fxSetupI | 0)),
  fxSetupName = j => fxSetups()[j].name || `Setup ${j + 1}`;
/* Strategies (user, 2026-12-11: "more like the saving in the old invest lab"; one saved strategy = the Analysis and its
   setups; an overview page and a Scratch). fxS.strats = [{ name, a, setups }] as saved; fxS.cur = the open one's name
   (null: Scratch). What is on screen (fxS.fxA, fxS.fxSetups) is the working copy: it only goes into the strategy with
   Save changes, and Undo changes brings the saved one back. fxS.scratch: Scratch as it was left. One strategy is open
   at a time (the strategies side by side of before, fxS.fxSets, each became a saved strategy) */
let fxStAsk = null, // a name is being typed: "new" (an empty strategy), "as" (what is on screen under a new name), "name" (rename)
  fxStTyped = "";
const fxStHomeOf = {}, // per market: the overview is showing (not kept: the Lab opens on it)
  fxStHome = () => fxStHomeOf[fxM.key] !== false,
  fxStCopy = v => JSON.parse(JSON.stringify(v ?? null)),
  // the same settings give the same text: keys in order, nothing for what is empty or off
  fxCanon = v => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().filter(q => x[q] != null && x[q] !== "" && x[q] !== false).map(q => [q, x[q]])) : x)),
  fxStBlank = () => ({ a: { dir: 1, rows: [] }, setups: [{ name: "Setup 1" }] }),
  fxStWork = () => ({ a: fxStCopy(fxS.fxA || { dir: 1, rows: [] }), setups: fxStCopy(fxSetups()) }),
  fxStCur = () => fxStrats().findIndex(x => x.name === fxS.cur),
  fxStEdited = x => fxCanon({ a: x.a, setups: x.setups }) !== fxCanon(fxStWork());
function fxStrats() {
  if (!Array.isArray(fxS.strats)) {
    const L = fxSets(),
      has = L.some(q => q.a && Array.isArray(q.a.rows) && q.a.rows.length),
      names = [];
    fxS.strats = has
      ? L.map(q => {
          let name = q.name;
          for (let n = 2; names.includes(name); n++) name = `${q.name} ${n}`;
          names.push(name);
          return { name, a: fxStCopy(q.a), setups: fxStCopy(fxSetups()) };
        })
      : [];
    fxS.cur = has ? names[fxSetI()] : null;
    delete fxS.fxSets, delete fxS.fxSetI;
    labSave();
  }
  return fxS.strats;
}
// x on screen as saved (name null: Scratch)
function fxStLoad(x) {
  fxS.fxA = fxStCopy(x.a) || { dir: 1, rows: [] };
  fxS.fxSetups = fxStCopy(x.setups && x.setups.length ? x.setups : fxStBlank().setups);
  fxS.fxSetupI = 0;
  fxS.cur = x.name ?? null;
  fxS.fxPer = null;
  fxView = null;
}
/* The saved strategies follow the account (user, 2026-12-12: an app restart lost them): the "lab" doc, { fx, inv }.
   Called at each repaint and each save. S.stratsBase: the list as this browser last had it in step with the account,
   so the side that changed wins; both changed, or a browser new to it: the account's, plus those only here. Scratch
   and unsaved changes stay in the browser */
function fxStSync() {
  if (typeof ME === "undefined" || !ME || !docsReady) return;
  const d = docs.find(x => x.id === "lab") || { id: "lab", kind: "lab" },
    mine = !labSel.stratsOwner || labSel.stratsOwner === ME, // someone else signed in on this browser: theirs stay theirs
    doc = { ...d },
    same = (a, b) => fxCanon(a) === fxCanon(b); // the database returns an object's keys in another order
  let push = false,
    keep = labSel.stratsOwner !== ME;
  for (const key in FX_MARKETS) {
    const S = FX_MARKETS[key].state(),
      acct = d[key],
      here = mine ? S.strats : undefined,
      base = mine ? S.stratsBase : undefined;
    let next = here;
    if (acct) next = !here || (base && same(here, base)) ? acct : base && same(acct, base) ? here : acct.concat(here.filter(x => !acct.some(y => y.name === x.name)));
    else if (!mine) next = [];
    if (!next) continue;
    if (acct ? !same(next, acct) : next.length) (doc[key] = fxStCopy(next)), (push = true);
    if (!same(next, S.strats)) {
      // the open strategy follows its new version, unless it has changes of its own here
      const was = (S.strats || []).find(x => x.name === S.cur),
        now = next.find(x => x.name === S.cur);
      if (was && now && same({ a: was.a, setups: was.setups }, { a: S.fxA, setups: S.fxSetups })) (S.fxA = fxStCopy(now.a)), (S.fxSetups = fxStCopy(now.setups)), (S.fxSetupI = 0), (S.fxPer = null);
      if (!now) S.cur = null;
      (S.strats = fxStCopy(next)), (keep = true);
    }
    if (!same(next, S.stratsBase)) (S.stratsBase = fxStCopy(next)), (keep = true);
  }
  labSel.stratsOwner = ME;
  if (push) upsertLocal(doc), dbPut(doc); // not saveDoc: no repaint from inside a save
  if (keep || push) localStorage.setItem("tj-lab", JSON.stringify(labSel));
}
// before something else comes on screen: Scratch is kept as it is; a strategy's unsaved changes are asked about
function fxStLeave() {
  const x = fxStrats()[fxStCur()];
  if (!x) return (fxS.scratch = fxStWork()), true;
  return !fxStEdited(x) || confirm(`"${x.name}" has changes that are not saved. Leave them?`);
}
const fxStForm = (cls, val) => `<form class="${cls}" id="fxStForm"><input type="text" id="fxStIn" value="${esc(val)}" placeholder="Strategy name" maxlength="40" autocomplete="off" aria-label="${fxStAsk === "name" ? "New name for this strategy" : "Name for the new strategy"}" style="width:min(100%,18em)"/><button type="submit" class="btn small">${fxStAsk === "name" ? "Rename" : fxStAsk === "as" ? "Save" : "Create"}</button><button type="button" class="btn small ghost" id="fxStNo">Cancel</button></form>`;
// the name form: Enter or the button; Esc or Cancel leaves it. A name in use is refused
function fxStFormBind(v) {
  const inp = v.querySelector("#fxStIn");
  if (!inp) return;
  inp.focus();
  inp.oninput = () => (inp.setCustomValidity(""), (fxStTyped = inp.value));
  inp.onkeydown = e => void (e.key === "Escape" && ((fxStAsk = null), fxM.draw()));
  v.querySelector("#fxStNo").onclick = () => ((fxStAsk = null), fxM.draw());
  v.querySelector("#fxStForm").onsubmit = e => {
    e.preventDefault();
    const L = fxStrats(),
      name = inp.value.trim(),
      mine = fxStAsk === "name" ? L[fxStCur()] : null;
    if (!name) return inp.setCustomValidity("Give the strategy a name"), inp.reportValidity();
    if (L.some(q => q !== mine && q.name === name)) return inp.setCustomValidity("There is a strategy with this name already"), inp.reportValidity();
    if (mine) fxM.scan && fxM.scan.renamed(mine.name, name), fxM.bt && fxM.bt.renamed(mine.name, name), (mine.name = fxS.cur = name);
    else if (fxStAsk === "as") L.push({ name, ...fxStWork() }), (fxS.cur = name);
    else {
      if (!fxStLeave()) return;
      L.push({ name, ...fxStBlank() }), fxStLoad(L[L.length - 1]);
    }
    (fxStAsk = null), (fxStHomeOf[fxM.key] = false);
    labSave(), fxM.draw();
  };
}
// the overview: a card per strategy, a card opens it
function fxStHomePaint(v) {
  const L = fxStrats(),
    cur = fxStCur(),
    tfs = a => FX_TF.filter(([tf]) => ((a && a.rows) || []).some(r => r.tf === tf)).map(([tf, n]) => n + (a.rows.find(r => r.tf === tf).off ? " (off)" : "")).join(", ");
  v.innerHTML = `<div class="invhomehead"><h2>Strategies</h2><span style="flex:1"></span>${fxStAsk === "new" ? fxStForm("invhomenew", fxStTyped) : `<button type="button" class="btn small ghost" id="fxStScratch" title="Try an analysis and setups without saving them as a strategy. It is kept as you left it">Scratch</button><button type="button" class="btn small" id="fxStNew">+ New strategy</button>`}</div>
  <div class="projects invhome">${L.map((q, i) => `<div class="proj" role="button" tabindex="0" data-fxst="${i}" aria-label="Open ${esc(q.name)}"><div class="row spread"><h3>${esc(q.name)}</h3><span class="invcount">${i === cur && fxStEdited(q) ? `<span class="pill warn" title="Changes to this strategy are not saved yet">Edited</span>` : ""}</span></div><dl class="invfacts"><dt>Analysis</dt><dd>${esc((q.a && q.a.dir < 0 ? "Short" : q.a && q.a.dir > 0 ? "Long" : "Long and short") + " · " + (tfs(q.a) || "no timeframes"))}</dd><dt>Setups</dt><dd>${esc((q.setups || []).map((s, j) => s.name || `Setup ${j + 1}`).join(", ") || "None")}</dd>${fxM.scan ? fxM.scan.card(q) : ""}${fxM.bt ? fxM.bt.card(q) : ""}</dl></div>`).join("")}</div>${L.length ? "" : `<p class="hint">No strategy yet. A strategy is an analysis and its setups under a name: start one with New strategy, or try things out in Scratch first.</p>`}`;
  const open = () => ((fxStHomeOf[fxM.key] = false), (fxStAsk = null), labSave(), fxM.draw(), scrollTo(0, 0));
  v.querySelectorAll("[data-fxst]").forEach(b => {
    b.onclick = e => {
      const i = +b.dataset.fxst,
        tk = e && e.target.closest("[data-tk]"); // a ticker's chip: the strategy opens on that stock
      if (i !== cur) {
        if (!fxStLeave()) return;
        fxStLoad(L[i]);
      }
      if (tk && fxM.scan) fxM.scan.open(tk.dataset.tk);
      open();
    };
    b.onkeydown = e => void ((e.key === "Enter" || e.key === " ") && (e.preventDefault(), b.onclick()));
  });
  if (v.querySelector("#fxStScratch"))
    v.querySelector("#fxStScratch").onclick = () => {
      if (cur >= 0) {
        if (!fxStLeave()) return;
        fxStLoad({ ...(fxS.scratch || fxStBlank()), name: null });
      }
      open();
    };
  if (v.querySelector("#fxStNew")) v.querySelector("#fxStNew").onclick = () => ((fxStAsk = "new"), (fxStTyped = ""), fxM.draw());
  fxStFormBind(v);
}
// the open strategy's bar: back to the overview, its name, and what can be done with it
function fxStBar() {
  const x = fxStrats()[fxStCur()],
    back = `<button type="button" class="btn small ghost" id="fxStBack" title="All strategies">‹ Strategies</button>`;
  if (fxStAsk === "as" || (fxStAsk === "name" && x)) return fxStForm("invstratbar", fxStTyped).replace(`id="fxStForm">`, `id="fxStForm">${back}`);
  return `<div class="invstratbar">${back}<b>${x ? esc(x.name) : "Scratch"}</b>${x && fxStEdited(x) ? `<span class="pill warn" title="The analysis or the setups differ from what this strategy has saved">Edited</span><button type="button" class="btn small" id="fxStKeep">Save changes</button><button type="button" class="btn small ghost" id="fxStUndo">Undo changes</button>` : ""}<span style="flex:1"></span>${x ? `<button type="button" class="btn small ghost" id="fxStAs" title="What is on screen as a new strategy; this one stays as saved">Save as new</button><button type="button" class="btn small ghost" id="fxStName">Rename</button><button type="button" class="btn small ghost" id="fxStGone">Delete</button>` : `<button type="button" class="btn small ghost" id="fxStClear" title="Empty the analysis and the setups">Clear</button><button type="button" class="btn small" id="fxStAs">Save as strategy</button>`}</div>`;
}
function fxStBind(v) {
  const L = fxStrats(),
    x = L[fxStCur()],
    on = (id, fn) => v.querySelector(id) && (v.querySelector(id).onclick = fn),
    done = () => (labSave(), fxM.draw());
  on("#fxStBack", () => ((fxStHomeOf[fxM.key] = true), (fxStAsk = null), fxM.draw(), scrollTo(0, 0)));
  on("#fxStKeep", () => (Object.assign(x, fxStWork()), done()));
  on("#fxStUndo", () => (fxStLoad(x), done()));
  on("#fxStAs", () => ((fxStAsk = "as"), (fxStTyped = ""), fxM.draw()));
  on("#fxStName", () => ((fxStAsk = "name"), (fxStTyped = x.name), fxM.draw()));
  on("#fxStClear", () => (fxStLoad({ ...fxStBlank(), name: null }), done()));
  on("#fxStGone", () => {
    if (!confirm(`Delete the strategy "${x.name}"?`)) return;
    L.splice(L.indexOf(x), 1);
    fxStLoad({ ...(fxS.scratch || fxStBlank()), name: null });
    fxStHomeOf[fxM.key] = true;
    done();
  });
  fxStFormBind(v);
}
function fxSetupAdd(copy) {
  const L = fxSetups(),
    cur = L[fxSetupI()];
  L.push(copy ? { ...JSON.parse(JSON.stringify(cur)), name: `${fxSetupName(fxSetupI())} copy` } : { name: `Setup ${L.length + 1}` });
  fxS.fxSetupI = L.length - 1;
  labSave();
}
function fxSetupDel() {
  const L = fxSetups();
  if (L.length < 2) return;
  L.splice(fxSetupI(), 1);
  if (L.length === 1) delete L[0].off; // the last one left has no tick to switch it back on
  fxS.fxSetupI = Math.min(fxS.fxSetupI | 0, L.length - 1);
  labSave();
}
// the lowest timeframe with a pattern asked for: the one a period's entry pattern is on
function fxPatRow(rows) {
  return [...rows].reverse().find(r => fxHasPat(r));
}
const fxInPct = () => fxM.key === "inv"; // results and a distance target in % of the entry (Invest), else in R
// a setup's level for a period: the one it has. null: none picked. (A period without the pattern the level is of has
// no such level: fxLevel gives null, and no order is placed)
function fxLine(d, w, A, E) {
  return E && E.pt ? E : null;
}
// Every setup is live (user, 2026-12-11: "define multiple entry strategies and the closest to the price wins"): a
// period takes the setup whose entry fills first, and that setup's stop and exits. Two that fill in the same candle:
// the one price reaches first (a long: the higher fill). None fills: the open setup, or the first one with an entry.
// fxSetupUse: the setup being read (null: the open one); fxEntry, fxStop, fxTargets and fxOutcome read a period by
// its own setup
let fxSetupUse = null;
function fxPick(d, w) {
  if (fxSetupUse != null) return fxSetupUse;
  const L = fxSetups(),
    open = fxSetupI();
  if (L.length < 2) return open;
  const memo = JSON.stringify([L, fxS.fxA, fxS.fxSets]),
    C = d.pick && d.pick.memo === memo ? d.pick : (d.pick = { memo, m: new Map() }),
    key = `${w.set}|${w.key}`;
  if (C.m.has(key)) return C.m.get(key);
  let best = null;
  const lv = []; // the setups with an order here (a level, or a market order), none filled yet
  try {
    for (let j = 0; j < L.length; j++) {
      if (!L[j].entry || L[j].off) continue; // off: unticked (user, 2026-12-11: "let me tick setups to enable or disable them")
      fxSetupUse = j;
      const e = fxEntry1(d, w),
        dir = w.dir || fxA().dir || 1;
      if (e && e.t != null && (!best || e.t < best.t || (e.t === best.t && (e.px - best.px) * dir > 0))) best = { j, t: e.t, px: e.px };
      if (e && (e.lvl != null || e.type === "market")) lv.push(j);
    }
  } finally {
    fxSetupUse = null;
  }
  // none fills: a setup that has an order in this period (the open one first), so a period on an IHS is not shown
  // with the BM setup's missing level
  const j = best ? best.j : lv.length ? (lv.includes(open) ? open : lv[0]) : L[open].entry && !L[open].off ? open : (k => (k < 0 ? open : k))(L.findIndex(q => q.entry && !q.off));
  C.m.set(key, j);
  return j;
}
// Scale in (user, 2026-12-11): a setup with scale on may also fill in a period where another setup's trade is already
// open: from the candle after that trade's entry, or (scaleBE) after the candle that put its stop at its entry or
// better, and before the candle that ends it. The earliest such fill is taken first; a setup fills once a period, and
// only while fewer than its scaleMax scale-ins were taken there. Each is a trade of its own, with its setup's stop
// and exits. -> [{ j (the setup), e (as fxEntry), stop, tg, res }], in the order they filled
let fxAddUse = null;
function fxAdds(d, w) {
  const L = fxSetups();
  if (fxSetupUse != null || fxAddUse || L.length < 2 || !L.some(q => q.scale && q.entry)) return [];
  const memo = JSON.stringify([L, fxS.fxA, fxS.fxSets]),
    C = d.adds && d.adds.memo === memo ? d.adds : (d.adds = { memo, m: new Map() }),
    key = `${w.set}|${w.key}`;
  if (C.m.has(key)) return C.m.get(key);
  const out = [];
  C.m.set(key, out);
  const main = fxPick(d, w),
    e0 = fxEntry(d, w);
  if (!e0 || e0.t == null) return out;
  const wasA = fxAUse;
  if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a;
  try {
    const dir = w.dir || fxA().dir || 1,
      win = (t, be) => (s => (s ? { after: s.t, before: t.res && t.res.out !== "open" ? t.res.t : Infinity } : null))(be ? t.res && t.res.steps.find(q => (q.px - t.e.px) * dir >= 0) : { t: t.e.t }),
      trades = [{ e: e0, res: fxOutcome(d, w) }],
      left = new Set(L.map((q, j) => j).filter(j => j !== main && L[j].scale && L[j].entry && !L[j].off));
    while (left.size) {
      let best = null;
      for (const j of left) {
        if (out.length >= Math.max(1, L[j].scaleMax | 0)) continue;
        fxSetupUse = j;
        for (const t of trades) {
          const wn = win(t, !!L[j].scaleBE),
            e = wn && fxEntry1(d, w, wn);
          if (e && e.t != null && (!best || e.t < best.e.t)) best = { j, e };
        }
      }
      if (!best) break;
      left.delete(best.j);
      fxSetupUse = best.j;
      fxAddUse = { key: w.key, e: best.e };
      const t = { j: best.j, e: best.e, stop: fxStop1(d, w), tg: fxTargets1(d, w), res: fxOutcome1(d, w) };
      fxAddUse = null;
      out.push(t), trades.push(t);
    }
  } finally {
    (fxSetupUse = null), (fxAddUse = null), (fxAUse = wasA);
  }
  return out;
}
const fxBySetup = f => (d, w) => {
    if (fxS.noSetup) return null; // the Setup is unticked: the analysis alone, no entry, stop or target
    const was = fxSetupUse;
    fxSetupUse = fxPick(d, w);
    try {
      return f(d, w);
    } finally {
      fxSetupUse = was;
    }
  },
  // one cache per setting read (the setups take turns): d[k] holds a few, by memo
  fxMemo = (d, k, memo) => {
    const S = d[k] && d[k].slots ? d[k] : (d[k] = { slots: new Map() });
    if (!S.slots.has(memo)) (S.slots.size > 12 && S.slots.clear()), S.slots.set(memo, { m: new Map() });
    return S.slots.get(memo);
  };
const fxMins = q => (Array.isArray(q.min) ? q.min : q.min ? [q.min] : []);
const fxA = () => {
  const S0 = fxSetups()[fxSetupUse ?? fxSetupI()] || {},
    a = { ...(fxAUse || fxS.fxA || {}), entry: S0.entry, stop: S0.stop, target: S0.target };
  const rows = (Array.isArray(a.rows) ? a.rows : []).filter(r => r && FX_TFN[r.tf]).map(fxRowUp),
    e = a.entry,
    // a level with its body / wick, rounding and buffer: the limit's, and the stop's (user, 2026-12-11: the stop mirrors
    // the limit entry). None picked yet: the first one the lowest timeframe offers. One this strategy does not offer is kept: a setup is saved apart from the strategies
    // One level each (user, 2026-12-11: every setup is live, so a level per pattern is a setup per pattern; see fxPick)
    P = fxPatRow(rows),
    lv = (e, stop) => {
      let m = { tf: e.tf, pt: e.pt, at: e.at };
      const at = x => (x === "wick" ? "wick" : "body"),
        first = P || rows[rows.length - 1];
      if (!(m.pt && m.tf)) m = stop || !first ? {} : { tf: first.tf, pt: fxKeyLv(first)[0][0] };
      return { tf: m.tf, pt: m.pt, at: at(m.at), buf: +e.buf || 0, bufU: fxUnit(e.bufU), rnd: Math.max(0, +e.rnd || 0), rndU: fxUnit(e.rndU), rndD: ["to", "away", "up", "dn"].includes(e.rndD) ? e.rndD : "", ...(stop ? { hit: e.hit === "close" ? "close" : "touch", hitTf: FX_TFN[e.hitTf] ? e.hitTf : fxM.fine, be: (Array.isArray(e.be) ? e.be : e.beK ? [{ k: e.beK, v: e.beV }] : []).map(x => ({ k: (k => (k === "pct" || k === "r" ? (fxInPct() ? "pct" : "r") : (([tf, pt]) => rows.some(r => r.tf === tf) && FX_TGTLV.some(q => q[0] === pt))(k.split("|")) ? k : ""))(String((x && x.k) || "")), v: Math.max(0.1, +(x && x.v) || (fxInPct() ? 5 : 1)) })).filter(x => x.k), trK: (k => (k === "entry" ? k : k === "pct" || k === "r" ? (fxInPct() ? "pct" : "r") : (([tf, pt]) => rows.some(r => r.tf === tf) && FX_TGTLV.some(q => q[0] === pt))(k.split("|")) ? k : ""))(String(e.trK || "")), trV: Math.max(0.1, +e.trV || (fxInPct() ? 5 : 1)), trTf: FX_TFN[e.trTf] ? e.trTf : fxM.fine, beHit: (e.beHit || e.hit) === "close" ? "close" : "touch", beHitTf: FX_TFN[e.beHitTf] ? e.beHitTf : FX_TFN[e.hitTf] ? e.hitTf : fxM.fine /* the same for the stop at break even */, trHit: (e.trHit || e.hit) === "close" ? "close" : "touch", trHitTf: FX_TFN[e.trHitTf] ? e.trHitTf : FX_TFN[e.hitTf] ? e.hitTf : fxM.fine /* what triggers the trailing stop (user, 2026-12-11): its own rule; one saved before had the stop's */, trAt: e.trAt === "body" ? "body" : "wick", trBuf: +e.trBuf || 0, trBufU: e.trBufU ? fxUnit(e.trBufU) : (fxM.units || []).some(q => q[0] === "pct") ? "pct" : fxUnit() } /* what hits it (user, 2026-12-11): a touch, or a close past it on a timeframe; read by fxStopHit. Break even (user, 2026-12-11, as the old Invest Lab's; several levels since "whichever triggers first"): price reaching one of be moves the stop to the entry; read by fxOutcome. Trailing (user, 2026-12-11: "add a trailing stop", as the old Invest Lab's): from trK on (the entry, a distance, a level) the stop follows the structure of trTf, see fxOutcome */ : {}) };
    },
    st = a.stop && rows.length ? lv(a.stop, true) : null,
    // the target (user, 2026-12-11: "Yes, add it"): a multiple of the risk (entry to stop), or a level as the stop's
    // The target (user, 2026-12-11: "target is always uniform ... we need partial exits", after the old Invest Lab's
    // take profit): exits, each a share of the position sold at a level or at a distance from the entry (Invest: % of
    // the entry; forex: R, a multiple of the risk). One list for every pattern. Saved as target: { exits: [{ k, sh, v }] },
    // k: "pct" | "r" (v: how far) or "tf|level" (FX_TGTLV). An older single target becomes one exit of 100%
    tg = (t => {
      if (!t) return null;
      const amt = fxInPct() ? "pct" : "r",
        old = t.type === "r" || t.type === "pct" ? [{ k: amt, sh: 100, v: fxInPct() ? t.pct : t.r }] : t.type === "level" && t.tf && t.pt ? [{ k: `${t.tf}|${t.pt}`, sh: 100 }] : [],
        ex = (Array.isArray(t.exits) ? t.exits : old)
          .map(x => {
            const k = x.k === "pct" || x.k === "r" ? amt : String(x.k || ""),
              [tf, pt] = k.split("|");
            if (k !== amt && !(rows.some(r => r.tf === tf) && FX_TGTLV.some(q => q[0] === pt))) return null;
            return { k, sh: x.sh === "" || x.sh == null ? "" : Math.min(100, Math.max(0, +x.sh || 0)), ...(k === amt ? { v: Math.max(0.1, +x.v || (fxInPct() ? 10 : 2)) } : {}) };
          })
          .filter(Boolean);
      return ex.length ? { exits: ex } : null;
    })(a.target);
  // Only take a trade with at least this potential (user, 2026-12-12, the old Invest Lab's, "just make it % to a key
  // level"): min { v (%), k: "tf|level" (FX_TGTLV) }: from the fill to that level. No level picked: the first exit's
  const lvOk = k => (([tf, pt]) => rows.some(r => r.tf === tf) && FX_TGTLV.some(q => q[0] === pt))(String(k || "").split("|")),
    // several of them (user, 2026-12-12: "let me add more of these"): every one has to hold. S0.min is a list; an older single one is its first
    mn = fxMins(S0)
      .map(m => (+m.v > 0 ? { v: +m.v, k: lvOk(m.k) ? m.k : ((tg || { exits: [] }).exits.find(x => lvOk(x.k)) || {}).k } : null))
      .filter(m => m && m.k);
  return { dir: a.dir === -1 ? -1 : a.dir === 0 ? 0 : 1, rows, ...(mn.length ? { min: mn } : {}), ...(st && st.pt && +S0.stopMin > 0 ? { minRisk: +S0.stopMin } : {}), ...(e && e.type === "market" ? { entry: { type: "market" } } : e && e.type === "limit" ? { entry: { type: "limit", ...lv(e) } } : {}), ...(st && st.pt ? { stop: st } : {}), ...(tg ? { target: tg } : {}) };
};
// The Setup section's entry (user, 2026-12-10): a market order, in on the first candle of the valid period, or a limit
// at a key level of one of the added timeframes. Saved with the setup as entry: { type, tf, pt }; read by fxEntry.
// A key level: its key, its name (%c / %r: the continuation's / reversal's name on the trade's side)
// A limit's buffer and rounding (user, 2026-12-10), each an amount in one of the market's units (forex: pips, ticks =
// a tenth of a pip; Invest: price, % of the level). Buffer: the order sits that far before the level, on the side price
// comes from (a long: above it), so it fills a little early; a negative one: beyond it. Rounding: the level to the
// nearest step, before the buffer. A pip: 0.0001, or 0.01 for a price quoted in fewer than 4 decimals
const fxUnit = u => (L => (L.some(q => q[0] === u) ? u : L[0][0]))(fxM.units || [["price"]]),
  fxAmt = (v, u, p, B) => (u === "pct" ? (p * v) / 100 : u === "pips" || u === "ticks" ? (v * (fxM.digits(B) >= 4 ? 1e-4 : 1e-2)) / (u === "ticks" ? 10 : 1) : v),
  // rndD as the control shows it: an "up" / "dn" saved before 2026-12-14, by the strategy's direction
  fxRndD = (e, tdir) => (e.rndD === "up" || e.rndD === "dn" ? ((e.rndD === "up") === (tdir || 1) > 0 ? "to" : "away") : e.rndD || ""),
  fxLimitAt = (e, p, dir, B, stop) => {
    // the level is rounded first, the buffer then goes on top of the rounded price (user, 2026-12-10)
    // rndD (user, 2026-12-14: "down / up is confusing when going long or short"): to / away = the next step towards /
    // away from price, the side it comes from (a long: above its entry and its stop); else the nearest. up / dn (saved
    // before): the next step above / below in price. dir: the buffer's side (a stop's: against the trade)
    const st = fxAmt(e.rnd || 0, e.rndU, p, B),
      n = p / st,
      side = stop ? -dir : dir,
      up = e.rndD === "up" || (e.rndD === "to" && side > 0) || (e.rndD === "away" && side < 0),
      dn = e.rndD === "dn" || (e.rndD === "to" && side < 0) || (e.rndD === "away" && side > 0),
      q = st > 0 ? (up ? Math.ceil(n - 1e-9) : dn ? Math.floor(n + 1e-9) : Math.round(n)) * st : p;
    return +(q + dir * fxAmt(e.buf || 0, e.bufU, q, B)).toFixed(10);
  };
// a level's controls in the Setup section: the level, its body / wick, rounding and buffer. E: what is set (the limit
// entry, or the stop: null = none, its list then starts with "No stop"); attr: the data attribute its fields carry
function fxLvCtl(A, rows, pat, selCss, E, attr, id, o) {
  E = E || {};
  const brk = '<span style="flex-basis:100%;height:0"></span>',
    L = E,
    on = !!L.pt,
    nm = (tf, key, l) => `${(FX_TFN[tf] || [, , tf])[2]} ${l.replace("%c", pat[0]).replace("%r", pat[1])}`,
    any = on;
  return `<select id="${id}" style="width:auto;flex:none;${selCss}" aria-label="${o.stop ? "Stop at" : "Limit at"}" title="The level the ${o.stop ? "stop" : "order"} sits at, on one of the added timeframes. Only levels the Analysis asks for are listed">${o.stop ? `<option value=""${on ? "" : " selected"}>No stop</option>` : ""}${on && !rows.some(r => r.tf === L.tf && fxKeyLv(r).some(q => q[0] === L.pt)) ? `<option value="${L.tf}|${L.pt}" selected>${nm(L.tf, L.pt, (FX_KEYLV.find(q => q[0] === L.pt) || [, L.pt])[1])} (not in this strategy)</option>` : ""}${rows.map(r => `<optgroup label="${FX_TFN[r.tf][1]}">${fxKeyLv(r).map(([key, l]) => `<option value="${r.tf}|${key}"${on && L.tf === r.tf && L.pt === key ? " selected" : ""}>${nm(r.tf, key, l)}</option>`).join("")}</optgroup>`).join("")}</select>${!on ? "" : `<select data-${attr}="at" style="width:auto;flex:none;${selCss}" aria-label="At the level's" title="${(FX_ATTIP[L.pt] || "This level has one price: Body and Wick give the same").replace(/, so it fills (earlier|later)|, reached first/g, o.stop ? "" : "$&")}. A short is the mirror">${[["body", "Body"], ["wick", "Wick"]].map(([u, n]) => `<option value="${u}"${L.at === u ? " selected" : ""}>${n}</option>`).join("")}</select>`}${!any ? "" : `<details id="${id}Adj" style="flex-basis:100%"${$(fxM.view).querySelector(`#${id}Adj`)?.open ? " open" : ""}><summary class="hint" style="margin:0;cursor:pointer;width:max-content">Rounding and buffer${(u => [E.rnd && `round to ${E.rnd} ${u(E.rndU)}`, E.buf && `buffer ${E.buf} ${u(E.bufU)}`].filter(Boolean).map((t, i) => `${i ? ", " : ": "}${t}`).join(""))(k => ((fxM.units || []).find(q => q[0] === k) || fxM.units?.[0] || [, ""])[1])}</summary>${[["rnd", "Round to", "The level is rounded to the nearest step of this size, before the buffer. Empty: not rounded"], ["buf", "Buffer", o.stop ? "The stop sits this far beyond the rounded level, away from price (a long: below it). Negative: before it" : "The order sits this far before the rounded level, on the side price comes from, so it fills a little early. Negative: beyond it"]].map(([k, l, t]) => `<label title="${t}" style="display:flex;align-items:center;gap:6px;margin:8px 0 0"><span class="hint" style="margin:0;width:64px;flex:none">${l}</span><input type="number" step="any" ${k === "rnd" ? 'min="0" ' : ""}data-${attr}="${k}" value="${E[k] || ""}" placeholder="${k === "rnd" ? "step" : "0"}" style="width:72px;flex:none"/><select data-${attr}="${k}U" style="width:auto;flex:none;${selCss}" aria-label="${l} in">${(fxM.units || []).map(([u, n]) => `<option value="${u}"${E[k + "U"] === u ? " selected" : ""}>${n}</option>`).join("")}</select>${k === "rnd" ? `<select data-${attr}="rndD" style="width:auto;flex:none;${selCss}" aria-label="Round" title="Nearest: to the closest step. Towards / Away from price: to the next step on the side price comes from, or on the other side (a long: towards is above the level, a short: below)">${[["", "Nearest"], ["to", "Towards price"], ["away", "Away from price"]].map(([u, n]) => `<option value="${u}"${fxRndD(E, A.dir) === u ? " selected" : ""}>${n}</option>`).join("")}</select>` : ""}</label>`).join("")}${(B => (!B || !B.length || !(E.rnd || E.buf) ? "" : (f => `<span class="hint num" style="display:block;margin:8px 0 0" title="What the rounding and the buffer do to a level, shown on the last close">e.g. a level at ${f(B.at(-1).c)} → ${o.stop ? "stop" : "order"} at ${f(fxLimitAt(E, B.at(-1).c, (o.stop ? -1 : 1) * (A.dir || 1), B, o.stop))}</span>`)(v => labFmt(v, fxM.digits(B)))))((fxData[fxS.fxPair] || {}).bars?.[fxM.fine])}</details>${!o.stop ? "" : `${brk}<label style="display:flex;align-items:center;gap:6px;margin:0;flex-basis:100%"><span class="hint" style="margin:0;width:76px;flex:none">Triggers on</span><select data-${attr}="hit" style="width:auto;flex:none;${selCss}" aria-label="Stop hit on" title="Touch: any wick that reaches the stop. Close past: only a candle of the chosen timeframe that closes beyond it">${[["touch", "Touch"], ["close", "Close past"]].map(([u, n]) => `<option value="${u}"${E.hit === u ? " selected" : ""}>${n}</option>`).join("")}</select>${E.hit !== "close" ? "" : `<select data-${attr}="hitTf" style="width:auto;flex:none;${selCss}" aria-label="Close past on" title="The timeframe whose close counts">${FX_TF.map(q => `<option value="${q[0]}"${E.hitTf === q[0] ? " selected" : ""}>${q[1]}</option>`).join("")}</select>`}</label>`}`}`;
}
// what moves the stop while a trade runs, the Setup's Management section (user, 2026-12-11): break even and the
// trailing stop. Saved with the stop (E), as before
function fxMgmtCtl(A, rows, pat, selCss, E, attr) {
  const brk = '<span style="flex-basis:100%;height:0"></span>';
  return `<div style="display:flex;align-items:flex-start;gap:6px;flex-basis:100%" title="Break even: once price reaches one of these, the stop moves to the entry price. It then triggers by its own rule"><span class="hint" style="margin:0;width:76px;flex:none;line-height:34px">Break even</span><div style="display:flex;flex-direction:column;gap:8px;align-items:flex-start">${(E.be || []).map((x, n) => `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><select data-bei="${n}" data-bek="k" style="width:auto;flex:none;${selCss}" aria-label="Break even level ${n + 1}"><option value="${fxInPct() ? "pct" : "r"}"${x.k === "pct" || x.k === "r" ? " selected" : ""}>${fxInPct() ? "% above the entry" : "R multiple"}</option>${rows.map(r => `<optgroup label="${FX_TFN[r.tf][1]}">${fxTgtLv(r).map(q => `<option value="${r.tf}|${q[0]}" title="${q[3]}"${x.k === `${r.tf}|${q[0]}` ? " selected" : ""}>${FX_TFN[r.tf][2]} ${q[1].replace("%p", [fxHasPat(r, "c") && pat[0], fxHasPat(r, "r") && pat[1]].filter(Boolean).join(" / "))}</option>`).join("")}</optgroup>`).join("")}</select>${x.k === "pct" || x.k === "r" ? `<input type="number" min="0.1" step="any" data-bei="${n}" data-bek="v" value="${x.v}" aria-label="Break even level ${n + 1}, in ${x.k === "pct" ? "%" : "R"}" style="width:64px;flex:none"/><span class="hint" style="margin:0">${x.k === "pct" ? "%" : "R"}</span>` : ""}<button type="button" class="btn small ghost" data-bedel="${n}" aria-label="Remove break even level ${n + 1}" title="Remove this level">×</button></div>`).join("")}<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-height:34px"><button type="button" class="btn small" id="fxBeAdd" title="A level, or a distance from the entry, that moves the stop to the entry">+ Add level</button>${(E.be || []).length > 1 ? `<span class="hint" style="margin:0">The first one reached counts.</span>` : ""}</div>${!(E.be || []).length ? "" : `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><span class="hint" style="margin:0">triggers on</span><select data-${attr}="beHit" style="width:auto;flex:none;${selCss}" aria-label="Stop at break even triggers on" title="What takes the trade out once the stop is at the entry. Touch: any wick that reaches it. Close past: only a candle of the chosen timeframe that closes beyond it">${[["touch", "Touch"], ["close", "Close past"]].map(([u, n]) => `<option value="${u}"${E.beHit === u ? " selected" : ""}>${n}</option>`).join("")}</select>${E.beHit !== "close" ? "" : `<select data-${attr}="beHitTf" style="width:auto;flex:none;${selCss}" aria-label="Stop at break even: close past on" title="The timeframe whose close counts">${FX_TF.map(q => `<option value="${q[0]}"${E.beHitTf === q[0] ? " selected" : ""}>${q[1]}</option>`).join("")}</select>`}</div>`}</div></div><label style="display:flex;align-items:center;gap:6px;margin:0;flex-basis:100%;flex-wrap:wrap" title="Trailing stop: from this point on the stop follows the market structure of the chosen timeframe: it steps to each new ${A.dir < 0 ? "lower high" : "higher low"} once the ${A.dir < 0 ? "lower low" : "higher high"} after it is confirmed, never back. It takes over when it is past the stop in force, and triggers by its own rule"><span class="hint" style="margin:0;width:76px;flex:none">Trailing</span><select data-${attr}="trK" style="width:auto;flex:none;${selCss}" aria-label="Trailing stop from"><option value="">Off</option><option value="entry"${E.trK === "entry" ? " selected" : ""}>From the entry</option><option value="${fxInPct() ? "pct" : "r"}"${E.trK === "pct" || E.trK === "r" ? " selected" : ""}>${fxInPct() ? "From % above the entry" : "From R multiple"}</option>${rows.map(r => `<optgroup label="${FX_TFN[r.tf][1]}">${fxTgtLv(r).map(q => `<option value="${r.tf}|${q[0]}" title="${q[3]}"${E.trK === `${r.tf}|${q[0]}` ? " selected" : ""}>From ${FX_TFN[r.tf][2]} ${q[1].replace("%p", [fxHasPat(r, "c") && pat[0], fxHasPat(r, "r") && pat[1]].filter(Boolean).join(" / "))}</option>`).join("")}</optgroup>`).join("")}</select>${E.trK === "pct" || E.trK === "r" ? `<input type="number" min="0.1" step="any" data-${attr}="trV" value="${E.trV}" aria-label="Trailing from, in ${E.trK === "pct" ? "%" : "R"}" style="width:64px;flex:none"/><span class="hint" style="margin:0">${E.trK === "pct" ? "%" : "R"}</span>` : ""}${!E.trK ? "" : `${brk}<span style="width:76px;flex:none"></span><span class="hint" style="margin:0">${A.dir < 0 ? "above" : "under"} each</span><select data-${attr}="trTf" style="width:auto;flex:none;${selCss}" aria-label="Trail on the structure of">${FX_TF.map(q => `<option value="${q[0]}"${E.trTf === q[0] ? " selected" : ""}>${q[1]}</option>`).join("")}</select><span class="hint" style="margin:0">${A.dir < 0 ? "lower high's" : "higher low's"}</span><select data-${attr}="trAt" style="width:auto;flex:none;${selCss}" aria-label="Trail at its">${[["wick", "Wick"], ["body", "Body"]].map(([u, n]) => `<option value="${u}"${E.trAt === u ? " selected" : ""}>${n}</option>`).join("")}</select><span class="hint" style="margin:0">buffer</span><input type="number" step="any" data-${attr}="trBuf" value="${E.trBuf || ""}" placeholder="0" aria-label="Trailing buffer" style="width:64px;flex:none"/><select data-${attr}="trBufU" style="width:auto;flex:none;${selCss}" aria-label="Trailing buffer in">${(fxM.units || []).map(([u, n]) => `<option value="${u}"${E.trBufU === u ? " selected" : ""}>${n}</option>`).join("")}</select>${brk}<span style="width:76px;flex:none"></span><span class="hint" style="margin:0">triggers on</span><select data-${attr}="trHit" style="width:auto;flex:none;${selCss}" aria-label="Trailing stop triggers on" title="Touch: any wick that reaches the trailing stop. Close past: only a candle of the chosen timeframe that closes beyond it">${[["touch", "Touch"], ["close", "Close past"]].map(([u, n]) => `<option value="${u}"${E.trHit === u ? " selected" : ""}>${n}</option>`).join("")}</select>${E.trHit !== "close" ? "" : `<select data-${attr}="trHitTf" style="width:auto;flex:none;${selCss}" aria-label="Trailing stop: close past on" title="The timeframe whose close counts">${FX_TF.map(q => `<option value="${q[0]}"${E.trHitTf === q[0] ? " selected" : ""}>${q[1]}</option>`).join("")}</select>`}`}</label>`;
}
// what Body and Wick mean for each key level, for the hover (written for a long; a short is the mirror)
const FX_ATTIP = (fsT => ({
  fs: fsT,
  100: "Body: L1's lowest body, the 100 line. Wick: L1's low, a little deeper, so it fills later",
  s1: "Body: the top of the S1 zone, reached first. Wick: the left shoulder's low, the bottom of the zone. An IC shoulder: Body is the top of the IC's body, Wick is the IC's top wick, so it fills earlier",
  head: "Body: the head's lowest body. Wick: the head's low",
  "100+head": "On a BM: Body is L1's lowest body, the 100 line; Wick is L1's low. On an IHS: Body is the head's lowest body; Wick is the head's low",
  "fs+s1": `On a BM: ${fsT}. On an IHS: Body is the top of the S1 zone, Wick the left shoulder's low (an IC shoulder: its top wick)`,
}))("Body: H1's highest body, the FS line. Wick: H1's high, a little above it, so it fills earlier");
const FX_KEYLV = [
  ["fs", "%c FS", "c"],
  ["100", "%c 100", "c"],
  ["start", "%c start", "c"], // where its first leg begins (user, 2026-12-12: "add BM start as key level"): the low's lowest body / its wick
  ["s1", "%r S1", "r"],
  ["head", "%r head", "r"],
  ["neck", "%r neckline", "r"],
  ["fib", "Fib", "f"],
  ["boc", "BOC"],
];
// the key levels a timeframe offers: a pattern's only when the Analysis asks for that pattern there (ticked, or one of
// its zones added), the fib only with its zone added. Without that the level may not exist in a valid period (user,
// 2026-12-10). The structure's own levels are always there
const fxKeyLv = r => FX_KEYLV.filter(([, , k]) => !k || (k === "f" ? fxZones(r).some(z => z.z === "fib") : k === "p" ? fxHasPat(r) : fxHasPat(r, k))).map(([key, l]) => [key, key === "fib" ? `Fib ${fxFibPct(r) || 61.8}` : l]);
// the kinds of zone: k (c: a continuation's, r: a reversal's, f: the fib), the engine's facts touch / hold, the name
const FX_ZDEF = {
    fs: { k: "c", touch: "fs", hold: "fsH", name: "FS", tip: "The first structure of the continuation" },
    100: { k: "c", touch: "100", hold: "100H", name: "100", tip: "The 100 of the continuation" },
    s1: { k: "r", touch: "s2", hold: "s2H", name: "S1", tip: "The S1 zone of the reversal. Price back in it makes the S2" },
    fib: { k: "f", name: "Fib", tip: "The fib level of the outer structure on the trade's side" },
  },
  FX_ZST = [
    ["n", "Not reached", "No wick has touched it yet"],
    ["r", "Reached", "Touched by a wick, whether it holds or not"],
    ["h", "Holding", "Touched, and no candle of this timeframe has closed past it"],
    ["x", "Closed through", "A candle of this timeframe has closed past it"],
    ["o", "Not closed through", "Not reached yet, or reached and holding: no candle of this timeframe has closed past it"],
  ],
  // one state per zone in the panel (user, 2026-12-11); kept as the flags n / h / x: Reached is holding or closed through, Not closed through is not reached or holding
  fxZState = z => (z.h && z.x ? "r" : z.n && z.h ? "o" : z.n ? "n" : z.h ? "h" : z.x ? "x" : ""),
  fxZWord = z => (z.n && z.h && z.x ? "in any state" : z.h && z.x ? "reached" : z.n && z.h ? "not closed through" : z.n && z.x ? "not holding" : z.n ? "not reached" : z.h ? "holding" : "closed through"),
  fxZones = r => (r.zones || []).filter(z => FX_ZDEF[z.z] && (z.n || z.h || z.x)), // the zones with a state ticked
  fxHasPat = (r, k) => (k !== "r" && !!r.cont) || (k !== "c" && !!r.rev) || fxZones(r).some(z => (k ? FX_ZDEF[z.z].k === k : FX_ZDEF[z.z].k !== "f"));
// a row saved before zones (2026-12-11): at the FS / 100 (with Holding), S2 and an active fib become zones. A
// continuation "at the 61.8" was an option until 2026-12-10: one saved then is dropped
function fxRowUp(r) {
  if (Array.isArray(r.zones)) return r;
  const zones = [],
    { hold, ...rest } = r;
  if (r.cont === "fs" || r.cont === "100") zones.push({ z: r.cont, h: true, x: !hold });
  if (r.rev === "s2") zones.push({ z: "s1", h: true, x: true });
  if (fxFibPct(r)) zones.push({ z: "fib", h: true, x: true });
  return { ...rest, cont: r.cont === "valid" ? "valid" : "", rev: r.rev === "valid" ? "valid" : "", zones };
}
const fxEntry = fxBySetup(fxEntry1),
  fxStop = fxBySetup(fxStop1),
  fxTargets = fxBySetup(fxTargets1),
  fxOutcome = fxBySetup(fxOutcome1);
// one side of the Analysis. No direction picked (dir 0): both sides are read, the short one as the mirror of what is
// ticked (bearish where Bullish is ticked) (user, 2026-12-11)
const fxSide = (A, dir) => ({ dir, rows: A.dir || dir > 0 ? A.rows : A.rows.map(r => ({ ...r, ms: -(r.ms || 0), trend: -(r.trend || 0) })) });
function fxASet(f) {
  const a = fxA();
  f(a);
  // the entry and the stop go to the open setup, not to the strategy
  const S = fxSetups()[fxSetupI()];
  (S.entry = a.entry), (S.stop = a.stop), (S.target = a.target), delete a.entry, delete a.stop, delete a.target;
  if (!S.target) delete S.target;
  if (!S.entry) delete S.entry;
  if (!S.stop) delete S.stop;
  fxS.fxA = a;
  fxS.fxPer = null;
  fxView = null;
  labSave();
  fxM.draw();
}
const fxRow = tf => fxA().rows.find(r => r.tf === tf);
// a timeframe's fib level, filled in under Fib: in percent (0: not filled in), and as the engine takes it (61.8 then)
const fxFibPct = r => (v => (v > 0 && v < 100 ? v : 0))(r && r.fib === true ? 61.8 : +(r && r.fib) || 0),
  fxFibOf = tf => (fxFibPct(fxRow(tf)) || 61.8) / 100,
  fxFibName = tf => String(+(fxFibOf(tf) * 100).toFixed(2)),
  // what breaks a level in a timeframe's inner structure: [key, name, what it means]. The outer structure is always the first
  FX_IB = [
    ["cw", "Close past wick", "A candle closes past the wick of the high or low. The outer structure always goes by this"],
    ["cb", "Close past body", "A candle closes past the highest or lowest body. With Wick past wick also ticked, the level breaks once both have happened, on one candle or on different ones"],
    ["ww", "Wick past wick", "A wick goes past the wick of the high or low. With Close past body also ticked, the level breaks once both have happened, on one candle or on different ones"],
  ],
  fxIb = r => ["cb", "ww"].filter(k => r && r.ib && r.ib[k]).join("+") || "cw",
  fxIbName = r => fxIb(r).split("+").map(k => FX_IB.find(q => q[0] === k)[1].toLowerCase()).join(" and "),
  // the engine's options for a timeframe, and their name in a cache key
  // SoM leg (user, 2026-12-11): candles the leg up may take against the leg down: -1 one fewer, 0 the same, 1 one more
  fxSom = () => 0, // the SoM leg up: no more candles than the leg down. Its control was removed (user, 2026-12-12: "remove SOM"); a saved r.som is not read
 
  fxBack = r => (r && r.room ? Math.max(0, Math.round(+r.back) || 0) : 0),
  fxOpts = tf => ({ fib: fxFibOf(tf), innerBreaks: fxIb(fxRow(tf)), som: fxSom(fxRow(tf)), roomBack: fxBack(fxRow(tf)) }),
  fxOptKey = tf => `${fxFibOf(tf)}|${fxIb(fxRow(tf))}|${fxSom(fxRow(tf))}|${fxBack(fxRow(tf))}`;
const fxRowLook = r => Math.max(0, Math.round(+(r && r.look)) || 0); // candles back (0: all history)
// a timeframe's ticked options as tests on a candle's facts (the engine's snapshot at its close): [{ k, name, of, ok }].
// dir is the trade's side: a continuation is then a BM (short: BW), a reversal an IHS (HS), the room is above (below)
function fxRowTests(r, dir) {
  if (r.off) return []; // unticked in the panel: left out, its settings kept (user, 2026-12-11)
  const T = [],
    side = q => q.dir === dir && (q.inner ? !!r.inner : r.outer !== false),
    // of: what the option finds in a snapshot (a pattern option: the live patterns that fit); ok: it holds
    add = (k, name, of) => T.push({ k, name, of, ok: s => (x => (Array.isArray(x) ? x.length > 0 : !!x))(of(s)) });
  if (r.ms) add("ms", `MS ${r.ms > 0 ? "bullish" : "bearish"}`, s => s.ms === r.ms);
  if (r.trend) add("trend", `trend ${r.trend > 0 ? "bullish" : "bearish"}`, s => s.trend === r.trend);
  const zs = fxZones(r),
    word = { 1: ["BM", "IHS"], [-1]: ["BW", "HS"] }[dir],
    // a pattern option: asked for by its Valid tick or by a zone of it. Every zone of the pattern must be in a ticked
    // state on one and the same pattern; a touched zone only counts while the pattern is awake (no BOC touch since
    // without a new action). pred: one pattern fits. lax: it fits when a zone closed through is read as still holding,
    // for finding the pattern of a period that ended at the close of its touching candle
    pat = (k, key, plain, more, extra) => {
      const Z = zs.filter(z => FX_ZDEF[z.z].k === k),
        on = (z, q, D = FX_ZDEF[z.z]) => (st => !!z[st] && (st === "n" || q.awake))(!q[D.touch] ? "n" : q[D.hold] ? "h" : "x"),
        pred = q => q.k === k && side(q) && extra(q) && Z.every(z => on(z, q)),
        lax = q => pred(q) || pred({ ...q, ...Object.fromEntries(Z.map(z => [FX_ZDEF[z.z].hold, !!q[FX_ZDEF[z.z].touch]])) });
      if (!r[key] && !Z.length) return;
      add(key, (Z.length ? Z.map(z => `${word[k === "c" ? 0 : 1]} ${FX_ZDEF[z.z].name} ${fxZWord(z)}`).join(", ") : plain) + more, s => s.live.filter(pred));
      Object.assign(T[T.length - 1], { pred, zs: Z.map(z => FX_ZDEF[z.z]), lax: s => s.live.filter(lax) });
    };
  // Break leg (user, 2026-12-11, the old Invest Lab's "forms within"): the most candles the leg that makes the break may
  // take. A continuation: from L1 to the candle it appears. A reversal: from the head to the close past the neck
  // Pullback + break (user, 2026-12-12: "a max candles on leg 2 + 3, same for move to head + break of neckline"): the
  // most candles the legs may take together. A continuation: all three, from where leg 1 starts to the candle it
  // appears (user, 2026-12-12: "also count leg 1"; before that from H1). A reversal: from the
  // neckline down to the head and up to the close past the neck (csize / rsize)
  const legMax = k => Math.max(0, Math.round(+r[k]) || 0),
    legSay = (n, m, all) => (n ? `, break leg ≤ ${n}` : "") + (m ? `, ${all ? "all 3 legs" : "pullback + break"} ≤ ${m}` : ""),
    legOk = (q, a, b) => (!legMax(a) || q.leg <= legMax(a)) && (!legMax(b) || q.size <= legMax(b));
  pat("c", "cont", "continuation", legSay(legMax("cleg"), legMax("csize"), true), q => legOk(q, "cleg", "csize"));
  pat("r", "rev", "reversal", (r.conf ? ` ${r.conf}` : "") + legSay(legMax("rleg"), legMax("rsize")), q => (!r.conf || q.conf === r.conf) && legOk(q, "rleg", "rsize"));
  // the fib level as a zone: waiting = not reached; active = touched (holding, or closed through); done = gone
  const fz = zs.find(z => z.z === "fib");
  if (fz) {
    const fpred = f => !!f && f.dir === dir && (st => !!st && !!fz[st])(f.state === "waiting" ? "n" : f.state === "active" ? (f.x ? "x" : "h") : "");
    add("fib", `fib ${fxFibName(r.tf)} ${fxZWord(fz)}`, s => fpred(s.fib));
    T[T.length - 1].fpred = fpred;
  }
  if (r.room) add("room", "room", s => (c => !c || !c.tapped)(dir > 0 ? s.room.up : s.room.dn));
  return T;
}
const fxFilterOn = () =>
  fxSets().some(q => {
    fxAUse = q.a;
    try {
      return fxA().rows.some(r => fxRowTests(r, 1).length);
    } finally {
      fxAUse = null;
    }
  });
const fxEngAll = (d, tf) => ((d.eng ||= {})[`${tf}|${fxOptKey(tf)}`] ||= FxEngine.run(d.bars[tf], fxOpts(tf))); // one run over all history
// a timeframe's facts: the engine's snapshot at every candle's close. With a lookback every candle gets its own run from
// that many candles back (what a chart there shows with Start N candles back): done in slices so the page stays alive,
// null until it is ready (the Lab is drawn again then)
function fxFacts(d, tf, look) {
  const jobs = (d.facts ||= {}),
    opts = fxOpts(tf),
    key = `${tf}|${look}|${fxOptKey(tf)}`;
  if (jobs[key]) return jobs[key].done ? jobs[key].out : null;
  if (!look) return (jobs[key] = { out: fxEngAll(d, tf).bars, done: true }).out; // kept only once the engine has run
  const B = d.bars[tf],
    job = (jobs[key] = { out: [], done: false });
  const M = fxM;
  const work = first => {
    const now = fxM;
    if (now !== M) fxUse(M.key); // the other market is on screen: this slice still reads its own
    const t0 = performance.now();
    while (job.out.length < B.length && performance.now() - t0 < 40) {
      const i = job.out.length,
        e = FxEngine.create({ ...opts, from: i >= look ? 1 : 0 }); // one candle more than the lookback: the first one's previous close
      let snap;
      for (let j = Math.max(0, i - look); j <= i; j++) snap = e.step(B[j]);
      job.out.push(snap);
    }
    job.done = job.out.length === B.length;
    d.factsBusy = job.done ? "" : `${FX_TFN[tf][2]} ${Math.round((100 * job.out.length) / B.length)}%`;
    if (!job.done) {
      const el = document.getElementById("fxFacts");
      if (el) el.textContent = `Reading the lookback… ${d.factsBusy}`;
      setTimeout(work, 0);
    }
    if (now !== M) return void fxUse(now.key);
    if (job.done && !first && typeof tab !== "undefined" && tab === M.tab) {
      if (fxS.fxPer) fxView = null; // the periods are there now: the chart goes to the picked one
      M.draw();
    }
  };
  work(true);
  return job.done ? job.out : null;
}
// "Holds the furthest point of" a higher timeframe (r.far; user, 2026-12-11: the pattern that made the low, not one
// that forms later, higher up). The furthest point: of a pattern of that timeframe on the trade's side (any its row
// asks for, whatever its zones say), the lowest low since the highest high after its L1 (a reversal: after its head),
// read on this row's candles up to the one at hand; a short is the mirror. A pattern of this row holds it when that
// low's candle lies between its first candle (a continuation: where its first leg starts; a reversal: its first left
// shoulder) and the close that made it valid. A lower low later: it no longer holds it.
// -> the row's facts with only such patterns left in each candle's live list (null while a lookback is being read)
function fxRowFacts(d, A, r, dir) {
  const F = fxFacts(d, r.tf, fxRowLook(r)),
    rh = r.far && fxTfIdx(r.far) < fxTfIdx(r.tf) && fxHasPat(r) ? A.rows.find(q => q.tf === r.far && fxHasPat(q)) : null;
  if (!F || !rh) return F;
  const FH = fxFacts(d, rh.tf, fxRowLook(rh));
  if (!FH) return null;
  const key = JSON.stringify([r.tf, fxRowLook(r), fxOptKey(r.tf), rh.tf, fxRowLook(rh), fxOptKey(rh.tf), !!fxHasPat(rh, "c"), !!fxHasPat(rh, "r"), rh.outer !== false, !!rh.inner, dir]),
    C = (d.farF ||= new Map());
  if (C.has(key)) return C.get(key);
  if (C.size > 8) C.clear();
  const B = d.bars[r.tf],
    BH = d.bars[rh.tf],
    R = fxEngAll(d, r.tf),
    hi = b => (dir > 0 ? b.h : -b.l),
    lo = b => (dir > 0 ? b.l : -b.h),
    span = new Map([...R.conts.map(p => [fxPatIdOf(B, p), [B[p.sw.i].t, B[p.at].t]]), ...R.revs.map(p => [fxPatIdOf(B, p), [B[Math.min(p.head.i, ...p.zones.map(z => z.s))].t, B[p.at].t]])]),
    ST = new Map(), // per higher pattern: its top and the low since, up to candle j - 1
    askH = q => q.dir === dir && (q.inner ? !!rh.inner : rh.outer !== false) && fxHasPat(rh, q.k),
    out = F.map((snap, i) => {
      const kH = fxCnt(BH, B[i].end) - 1,
        lows = [];
      for (const q of kH >= 0 && FH[kH] ? FH[kH].live.filter(askH) : []) {
        const id = fxPatId(q);
        let st = ST.get(id);
        if (!st) ST.set(id, (st = { j: fxCnt(B, q.k === "c" ? q.tb : q.th), top: -Infinity, low: Infinity, lowT: null }));
        for (; st.j <= i; st.j++) {
          const b = B[st.j];
          if (hi(b) > st.top) (st.top = hi(b)), (st.low = Infinity), (st.lowT = null);
          else if (lo(b) < st.low) (st.low = lo(b)), (st.lowT = b.t);
        }
        if (st.lowT != null) lows.push(st.lowT);
      }
      const live = snap.live.filter(q => (q.k !== "c" && q.k !== "r") || q.dir !== dir || (sp => !!sp && lows.some(t => t >= sp[0] && t <= sp[1]))(span.get(fxPatId(q))));
      return live.length === snap.live.length ? snap : { ...snap, live };
    });
  C.set(key, out);
  return out;
}
// the times a span of each of two lists both hold (both sorted by their start; spans of one list can overlap, as each is
// one pattern's); what ended the one that ended first is what ended it
function fxCross(a, b) {
  const out = [];
  for (const x of a)
    for (const y of b) {
      if (y.from >= x.to) break;
      const from = Math.max(x.from, y.from),
        to = Math.min(x.to, y.to);
      if (from < to) out.push({ from, to, why: x.to <= y.to ? x.why : y.why, end: x.to <= y.to ? x.end : y.end, pats: [...x.pats, ...y.pats] });
    }
  return out.sort((p, q) => p.from - q.from);
}
// a pattern's name in a snapshot's live list and in a read's patterns: its candles' times, the same in every read
const fxPatId = q => (q.k === "c" ? `c${q.inner ? 1 : 0}:${q.ta}:${q.tb}` : `r${q.inner ? 1 : 0}:${q.th}`),
  fxPatIdOf = (B, p) => (p.head ? `r${p.inner ? 1 : 0}:${B[p.head.i].t}` : `c${p.inner ? 1 : 0}:${B[p.a.i].t}:${B[p.b.i].t}`);
// when, inside candle i of a row's timeframe, option t started or stopped holding (for pattern `id`, if it rests on one).
// A touch of a level counts from the close of the candle of the lowest timeframe that made it (user, 2026-12-11: a weekly FS hit is known the
// moment it happens, not at the week's close): FS / 100 / S2 hit, the fib level touched or its BOC touched, the room
// tapped. Anything decided by a close counts from candle i's own close.
function fxFlipAt(d, r, t, F, i, id, dir, want) {
  const B = d.bars[r.tf],
    L = d.bars[fxM.fine],
    a = F[i - 1],
    b = F[i],
    // the close of the lowest-timeframe candle in candle i that reached level p
    hit = (p, down) => {
      for (let j = fxCnt(L, B[i].t); j < L.length && L[j].end <= B[i].end; j++) if (down ? L[j].l <= p : L[j].h >= p) return L[j].end;
      return B[i].end;
    };
  if (r.tf === fxM.fine || !a) return B[i].end;
  if (t.pred) {
    // a zone touched in this candle: the option flipped at the touch if it differs between the candle before and the
    // moment after the touch (the zone holding); else at this candle's close (want: started true / stopped false)
    const x = a.live.find(q => fxPatId(q) === id),
      y = b.live.find(q => fxPatId(q) === id),
      nw = x && y ? t.zs.filter(z => !x[z.touch] && y[z.touch]) : [];
    if (!nw.length || t.pred(x) === want || t.pred({ ...y, ...Object.fromEntries(nw.map(z => [z.hold, true])) }) !== want) return B[i].end;
    const look = fxRowLook(r),
      R = look ? FxEngine.run(B.slice(0, i + 1), { ...fxOpts(r.tf), lookback: look }) : fxEngAll(d, r.tf),
      q = R.bars[i].live.find(q => fxPatId(q) === id),
      P = q && R[t.k === "rev" ? "revs" : "conts"][q.id];
    return P ? Math.max(...nw.map(z => hit(z.touch === "s2" ? P.zone : z.touch === "fs" ? P.fs : P.p100, P.dir > 0))) : B[i].end;
  }
  if (t.fpred) {
    const x = a.fib,
      y = b.fib;
    if (!x || !y || x.dir !== y.dir || x.p0 !== y.p0 || x.p100 !== y.p100) return B[i].end;
    if (x.state === "waiting" && y.state === "active") return t.fpred(x) !== want && t.fpred({ ...y, x: false }) === want ? hit(y.l618, y.dir > 0) : B[i].end;
    return x.state === "active" && y.state === "done" ? hit(y.boc, y.dir < 0) : B[i].end;
  }
  if (t.k === "room") {
    const x = dir > 0 ? a.room.up : a.room.dn,
      y = dir > 0 ? b.room.up : b.room.dn;
    if (x && y && x.at === y.at && x.p === y.p && !x.tapped && y.tapped) return hit(x.p, dir < 0);
  }
  return B[i].end;
}
// the times every ticked option holds, newest first: [{ key, from, to (Infinity = now), why (the option that ended it),
// pats }]; null while a lookback is still being read. A candle's facts count from its close to the next candle's close;
// what a touch decides counts from the touch (fxFlipAt).
// A period rests on one pattern per pattern option (user, 2026-12-11): a pattern replaced by the next one ends its
// period and the next one starts its own; two that fit at once are two periods. pats: [{ tf, k, id, name }]
function fxValid(d) {
  const S = fxSets(),
    memo = JSON.stringify(S.map(q => q.a));
  if (d.valid?.memo === memo) return d.valid.ps;
  let wait = false;
  const ps = [];
  // every setup's periods in one list; with more than one, a period carries its setup (set, and in its key)
  const seen = new Map();
  S.forEach((q, j) => {
    fxAUse = q.a;
    const V = fxVariants(fxA());
    V.forEach((va, n) => {
      fxAUse = va;
      try {
        const own = fxValid1(d);
        if (!own) wait = true;
        // a period of one choice out of several carries that choice (va: what it is drawn and explained by)
        else
          for (const p of own) {
            // two choices that rest on the same patterns from the same moment (a BM at its FS and at its 100): one
            // period, the one that lasts longest
            const id = `${j}|${p.key}`,
              old = seen.get(id);
            if (old && old.to >= p.to) continue;
            if (old) ps.splice(ps.indexOf(old), 1);
            ps.push({ ...p, ...(S.length > 1 ? { set: j } : {}), ...(V.length > 1 ? { va } : {}), key: `${S.length > 1 ? `${j}:` : ""}${V.length > 1 ? `v${n}:` : ""}${p.key}` });
            seen.set(id, ps[ps.length - 1]);
          }
      } finally {
        fxAUse = null;
      }
    });
  });
  if (wait) return null;
  ps.sort((a, b) => b.from - a.from);
  const out = fxFirstOnly(d, ps, S);
  d.valid = { memo, ps: out };
  return out;
}
// "First only" (user, 2026-12-12: "there is so many later patterns", the trade should be in quickly): a ticked row keeps,
// on each pattern of the highest timeframe, just the periods of the pattern that came first there. The count starts again
// when price goes deeper (user, the same day): a pattern that became valid after a low past the first one's low (short:
// a high past its high) is the new first; a first one kept before stays. A period without a pattern above that row stays
function fxFirstOnly(d, ps, S) {
  let out = ps;
  S.forEach((q, j) => {
    for (const r of q.a.rows || []) {
      if (!r.first || r.off) continue;
      const mine = p => p.pats.find(x => x.tf === r.tf),
        on = p => {
          const top = p.pats.filter(x => fxTfIdx(x.tf) < fxTfIdx(r.tf)).sort((a, b) => fxTfIdx(a.tf) - fxTfIdx(b.tf))[0];
          return top && mine(p) && (S.length < 2 || p.set === j) ? `${p.dir}|${top.id}` : null;
        };
      if (!out.some(on)) continue;
      const B = d.bars[r.tf],
        R = fxEngAll(d, r.tf),
        // a pattern's candles: from where it starts to the close that made it valid
        span = new Map([...R.conts.map(p => [fxPatIdOf(B, p), [p.sw.i, p.at]]), ...R.revs.map(p => [fxPatIdOf(B, p), [Math.min(p.head.i, ...p.zones.map(z => z.s)), p.at]])]),
        far = (dir, from, to) => {
          let m = -Infinity;
          for (let i = from; i <= to; i++) m = Math.max(m, dir > 0 ? -B[i].l : B[i].h);
          return m;
        },
        first = new Map(), // a setup on the higher timeframe -> the latest first one's { far, at }
        kept = new Set();
      for (const p of [...out].reverse()) {
        const k = on(p); // oldest first
        if (!k) continue;
        const id = `${k}|${mine(p).id}`,
          sp = span.get(mine(p).id),
          f = first.get(k);
        if (kept.has(id) || (f && !(sp && far(p.dir, f.at, sp[1]) > f.far))) continue;
        kept.add(id);
        first.set(k, sp ? { far: far(p.dir, sp[0], sp[1]), at: sp[1] } : { far: Infinity, at: 0 });
      }
      out = out.filter(p => {
        const k = on(p);
        return !k || kept.has(`${k}|${mine(p).id}`);
      });
    }
  });
  return out;
}
// "Any one is enough" (user, 2026-12-11: small variations per timeframe without a setup for each): a row with any set
// counts when one of its patterns / zones holds; Structure (ms, trend, room) is always asked. Read as one Analysis per
// choice: a row's alternatives are each of its zones, and a pattern ticked Valid that has no zone -> every combination
// of the rows' alternatives (at most 64)
const fxAlts = r => {
  const Z = fxZones(r),
    alt = [
      ...Z.map(z => ({ ...r, any: false, cont: "", rev: "", zones: [z] })),
      ...(r.cont && !Z.some(z => FX_ZDEF[z.z].k === "c") ? [{ ...r, any: false, rev: "", zones: [] }] : []),
      ...(r.rev && !Z.some(z => FX_ZDEF[z.z].k === "r") ? [{ ...r, any: false, cont: "", zones: [] }] : []),
    ];
  return r.any && !r.off && alt.length > 1 ? alt : [r];
};
function fxVariants(A) {
  let out = [[]];
  for (const r of A.rows) out = out.flatMap(c => fxAlts(r).map(q => [...c, q])).slice(0, 64);
  return out.map(rows => ({ dir: A.dir, rows }));
}
// one Analysis' periods (the one fxA() gives)
function fxValid1(d) {
  const A = fxA();
  let wait = false;
  const ps = [];
  for (const S of A.dir ? [fxSide(A, A.dir)] : [fxSide(A, 1), fxSide(A, -1)]) {
  let all = null;
  for (const r of S.rows) {
    const T = fxRowTests(r, S.dir);
    if (!T.length) continue; // a timeframe with nothing ticked is skipped
    const F = fxRowFacts(d, A, r, S.dir);
    if (!F) {
      wait = true;
      continue;
    }
    const B = d.bars[r.tf],
      sh = FX_TFN[r.tf][2],
      PT = T.filter(q => q.k === "cont" || q.k === "rev"),
      own = [],
      open = new Map(), // the spans running now, by their patterns
      // end: the option that ended it, and the pattern it was read on (fxEnd names the level and its price from it)
      shut = (key, i, why, to = B[i].end, t, id) => {
        const sp = open.get(key);
        (sp.to = to), (sp.why = why), (sp.end = { tf: r.tf, i, k: t ? t.k : "", name: t ? t.name : "", id: id ?? null }), open.delete(key);
      },
      has = (t, s, id) => t.of(s).some(q => fxPatId(q) === id);
    const ZT = T.some(t => (t.zs && t.zs.length) || t.fpred),
      // a zone touched in candle i holds until that candle's close decides. Candle i as it stood before its close:
      // every zone touched in it still holding (null: nothing was touched and closed through in it)
      before = (snap, i) => {
        if (!ZT || !i) return null;
        let any = false,
          fib = snap.fib;
        const live = snap.live.map(q => {
          const x = F[i - 1].live.find(p => fxPatId(p) === fxPatId(q)),
            o = {};
          if (x) for (const D of Object.values(FX_ZDEF)) if (D.touch && !x[D.touch] && q[D.touch] && !q[D.hold]) o[D.hold] = any = true;
          return { ...q, ...o };
        });
        const fa = F[i - 1].fib;
        if (fa && fib && fa.p0 === fib.p0 && fa.p100 === fib.p100 && fa.state === "waiting" && fib.state === "active" && fib.x) (fib = { ...fib, x: false }), (any = true);
        return any ? { ...snap, live, fib } : null;
      },
      setsOf = snap => {
        let sets = [[]];
        for (const t of PT) sets = sets.flatMap(c => t.of(snap).map(q => [...c, { tf: r.tf, k: q.k, id: fxPatId(q), name: `${sh} ${q.inner ? "inner" : "outer"} ${q.k === "c" ? (q.dir > 0 ? "BM" : "BW") : q.dir > 0 ? "IHS" : "HS"}`, test: t.name }]));
        return new Map(sets.map(c => [c.map(p => p.id).join("|"), c]));
      },
      start = (now, i) => {
        for (const [key, c] of now) {
          if (open.has(key)) continue;
          // from the moment the last option came to hold: one that already held at the candle before does not wait
          let from = i ? B[i].t : B[i].end;
          if (i)
            for (const t of T) {
              const pt = c.find(q => q.test === t.name);
              if (!(pt ? has(t, F[i - 1], pt.id) : t.ok(F[i - 1]))) from = Math.max(from, fxFlipAt(d, r, t, F, i, pt && pt.id, S.dir, true));
            }
          own.push({ from, to: Infinity, why: "", pats: c }), open.set(key, own.at(-1));
        }
      };
    F.forEach((snap, i) => {
      const pre = before(snap, i);
      if (pre && T.every(q => q.ok(pre))) start(setsOf(pre), i); // shut again below, at this candle's close
      const bad = T.filter(q => !q.ok(snap));
      if (bad.length)
        return void [...open].forEach(([key, sp]) => {
          const e = bad.map(q => [fxFlipAt(d, r, q, F, i, (sp.pats.find(p => p.test === q.name) || {}).id ?? null, S.dir, false), q]).sort((x, y) => x[0] - y[0])[0]; // the option that stopped holding first
          shut(key, i, `${sh} ${e[1].name}`, e[0], e[1], (sp.pats.find(p => p.test === e[1].name) || {}).id);
        });
      // one span per pattern an option rests on (a continuation and a reversal both ticked: per pair of them)
      const now = setsOf(snap);
      for (const [key, sp] of [...open])
        if (!now.has(key)) {
          const p = sp.pats.find(p => ![...now.values()].some(c => c.some(q => q.id === p.id))) || sp.pats[0],
            t = T.find(q => q.name === p.test);
          shut(key, i, `${sh} ${p.test}`, t ? fxFlipAt(d, r, t, F, i, p.id, S.dir, false) : undefined, t, p.id);
        }
      start(now, i);
    });
    // the candle still open (user, 2026-12-11): its wick in a zone not touched before makes that zone reached and
    // holding from the touch on; nothing else of it is read (it has not closed: no close through, no new structure)
    const run = d.open && d.open[r.tf],
      last = F.length - 1;
    if (run && ZT && last >= 0) {
      const L = d.bars[fxM.fine],
        at = [],
        hit = (p, down) => {
          for (let j = fxCnt(L, run.t); j < L.length; j++) if (down ? L[j].l <= p : L[j].h >= p) return L[j].end;
          return Math.max(run.t, (d.open[fxM.fine] || run).t); // only in the lowest timeframe's own open candle
        },
        live = F[last].live.map(q => {
          const o = {};
          for (const D of Object.values(FX_ZDEF)) {
            const p = D.touch && q.zp ? q.zp[D.touch] : null;
            if (p != null && !q[D.touch] && (q.dir > 0 ? run.l <= p : run.h >= p)) (o[D.touch] = o[D.hold] = true), at.push(hit(p, q.dir > 0));
          }
          return { ...q, ...o };
        });
      let fib = F[last].fib;
      if (fib && fib.state === "waiting" && (fib.dir > 0 ? run.l <= fib.l618 : run.h >= fib.l618)) at.push(hit(fib.l618, fib.dir > 0)), (fib = { ...fib, state: "active", x: false });
      if (at.length) {
        const snap = { ...F[last], live, fib },
          bad = T.filter(q => !q.ok(snap)),
          now = bad.length ? new Map() : setsOf(snap);
        for (const [key, sp] of [...open])
          if (!now.has(key)) {
            const p = bad.length ? null : sp.pats.find(p => ![...now.values()].some(c => c.some(q => q.id === p.id))) || sp.pats[0],
              t = bad[0] || T.find(q => q.name === p.test);
            (sp.to = Math.min(...at)), (sp.why = `${sh} ${t ? t.name : p.test}`), (sp.end = { tf: r.tf, i: last, k: t ? t.k : "", name: t ? t.name : p.test, id: p ? p.id : null, run: true }), open.delete(key);
          }
        for (const [key, c] of now) if (!open.has(key)) own.push({ from: Math.max(...at), to: Infinity, why: "", pats: c }), open.set(key, own.at(-1));
      }
    }
    own.splice(0, own.length, ...own.filter(q => q.from < q.to)); // touched in the last 4H candle of its week: no time left
    all = all ? fxCross(all, own) : own;
  }
  // with both sides, a period carries its own (dir, and in its key)
  ps.push(...(all || []).map(q => ({ ...q, dir: S.dir, key: [...(A.dir ? [] : [S.dir > 0 ? "L" : "S"]), q.from, ...q.pats.map(p => p.tf + p.id)].join("|") })));
  }
  if (wait) return null;
  ps.sort((a, b) => b.from - a.from);
  return ps;
}
// what ended a period (user, 2026-12-10: shown on the chart and in the list): { tf, s (in words), p (the level's price,
// null when the end has none: a structure that turned, a pattern that is over) }. Read off the facts of the candle that
// ended it and the one before. quick: no engine run of its own (a row with a lookback then keeps the option's name)
function fxEnd(d, w, quick) {
  const e = w.end;
  if (!e || w.to === Infinity) return null;
  if (e.run) return { tf: e.tf, s: `${FX_TFN[e.tf][2]} ${e.name}: no longer, in the open candle`, p: null };
  const was = fxAUse;
  if (w.va) fxAUse = w.va;
  else if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a; // a period of another setup: read by its own
  try {
    const A0 = fxA(),
      dir = w.dir || A0.dir || 1,
      r = fxSide(A0, dir).rows.find(q => q.tf === e.tf),
      sh = FX_TFN[e.tf][2],
      out = (s, p) => ({ tf: e.tf, s: `${sh} ${s}`, p: p != null && Number.isFinite(p) ? p : null });
    if (!r) return out(e.name);
    const B = d.bars[e.tf],
      look = fxRowLook(r),
      F = fxRowFacts(d, fxSide(A0, dir), r, dir),
      a = F && F[e.i - 1],
      b = F && F[e.i];
    if (!a || !b) return out(e.name);
    if (e.k === "room") {
      const c = dir > 0 ? b.room.up : b.room.dn;
      return c ? out(`room: ${c.inner ? "inner " : ""}${c.kind} tapped`, c.p) : out("room");
    }
    if (e.k === "fib") {
      const y = b.fib,
        nm = `fib ${fxFibName(e.tf)}`;
      if (y && y.state === "done") return out(`${nm}: BOC touched`, y.boc);
      if (y && y.state === "active") return out(`${nm} ${y.x ? "closed through" : "reached"}`, y.l618);
      return out(e.name);
    }
    if (look && quick) return out(e.name);
    const R = look ? FxEngine.run(B.slice(0, e.i + 1), { ...fxOpts(e.tf), lookback: look }) : fxEngAll(d, e.tf);
    if (e.k === "ms" || e.k === "trend") {
      const bos = R.bos.find(q => q.i === e.i);
      return e.k === "ms" && b.ms ? out(`MS turned ${b.ms > 0 ? "bullish" : "bearish"}`, bos && bos.lvl) : out(e.k === "ms" ? "MS lost" : "trend lost");
    }
    if (e.k !== "cont" && e.k !== "rev") return out(e.name);
    const x = a.live.find(q => fxPatId(q) === e.id),
      y = b.live.find(q => fxPatId(q) === e.id),
      lq = R.bars[y ? e.i : e.i - 1]?.live.find(q => fxPatId(q) === e.id),
      P = lq && R[e.k === "rev" ? "revs" : "conts"][lq.id];
    if (!P) return out(e.name);
    const nm = `${P.inner ? "inner " : ""}${P.kind}`;
    // gone from the live ones while the engine still has it: it no longer holds the furthest point (r.far)
    if (!y && r.far && (fxFacts(d, e.tf, look) || [])[e.i]?.live.some(q => fxPatId(q) === e.id)) return out(`${nm}: new ${dir > 0 ? "low" : "high"}`);
    // gone from the live ones: by the engine's own reason when it ended at this candle
    if (!y) {
      const why = P.end != null && P.end <= e.i ? P.why : "";
      return why === "done" ? out(`${nm} played out`, (P.h2 || P.top || {}).w) : why === "bos" ? out(`${nm} broken`, P.brk) : why === "invalid" ? out(`${nm} failed`, P.head && P.head.p) : out(`${nm} ${why === "expired" ? "expired" : "over"}`);
    }
    if (x && x.awake && !y.awake) return out(`${nm}: BOC touched`, P.boc);
    for (const z of fxZones(r)) {
      const D = FX_ZDEF[z.z];
      if (D.k !== y.k || !x) continue;
      const p = z.z === "s1" ? P.zone : z.z === "fs" ? P.fs : P.p100;
      if (!x[D.touch] && y[D.touch]) return out(`${nm} ${D.name} ${z.h && !y[D.hold] ? "closed through" : "reached"}`, p);
      if (x[D.hold] && !y[D.hold]) return out(`${nm} ${D.name} closed through`, p);
    }
    return out(e.name);
  } finally {
    fxAUse = was;
  }
}
const fxEndText = (d, w, quick) => (e => (e ? e.s : w.why || ""))(fxEnd(d, w, quick)); // in words only: the price is not the news (user, 2026-12-10)
// a period's entry, read off the Setup's Entry (user, 2026-12-10): null without one, else { type, lvl (a limit's price,
// null when the period has no such level), t and px (when and where it was in; null: not filled) }.
// Market: the open of the first candle of the lowest timeframe in the period. Limit: the first such candle in the period
// that reaches the level (a candle that opens past it: at its open). The candle whose touch ends the period counts, so a
// zone asked for as "not reached" fills as the period ends; one that started the period does not
function fxEntry1(d, w, win) {
  if (!win && fxAddUse && fxAddUse.key === w.key) return fxAddUse.e; // a scale-in being read: its own entry
  // an unticked setup takes no trade. The only setup has no tick: it is always on (one left unticked when the others
  // were removed gave a backtest without a single trade, user 2026-12-14)
  if (fxSetups().length > 1 && (fxSetups()[fxSetupUse ?? fxSetupI()] || {}).off) return null;
  const was = fxAUse;
  if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a; // a period of another setup: by its own
  try {
    const A = fxA(),
      e = A.entry;
    if (!e) return null;
    const memo = JSON.stringify(A),
      C = fxMemo(d, "ent", memo);
    if (!win && C.m.has(w.key)) return C.m.get(w.key);
    const L = d.bars[fxM.fine],
      dir = w.dir || A.dir || 1,
      out = { type: e.type, lvl: null, t: null, px: null },
      // the potential asked for (A.min): from this fill to the level, in % of it. No such level here: not taken
      // the stop has to sit at least this far from the fill (user, 2026-12-12: a stop closer than 10% marked the small patterns that lose): A.minRisk, in %
      take = (t, px) => (k => (k && (out[k] = true), !k))(fxTakeAt(d, w, A, dir, t, px));
    if (!win) C.m.set(w.key, out);
    let j = fxCnt(L, w.from);
    if (win) while (L[j] && L[j].t <= win.after) j++; // win (a scale-in): only candles after .after and before .before
    if (e.type === "market") {
      if (L[j] && L[j].t < w.to && (!win || L[j].t < win.before)) take(L[j].t, L[j].o) && ((out.t = L[j].t), (out.px = L[j].o));
      return out;
    }
    const ln = fxLine(d, w, A, e),
      p0 = ln && fxLevel(d, w, A, ln);
    if (p0 == null || !Number.isFinite(p0)) return out;
    const p = fxLimitAt(e, p0, dir, L); // the order's own price: the level, its buffer, rounded
    out.lvl = p;
    for (; L[j] && L[j].end <= w.to && (!win || L[j].t < win.before); j++)
      if (dir > 0 ? L[j].l <= p : L[j].h >= p) {
        const px = dir > 0 ? Math.min(p, L[j].o) : Math.max(p, L[j].o);
        take(L[j].t, px) && ((out.t = L[j].t), (out.px = px)); // too little potential, or the stop too close: the order is not taken
        break;
      }
    return out;
  } finally {
    fxAUse = was;
  }
}
// an order filled at px at t (null: not filled yet), by the setup's minimums: "" taken | "tight" (the stop closer than
// A.minRisk) | "low" (less potential than A.min asks, or no such level here)
function fxTakeAt(d, w, A, dir, t, px) {
  if (A.minRisk && !(sp => sp != null && (1 - sp / px) * dir * 100 >= A.minRisk)(fxStop1(d, w))) return "tight";
  return !A.min || A.min.every(m => (lv => lv != null && (lv / px - 1) * dir * 100 >= m.v)(fxExitPx(d, w, A, { k: m.k }, dir, px, null, { at: t }))) ? "" : "low";
}
/* What stands against a period valid now, for a Screener (user, 2026-12-13: "room is filled up with a new candle, or
   not enough room / too little potential. really mark that"). The period itself is left as it is: the candle still
   open is not read for room (fxValid1), so the Backtest does not move.
   The candle still open counts here (user, 2026-12-13: "make sure the current candle counts"): for the room, on the
   room's timeframe and on the lowest one; for the order (fxEntryNow1). For the stop of a trade that is in: only a stop on touch (user, same day).
   room: the candle still open on a timeframe with Room ticked reached its room level (the CS, or the pullback's BOC).
   low / tight: the order was reached and not taken; or, not reached yet, the limit itself has less potential than the
   setup's minimum (its stop closer than its minimum); or, filled, less than the minimum is left from the price now (to a room level: the one that stands now).
   stop: the trade is in, its stop is on touch and was reached since.
   -> [{ k: "room" | "low" | "tight" | "stop", text }] */
function fxMarks(d, w) {
  const out = [],
    was = fxAUse,
    f = p => labFmt(p, fxM.digits(d.bars[fxM.fine]));
  if (w.va) fxAUse = w.va;
  else if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a;
  try {
    const A = fxA(),
      dir = w.dir || A.dir || 1;
    for (const r of fxSide(A, dir).rows) {
      // the timeframe's own running candle and the lowest one's (a monthly feed behind the weekly one, or no running
      // candle yet right after a new period started)
      const run = r.room && d.open ? [d.open[r.tf], d.open[fxM.fine]].filter(Boolean) : [],
        F = run.length && fxRowFacts(d, A, r, dir),
        s = F && F[F.length - 1],
        c = s && (dir > 0 ? s.room.up : s.room.dn);
      if (c && !c.tapped && run.some(b => (dir > 0 ? b.h >= c.p : b.l <= c.p))) out.push({ k: "room", text: `Room tapped: ${FX_TFN[r.tf][2]} ${c.kind === "BOC" ? "BOC" : "CS"} ${f(c.p)}` });
    }
  } finally {
    fxAUse = was;
  }
  const m = fxMarkPot(d, w);
  if (m) out.push(m);
  return out;
}
// a period's entry as it stands now, for a Screener: fxEntry1's (closed candles, as the Backtest), and an order still
// waiting that the candle still open reached counts as filled in it (now: true), by the same minimums. A period that
// started in that same candle: counted too (the price is there)
function fxEntryNow1(d, w) {
  const e = fxEntry1(d, w),
    run = d.open && d.open[fxM.fine];
  if (!e || e.t != null || e.low || e.tight || !run || run.end <= w.from || w.to !== Infinity) return e;
  const was = fxAUse;
  if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a;
  try {
    const A = fxA(),
      dir = w.dir || A.dir || 1,
      px = e.type === "market" ? run.o : e.lvl != null && (dir > 0 ? run.l <= e.lvl : run.h >= e.lvl) ? (dir > 0 ? Math.min(e.lvl, run.o) : Math.max(e.lvl, run.o)) : null;
    if (px == null) return e;
    const k = fxTakeAt(d, w, A, dir, run.t, px);
    return k ? { ...e, [k]: true } : { ...e, t: run.t, px, now: true };
  } finally {
    fxAUse = was;
  }
}
const fxEntryNow = fxBySetup(fxEntryNow1);
const fxMarkPot = fxBySetup((d, w) => {
  const e = fxEntryNow1(d, w);
  if (!e) return null;
  if (e.t == null && e.tight) return { k: "tight", text: "Not taken: stop too close" };
  if (e.t == null && e.low) return { k: "low", text: "Not taken: too little potential" };
  const was = fxAUse;
  if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a;
  try {
    const A = fxA(),
      dir = w.dir || A.dir || 1,
      L = d.bars[fxM.fine],
      px = e.t != null ? ((d.open && d.open[fxM.fine]) || L[L.length - 1]).c : e.lvl; // filled: from the price now
    if (px == null) return null;
    // in, a stop on touch, and reached since (the fill's own candle and the one still open count). A stop on a close:
    // not read, the candle still open has not closed
    const sp = e.t != null && A.stop && A.stop.hit !== "close" ? fxStop1(d, w) : null;
    if (sp != null && [...L.slice(fxCnt(L, e.t)), d.open && d.open[fxM.fine]].some(b => b && b.t >= e.t && (dir > 0 ? b.l <= sp : b.h >= sp))) return { k: "stop", text: `Stop reached: ${labFmt(sp, fxM.digits(L))}` };
    if (e.t == null && fxTakeAt(d, w, A, dir, null, px) === "tight") return { k: "tight", text: "Stop too close" };
    for (const m of A.min || []) {
      // filled, to the room level: the one that stands now (the minimum's own is the period's first)
      const [tf, pt] = m.k.split("|"),
        F = e.t != null && pt === "cs" ? fxFacts(d, tf, fxRowLook(A.rows.find(r => r.tf === tf))) : null,
        cs = F && F.length ? (dir > 0 ? F[F.length - 1].room.up : F[F.length - 1].room.dn) : null,
        lv = cs ? cs.p : fxExitPx(d, w, A, { k: m.k }, dir, px, null, { at: e.t }),
        pot = lv == null ? null : (lv / px - 1) * dir * 100;
      if (pot == null || pot < m.v) return { k: "low", text: `${e.t != null ? "Potential left" : "Too little potential"}: ${pot == null ? "no level" : `${pot.toFixed(1)}%`} (min ${m.v}%)` };
    }
    return null;
  } finally {
    fxAUse = was;
  }
});
// a period's stop (user, 2026-12-11: as the limit entry, mirrored): its level, rounded, the buffer beyond it (a long:
// below). null without one, or when the period has no such level. Not read against the candles yet
function fxStop1(d, w) {
  const was = fxAUse;
  if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a;
  try {
    const A = fxA();
    if (!A.stop) return null;
    const memo = JSON.stringify(A),
      C = fxMemo(d, "stp", memo);
    if (!C.m.has(w.key)) C.m.set(w.key, (p0 => (p0 == null || !Number.isFinite(p0) ? null : fxLimitAt(A.stop, p0, -(w.dir || A.dir || 1), d.bars[fxM.fine], true)))((ln => ln && fxLevel(d, w, A, ln, true))(fxLine(d, w, A, A.stop))));
    return C.m.get(w.key);
  } finally {
    fxAUse = was;
  }
}
// the levels an exit can sit at, per timeframe: [key, name (%p: the pattern asked for there), "p" = needs a pattern].
// The pattern's own BOC and fib extensions (the engine's, of the pattern the period rests on), the structure's BOC, and
// the room level on the trade's side (the CS, or the pullback's BOC when nearer), as it stands when the period starts
const FX_TGTLV = [
    ["fc27", "−27 FC", "p", "The −27 of the pattern's fib"],
    ["fc68", "−68 FC", "p", "The −68 of the pattern's fib"],
    ["pboc", "%p BOC", "p", "The pattern's own BOC"],
    ["boc", "BOC", "", "The BOC of the market structure"],
    ["cs", "CS", "", "The nearest counter structure (or pullback BOC) on the trade's side, as it stands when the period starts"],
  ],
  fxTgtLv = r => FX_TGTLV.filter(q => !q[2] || fxHasPat(r));
function fxTgtPx(d, w, A, tf, pt, dir, info) {
  const row = fxWhy(d, w).find(q => q.tf === tf),
    r = A.rows.find(q => q.tf === tf);
  if (!row || !r) return null;
  // the structure's BOC, in a period that rests on a continuation of this timeframe: that pattern's own BOC (user,
  // 2026-12-14: "they should be the same"). The structure sets its BOC a candle later, at the first candle against
  // the new low, so its snapshot at the period's start still held the BOC of the leg before
  const p = row.items.flatMap(it => it.conts || [])[0] || row.items.flatMap(it => it.revs || [])[0],
    pc = row.items.flatMap(it => it.conts || [])[0],
    sn = pt === "boc" || pt === "cs" ? (fxFacts(d, tf, fxRowLook(r)) || [])[row.k] : null,
    v = pt === "pboc" ? p && p.boc : pt === "fc27" ? p && p.fib && p.fib.fc27 : pt === "fc68" ? p && p.fib && p.fib.fc68 : pt === "boc" ? (pc && Number.isFinite(pc.boc) ? pc.boc : sn && sn.boc) : sn && sn.room && ((dir > 0 ? sn.room.up : sn.room.dn) || {}).p;
  const run = d.open && d.open[tf],
    B = d.bars[tf],
    L = d.bars[fxM.fine],
    at = info && info.at != null ? info.at : null,
    fc = pt === "fc27" ? 0.27 : pt === "fc68" ? 0.68 : 0,
    far = (m, b) => (m == null ? (p.dir > 0 ? b.h : b.l) : p.dir > 0 ? Math.max(m, b.h) : Math.min(m, b.l)),
    // the furthest point of the leg as it stood when the candle at t started: whole candles first, then the lowest
    // timeframe's inside the one t falls in
    hiAt = t => {
      let p0 = null,
        j = p.b.i;
      for (; j < B.length && B[j].end <= t; j++) p0 = far(p0, B[j]);
      const from = j < B.length ? B[j].t : run ? run.t : Infinity;
      for (let k = fxCnt(L, from); k < L.length && L[k].t < t; k++) if (L[k].t >= from) p0 = far(p0, L[k]);
      return p0;
    };
  // the target stays fixed to the moment of the trade (user, 2026-12-11): filled before the candle that fixed the
  // continuation's new high had closed, the fib is measured from the high up to the fill, not from a later, higher one
  if (fc && p && p.b && p.fib && at != null && p.fib.at != null && B[p.fib.at] && at < B[p.fib.at].end && !fxRowLook(r)) {
    const p0 = hiAt(at);
    if (p0 != null) return p0 + fc * (p0 - p.p100);
  }
  if (v != null && Number.isFinite(v)) return v;
  // a continuation whose new high is not fixed yet (no closed candle against it since the break), while the candle
  // still open runs against it: the fib from the high so far. Fixed at the moment of the trade (user, 2026-12-11: "target
  // stays fixed to the moment of the trade"): the high up to the entry's candle (info.at); not filled yet: the high up
  // to now, provisional
  if (!fc || !p || !p.b || p.fib || p.state !== "run" || fxRowLook(r) || !run || !B.length) return null;
  if (at == null && (run.c - B[B.length - 1].c) * p.dir >= 0) return null;
  const p0 = at == null ? far(hiAt(Infinity), run) : hiAt(at);
  if (p0 == null) return null;
  if (info && at == null) info.prov = true;
  return p0 + fc * (p0 - p.p100);
}
// where an exit or the break even sits (x: { k, v }): a distance from the entry p (% of it, or a multiple of the risk
// to the stop sp), or a level
function fxExitPx(d, w, A, x, dir, p, sp, info) {
  return x.k === "pct" ? (p != null ? p * (1 + (dir * x.v) / 100) : null) : x.k === "r" ? (p != null && sp != null && (p - sp) * dir > 0 ? p + x.v * (p - sp) : null) : fxTgtPx(d, w, A, ...x.k.split("|"), dir, info);
}
// a period's exits with a share set, as set: [{ k, f (the share, 0..1), px (null: no such level here) }]; null: none
function fxTargets1(d, w) {
  const was = fxAUse;
  if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a;
  try {
    const A = fxA();
    if (!A.target) return null;
    const memo = JSON.stringify(A),
      C = fxAddUse ? { m: new Map() } : fxMemo(d, "tgt", memo); // a scale-in: by its own entry, kept by fxAdds
    if (C.m.has(w.key)) return C.m.get(w.key);
    const dir = w.dir || A.dir || 1,
      e = fxEntry(d, w),
      p = e && (e.px ?? e.lvl),
      sp = fxStop(d, w),
      out = A.target.exits
        .filter(x => +x.sh > 0)
        .map(x => {
          const info = { at: e && e.t != null ? e.t : null },
            px = fxExitPx(d, w, A, x, dir, p, sp, info);
          return { k: x.k, f: x.sh / 100, px: px == null ? null : +px.toFixed(10), ...(info.prov ? { prov: true } : {}) }; // prov: from the open candle
        });
    C.m.set(w.key, out);
    return out;
  } finally {
    fxAUse = was;
  }
}
// How a filled period's trade went (user, 2026-12-11), read candle by candle on the lowest timeframe from the entry's
// to the last one, past the period's end: the trade lives on.
// The stop in force starts as the stop loss. Touch (stop.hit): a wick that reaches it takes what is left, out at the
// stop, or at the open when it gaps past; it goes before anything else in its candle, and the entry's own candle counts
// (the order inside a candle is not known). Close past: a candle of stop.hitTf that closes beyond it, out at that
// close; it goes after everything else in its candle.
// The exits on the winning side of the fill sell nearest first, each its share of the position (the last no more than
// what is left), at the level, or at the open on a gap. They, and the two triggers below, count from the entry's candle
// for a market order, from the next one for a limit (the fill came on the way down).
// Break even (stop.be, one level or more): price reaching the nearest one moves the stop to the entry.
// Trailing (stop.trK: at once, or once price reaches it): at each close the stop steps to the structural low of
// stop.trTf while that structure is on the trade's side (a long: the low under the last confirmed higher high; its
// wick or body, the buffer beyond it), when that low is new since the entry, past the stop in force and not past the
// close. Never back.
// -> { out: "target" all sold at exits | "stop" stopped, nothing sold | "part" some sold, the rest stopped | "open",
//      why (what stopped it: "stop" | "be" | "trail"), sold: [{ t, px, f }], rest (the share still open), t, px (the
//      last sale), pct (the result so far in % of the entry, over the whole position), r (the same in risk; null without
//      a stop on the losing side), steps: [{ t, px, why }] (the stop in force, as it moved) }
// null: no fill, or neither a stop nor an exit
function fxOutcome1(d, w) {
  const e = fxEntry(d, w);
  if (!e || e.t == null) return null;
  const sp = fxStop(d, w);
  const was = fxAUse;
  if (w.set != null && fxSets()[w.set]) fxAUse = fxSets()[w.set].a;
  try {
    const A = fxA(),
      memo = JSON.stringify(A),
      C = fxAddUse ? { m: new Map() } : fxMemo(d, "res", memo);
    if (C.m.has(w.key)) return C.m.get(w.key);
    const dir = w.dir || A.dir || 1,
      S = A.stop || {},
      T = (fxTargets(d, w) || []).filter(x => x.px != null && (x.px - e.px) * dir > 0).sort((a, b) => (a.px - b.px) * dir);
    if (sp == null && !T.length) return C.m.set(w.key, null), null;
    const L = d.bars[fxM.fine],
      // what triggers the stop in force: the stop loss, the stop at break even and the trailing stop have a rule each
      isClose = () => (why === "trail" ? S.trHit : why === "be" ? S.beHit : S.hit) === "close",
      hitBars = () => d.bars[why === "trail" ? S.trHitTf : why === "be" ? S.beHitTf : S.hitTf],
      risk = sp != null ? (e.px - sp) * dir : 0,
      P = px => (((px - e.px) * dir) / e.px) * 100,
      past = (a, b) => (a - b) * dir > 0, // a is further along the trade's side than b
      reach = (b, p) => (dir > 0 ? b.h >= p : b.l <= p),
      amt = k => (k ? fxExitPx(d, w, A, { k: S[k + "K"], v: S[k + "V"] }, dir, e.px, sp) : null),
      bx = (P => (P.length ? (dir > 0 ? Math.min(...P) : Math.max(...P)) : null))((S.be || []).map(x => fxExitPx(d, w, A, x, dir, e.px, sp)).filter(p => p != null && (p - e.px) * dir > 0)), // several levels: the first one reached, the nearest past the entry
      tx = S.trK && S.trK !== "entry" ? amt("tr") : null,
      TB = S.trK ? d.bars[S.trTf] : null,
      TF = TB ? fxFacts(d, S.trTf, 0) : null,
      base = sn => (sn && sn.ms === dir ? (S.trAt === "body" ? sn.baseB : sn.base) : NaN),
      jE = fxCnt(L, e.t),
      j0 = jE + (e.type === "limit" ? 1 : 0),
      base0 = TF ? base(TF[fxCnt(TB, L[jE].end) - 1]) : NaN,
      sold = [],
      gone = new Set(),
      steps = sp != null ? [{ t: e.t, px: sp, why: "stop" }] : [];
    let rest = 1,
      pct = 0,
      cur = sp,
      why = "stop",
      beOn = false,
      trOn = S.trK === "entry",
      end = null;
    const move = (t, p, k) => ((cur = p), (why = k), steps.push({ t, px: p, why: k }));
    for (let j = jE; L[j] && !end && rest > 1e-9; j++) {
      const b = L[j];
      if (!isClose() && cur != null && (dir > 0 ? b.l <= cur : b.h >= cur)) {
        end = { t: b.t, px: j === jE ? cur : dir > 0 ? Math.min(cur, b.o) : Math.max(cur, b.o) };
        break;
      }
      if (j >= j0) {
        T.forEach((x, n) => {
          if (gone.has(n) || rest <= 1e-9 || !reach(b, x.px)) return;
          const px = dir > 0 ? Math.max(x.px, b.o) : Math.min(x.px, b.o),
            f = Math.min(x.f, rest);
          gone.add(n), sold.push({ t: b.t, px, f }), (rest -= f), (pct += f * P(px));
        });
        if (rest <= 1e-9) break;
        if (!beOn && bx != null && past(bx, e.px) && reach(b, bx)) (beOn = true), (cur == null || past(e.px, cur)) && move(b.t, e.px, "be");
        if (!trOn && tx != null && past(tx, e.px) && reach(b, tx)) trOn = true;
      }
      if (trOn && TF) {
        const v = base(TF[fxCnt(TB, b.end) - 1]);
        if (Number.isFinite(v) && v !== base0) {
          const p = +(v - dir * fxAmt(S.trBuf || 0, S.trBufU, v, L)).toFixed(10);
          if ((cur == null || past(p, cur)) && past(b.c, p)) move(b.t, p, "trail");
        }
      }
      const HT = isClose() ? hitBars() : null;
      if (cur != null && HT) {
        const c = HT[fxCnt(HT, b.end) - 1];
        if (c && c.end > (L[j - 1] ? L[j - 1].end : -Infinity) && c.end <= b.end && (dir > 0 ? c.c < cur : c.c > cur)) end = { t: b.t, px: c.c };
      }
    }
    let out = "open",
      t = null,
      px = null;
    if (rest <= 1e-9) (out = "target"), (rest = 0), ({ t, px } = sold.at(-1));
    else if (end) (out = sold.length ? "part" : "stop"), (pct += rest * P(end.px)), (rest = 0), ({ t, px } = end);
    const run = out === "open" ? pct + rest * P(L.at(-1).c) : pct, // an open trade: what is sold plus the rest at the last close (user, 2026-12-11: "add running percentage")
      res = { out, why: end ? why : null, t, px, sold, rest, pct, r: risk > 0 ? ((pct / 100) * e.px) / risk : null, run, runR: risk > 0 ? ((run / 100) * e.px) / risk : null, steps };
    C.m.set(w.key, res);
    return res;
  } finally {
    fxAUse = was;
  }
}
// the price of a key level (e: { tf, pt, at }) in a period, read off the pattern the period rests on. stop: for a stop
function fxLevel(d, w, A, e, stop) {
  {
    const row = fxWhy(d, w).find(q => q.tf === e.tf),
      r = A.rows.find(q => q.tf === e.tf);
    if (!row || !r || !fxKeyLv(r).some(q => q[0] === e.pt)) return null;
    const c = row.items.flatMap(it => it.conts || [])[0],
      v = row.items.flatMap(it => it.revs || [])[0],
      fib = (row.items.find(it => it.fib) || {}).fib,
      F = e.pt === "boc" ? fxFacts(d, e.tf, fxRowLook(r)) : null,
      // a level's body or its wick (user, 2026-12-10; e.at): FS = H1's highest body / its wick; 100 = L1's lowest body / its
      // wick; S1 = the zone's body edge / its wick (an IC: its top wick); head = its body / its wick. The neckline, fib and
      // BOC have one price
      wk = e.at === "wick",
      // an IC shoulder (its zone is the IC's body): the wick is the IC's top wick, its high (user, 2026-12-11, for the
      // entry only: the zone itself stays the body; a stop takes the IC's low). The IC is the shoulder's candle or the
      // one after it
      icW = z => (b => (b ? (v.dir > 0 !== !!stop ? b.h : b.l) : z.edge))([d.bars[e.tf][z.s], d.bars[e.tf][z.s + 1]].find(b => b && b.c === z.edge)),
      // the shoulder zone as it stood when the period began: a zone the pattern only got later (zones[].at) is not known
      // yet (YUM 2026-10-12: a limit at a zone made three weeks after it)
      zNow = v && (v.zones.filter(z => z.at <= row.k).at(-1) || v.zones[0]),
      zone = v && (!zNow ? v.zone : !wk ? zNow.edge : zNow.ic ? icW(zNow) : zNow.wick),
      fsP = c && (wk ? c.a.w : c.fs),
      p0 = { fs: fsP, 100: c && (wk ? c.b.w : c.p100), start: c && (wk ? c.sw.w : c.sw.p), s1: zone, head: v && (wk ? v.head.w : v.head.p), neck: v && v.neck, fib: fib && fib.l618, boc: F && F[row.k] && F[row.k].boc, "fs+s1": c ? fsP : zone, "100+head": c ? (wk ? c.b.w : c.p100) : v && (wk ? v.head.w : v.head.p) }[e.pt];
    return p0;
  }
}
// the engine's whole read (patterns too) at candle k of a timeframe, with that row's lookback: as fxFacts reads it
function fxReadAt(d, tf, k, look) {
  if (!look) return fxEngAll(d, tf);
  const key = `${tf}|${look}|${k}|${fxOptKey(tf)}`;
  if (Object.keys((d.readAt ||= {})).length > 12) d.readAt = {};
  return (d.readAt[key] ||= FxEngine.run(d.bars[tf].slice(0, k + 1), { ...fxOpts(tf), lookback: look }));
}
// the patterns a pattern option (t) rests on over candles k..ke of a row's timeframe: every one that fits at some candle
// there, oldest first. With a lookback every candle has its own read: one is taken every half lookback, and the later
// read's view of a pattern is the one kept
function fxOver(d, r, t, k, ke, list, ids) {
  const look = fxRowLook(r),
    B = d.bars[r.tf],
    out = new Map(),
    keyOf = p => (list === "conts" ? `${p.inner}|${p.a.i}|${p.b.i}` : `${p.inner}|${p.head.i}|${p.head.p}`),
    take = (R, a, z) => {
      for (let i = a; i <= z; i++) for (const q of (t.lax || t.of)(R.bars[i])) out.set(keyOf(R[list][q.id]), R[list][q.id]);
    };
  if (!look) take(fxEngAll(d, r.tf), k, ke);
  else {
    const step = Math.max(1, look >> 1, Math.ceil((ke - k) / 40)),
      ends = [];
    for (let e = ke; e > k; e -= step) ends.push(e);
    ends.push(k);
    ends.reverse().forEach((e, n) => take(e === k ? fxReadAt(d, r.tf, k, look) : FxEngine.run(B.slice(0, e + 1), { ...fxOpts(r.tf), lookback: look }), n ? ends[n - 1] + 1 : k, e));
  }
  // none fits at a close: the period rests on a touch in the candle still open -> its own patterns as they stand
  if (!out.size && ids && ids.length) {
    const R = fxReadAt(d, r.tf, ke, look);
    for (const q of R.bars[ke]?.live || []) if (q.k === (list === "conts" ? "c" : "r") && ids.includes(fxPatId(q))) out.set(keyOf(R[list][q.id]), R[list][q.id]);
  }
  return [...out.values()].sort((a, b) => a.at - b.at);
}
// what a period rests on: per added timeframe, every ticked option with the thing that makes it hold. Structure, fib and
// room: as they stand at the last candle closed when the period starts (k). Patterns: every one the option rests on from
// there to the period's last candle (ke) -> [{ tf, k, ke, items: [{ name, text, conts, revs, cs, fib }] }]
function fxWhy(d, w) {
  const was = fxAUse;
  if (w.va) fxAUse = w.va; // its own choice of an "any one is enough" timeframe
  try {
    return fxWhy1(d, w);
  } finally {
    fxAUse = was;
  }
}
function fxWhy1(d, w) {
  const A0 = fxA(),
    A = fxSide(A0, w.dir || A0.dir || 1), // the period's own side
    memo = w.key + JSON.stringify([A0.dir, A0.rows]); // not the setup: every setup reads the same patterns
  if (d.why?.memo === memo) return d.why.rows;
  const rows = [];
  for (const r of [...A.rows].sort((a, b) => fxTfIdx(a.tf) - fxTfIdx(b.tf))) {
    const T = fxRowTests(r, A.dir);
    if (!T.length) continue;
    const B = d.bars[r.tf],
      F = fxRowFacts(d, A, r, A.dir),
      ids = (w.pats || []).filter(p => p.tf === r.tf).map(p => p.id),
      // every option holds at candle i, the pattern ones for the period's own pattern
      holds = i => !!F && !!F[i] && T.every(t => (t.k === "cont" || t.k === "rev" ? (t.lax || t.of)(F[i]).some(q => ids.includes(fxPatId(q))) : t.ok(F[i]))),
      k0 = Math.max(0, fxCnt(B, w.from) - 1),
      k = !holds(k0) && holds(k0 + 1) ? k0 + 1 : k0, // a period that starts at a touch rests on the candle still forming
      e0 = Math.max(k, w.to === Infinity ? B.length - 1 : fxCnt(B, w.to) - 2),
      ke = holds(e0 + 1) && B[e0 + 1].end < w.to ? e0 + 1 : e0, // the last candle the period still holds at
      // the period's own pattern of this timeframe
      mine = (list, kd) => (ids => (ids.length ? list.filter(p => ids.includes(fxPatIdOf(B, p))) : list))((w.pats || []).filter(p => p.tf === r.tf && p.k === kd).map(p => p.id)),
      R = fxReadAt(d, r.tf, k, fxRowLook(r)),
      s = R.bars[k],
      f = v => labFmt(v, fxM.digits(B)),
      day = i => labDate(B[i].t),
      // per option: label (what it is), text (one plain line, no prices: the chart has the levels), notes (short facts
      // under it), full (everything with its prices, for the hover)
      LABEL = { ms: "Market structure", trend: "Trend", cont: "Continuation", rev: "Reversal", fib: "Fib", room: "Room" },
      side = v => (v > 0 ? "Bullish" : "Bearish"),
      io = p => (p.inner ? "Inner" : "Outer"),
      items = T.map(t => {
        const it = { name: t.name, label: LABEL[t.k], text: "", notes: [], full: "" };
        if (t.k === "ms") {
          const b = R.bos.findLast(q => q.i <= k);
          it.text = side(r.ms) + (b ? ` since ${day(b.i)}` : "");
          it.full = b ? `BOS of ${day(b.i)} at ${f(b.lvl)}` : "";
        } else if (t.k === "trend") (it.text = side(r.trend)), it.notes.push(`two ${r.trend > 0 ? "HHs" : "LLs"} in a row`);
        else if (t.k === "cont") {
          it.conts = mine(fxOver(d, r, t, k, ke, "conts", ids), "c");
          const c = it.conts[0];
          it.text = it.conts.map(c => `${io(c)} ${c.kind}`).join(", ") + (c ? `, valid since ${day(c.at)}` : "");
          for (const c of it.conts) {
            if (c.zoneAt != null && c.zoneAt <= ke) it.notes.push(`FS hit ${day(c.zoneAt)}`);
            if (c.t100 != null && c.t100 <= ke) it.notes.push(`100 hit ${day(c.t100)}`);
          }
          it.full = it.conts.map(c => `${io(c)} ${c.kind}: FS ${f(c.fs)}, 100 ${f(c.p100)}`).join(" | ");
        } else if (t.k === "rev") {
          it.revs = mine(fxOver(d, r, t, k, ke, "revs", ids), "r");
          const v = it.revs[0];
          it.text = it.revs.map(v => `${io(v)} ${v.kind} by ${v.conf}`).join(", ") + (v ? `, head on ${day(v.head.i)}` : "");
          for (const v of it.revs) {
            const n = v.zones.filter(z => z.at <= ke).length;
            if (n > 1) it.notes.push(`${n} left shoulders`);
            if (v.rs != null && v.rs <= ke) it.notes.push(`S2 hit ${day(v.rs)}`);
          }
          it.full = it.revs.map(v => `${io(v)} ${v.kind}: head ${f(v.head.p)}, neck ${f(v.neck)}, S1 ${v.zones.filter(z => z.at <= ke).map(z => `${f(z.edge)} to ${f(z.wick)}`).join(" and ")}`).join(" | ");
        } else if (t.k === "fib") {
          it.fib = s.fib || {};
          it.fibAt = k; // the candle that touched the level: back to where this fib became active
          while (it.fibAt > 0 && (q => q && q.state === "active" && q.p0 === s.fib.p0 && q.p100 === s.fib.p100)(R.bars[it.fibAt - 1].fib)) it.fibAt--;
          it.text = s.fib && s.fib.state === "waiting" ? `${fxFibName(r.tf)} not reached` : `${fxFibName(r.tf)} hit ${day(it.fibAt)}`;
          it.full = `${fxFibName(r.tf)} at ${f(s.fib.l618)}, 0 at ${f(s.fib.p0)}, 100 at ${f(s.fib.p100)}, −27 FC at ${f(s.fib.fc27)}`;
        } else if (t.k === "room") {
          it.cs = A.dir > 0 ? s.room.up : s.room.dn;
          it.text = it.cs ? "Free" : `Nothing ${A.dir > 0 ? "above" : "below"}`;
          // the stretch this room has been free: back to where this CS became the nearest untapped one, on to its tap
          const free = i => !!F && !!F[i] && (c => !!c && c.at === it.cs.at && c.p === it.cs.p && !c.tapped)(A.dir > 0 ? F[i].room.up : F[i].room.dn);
          if (it.cs && free(k)) {
            it.free = [k, k];
            while (free(it.free[0] - 1)) it.free[0]--;
            while (free(it.free[1] + 1)) it.free[1]++;
          }
          // the pattern the CS is, for the drawing
          if (it.cs) it.csP = [...R.conts, ...R.revs].find(x => x.dir === -A.dir && x.at === it.cs.at && !!x.inner === !!it.cs.inner && (x.zones ? x.zone : x.fs) === it.cs.p);
          if (it.cs) it.notes.push(`nearest ${A.dir > 0 ? "above" : "below"}: ${it.cs.inner ? "inner " : ""}${it.cs.kind}, not tapped`), (it.full = `${it.cs.inner ? "Inner " : ""}${it.cs.kind} at ${f(it.cs.p)}`);
        }
        // all of each pattern, as candles: from its first leg or left shoulder to its end. One still there in the
        // period's last read: as long as the later candles' facts still have it
        const till = p => {
          if (p.end != null) return p.end;
          const id = fxPatIdOf(B, p);
          let i = ke;
          while (F && F[i + 1] && F[i + 1].live.some(q => fxPatId(q) === id)) i++;
          return Math.min(B.length - 1, i + 1);
        };
        it.spans = [...(it.conts || []).map(c => [c.sw.i, till(c)]), ...(it.revs || []).map(v => [Math.min(v.head.i, ...v.zones.map(z => z.s)), till(v)]), ...(it.free ? [it.free] : [])];
        return it;
      });
    rows.push({ tf: r.tf, k, ke, items, z: new Set(fxZones(r).map(z => z.z)) });
  }
  d.why = { memo, rows };
  return rows;
}
// where a period's levels were hit, up to its last candle, as candles of the chart's timeframe:
// [{ j, p (the level), c (colour), s (name), high (the level is of a timeframe above the chart's) }]
// A picked period's drawings are coloured by timeframe, not by direction (user, 2026-12-11, as on their own charts:
// weekly blue, daily white, 4H gray). Each timeframe has its own fixed colour, set in its market (cols). What is
// against the trade (the room's CS) is red. The Engine view keeps blue / red by direction
const FX_WIN = "#2e7d32"; // a trade's profit side, as a position tool draws it
const FX_AGAINST = "#c62828",
  fxTfCol = (why, tf) => (fxM.cols && fxM.cols[tf]) || "#1f4fd8";
// only the levels of the zones a timeframe's row asks for (row.z) are drawn in a picked period (user, 2026-12-11: less
// on the chart). A pattern with no zone added: its shape and its name
function fxWhyHits(d, why, tf) {
  const bars = d.bars[tf],
    out = [];
  for (const row of why) {
    if (fxTfIdx(row.tf) > fxTfIdx(tf)) continue;
    const T2 = d.bars[row.tf],
      high = row.tf !== tf,
      nm = FX_TFN[row.tf][high && !fxM.short ? 1 : 2], // a market with short names: "6M", never "6 Month"
      // i: the candle of the row's timeframe that hit level p, coming down to it (down) or up to it
      add = (i, p, down, dir, s) => {
        if (i == null || i > row.ke) return;
        let j = high ? fxCnt(bars, T2[i].t) : i;
        if (high) for (let q = j; q < bars.length && bars[q].end <= T2[i].end; q++) if (down ? bars[q].l <= p : bars[q].h >= p) { j = q; break; } // prettier-ignore
        out.push({ j, p, c: fxTfCol(why, row.tf), s: `${nm} ${s} hit`, high });
      };
    const Z = row.z;
    for (const it of row.items) {
      for (const c of it.conts || []) Z.has("fs") && add(c.zoneAt, c.fs, c.dir > 0, c.dir, `${c.kind} FS`), Z.has("100") && add(c.t100, c.p100, c.dir > 0, c.dir, `${c.kind} 100`);
      for (const v of it.revs || []) Z.has("s1") && add(v.rs, v.zone, v.dir > 0, v.dir, `${v.kind} S1`);
      // every touch of a BOC that put its pattern to sleep
      for (const c of [...(it.conts || []), ...(it.revs || [])]) for (const i of c.bocAt || []) add(i, c.boc, c.dir < 0, c.dir, `${c.kind} BOC`);
      if (it.fib) add(it.fibAt, it.fib.l618, it.fib.dir > 0, it.fib.dir, `fib ${fxFibName(row.tf)}`);
    }
  }
  return out;
}
// a picked period's drawing: only what its options rest on (fxWhy), of this chart's timeframe and the ones above it
// (a lower one's patterns are a few candles wide here: its own chart shows them).
// - a level of a timeframe above the chart's: a heavy line across the chart to its right edge, named there in full
//   ("Weekly BW FS"), as a higher timeframe's level is marked on a trading chart (user, 2026-12-10)
// - a level of the chart's own timeframe: to the period's end, named there in one column, a thin line tying a name
//   that had to move to its level; the pattern's legs are drawn too
// - a ring on the candle that hit a level (fxWhyHits), named for a higher timeframe's
// A continuation's legs after its pullback, read off the candles up to candle E (for a BM; a BW is the mirror): the 3rd, up
// to H2 (the high at the first down candle after it became valid); the 4th, the pullback from there, provisional until a
// close above H2; the 5th, the move up after it
function fxLegs(B, c, E) {
  const d = c.dir,
    hi = b => (d > 0 ? b.h : b.l),
    lo = b => (d > 0 ? b.l : b.h),
    ext = (a, z, f, s) => {
      let k = a;
      for (let j = a + 1; j <= z; j++) if (s * (f(B[j]) - f(B[k])) > 0) k = j;
      return { i: k, w: f(B[k]) };
    };
  E = Math.min(E, B.length - 1);
  if (E <= c.at) return [];
  let j = c.at + 1;
  while (j <= E && !(d * (B[j].c - B[j - 1].c) < 0)) j++;
  const p3 = ext(c.b.i, Math.min(j, E), hi, d);
  if (j > E) return [p3]; // H2 is not fixed yet
  let k = j + 1;
  while (k <= E && !(d * (B[k].c - p3.w) > 0)) k++;
  const p4 = ext(j, Math.min(k, E), lo, -d),
    p5 = p4.i < E ? ext(p4.i + 1, E, hi, d) : null;
  return p5 ? [p3, p4, p5] : [p3, p4];
}
function fxWhySvg(d, why, w, { tf, bars, len, X, y, dx, px }) {
  const f = px(11),
    { W, R, T, H, Bm } = fxPlot,
    zEnd = Math.min(W - R, Math.max(X(fxCnt(bars, w.from)) + dx / 2, w.to === Infinity ? X(len - 1) + dx / 2 : X(fxCnt(bars, w.to)) - dx / 2)), // at least the candle it falls in, as the band
    tags = [],
    text = (x, yy, s, c, anchor = "start", size = f) => `<text x="${x}" y="${yy}" text-anchor="${anchor}" style="font-size:${size}px;font-weight:600;paint-order:stroke" stroke="#9c9c9c" stroke-width="${px(3)}" fill="${c}">${s}</text>`;
  let under = "",
    over = "";
  for (const row of why) {
    if (fxTfIdx(row.tf) > fxTfIdx(tf)) continue;
    const T2 = d.bars[row.tf],
      at = i => X(fxCnt(bars, T2[i].t)), // a candle of the row's timeframe on this chart
      own = row.tf === tf,
      xEnd = own ? zEnd : W - R,
      tag = (yy, s, c) => (tags.push({ y0: yy, y: own ? yy : yy - f * 0.75, s, c, own }), ""), // a higher one's name sits on its line
      tag0 = tag,
      K = fxTfCol(why, row.tf),
      Z = row.z,
      line = (x0, yy, c, wd, dash) => `<path d="M${Math.min(x0, xEnd - dx)},${yy}H${xEnd}" stroke="${c}" stroke-width="${own ? wd : wd + 1}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;
    for (const it of row.items) {
      // the CS is drawn as the pattern it is (user, 2026-12-11), named on its level only
      const csNm = it.cs ? (it.cs.kind === "BOC" ? "room: BOC" : `CS: ${it.cs.inner ? "inner " : ""}${it.cs.kind}`) : "";
      for (const c of [...(it.conts || []), ...(it.csP && !it.csP.zones ? [it.csP] : [])]) {
        const isCs = c === it.csP;
        // a pattern that ended inside the period is drawn to its own end, its name at the end of its FS line; one still
        // there at the period's end runs to that end and is named in the column
        const k = isCs ? FX_AGAINST : K,
          xa = at(c.a.i) - dx / 2,
          nm = `${c.inner ? "inner " : ""}${c.kind}`,
          zf = true, // a ticked pattern always shows its zones, a criterion or not (user, 2026-12-10)
          z1 = true,
          gone = !isCs && c.end != null && c.end <= row.ke + 1,
          xe = gone ? Math.min(xEnd, at(c.end) + dx / 2) : xEnd,
          line = (x0, yy, cl, wd, dash) => `<path d="M${Math.min(x0, xe - dx)},${yy}H${xe}" stroke="${cl}" stroke-width="${own ? wd : wd + 1}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`,
          tag = (yy, s, cl) => (isCs ? (/ FS$/.test(s) ? tag0(yy, csNm, cl) : "") : gone ? "" : tag0(yy, s, cl));
        under += `<rect x="${xa}" y="${Math.min(y(c.fs), y(c.p100))}" width="${Math.max(0, xe - xa)}" height="${Math.abs(y(c.p100) - y(c.fs))}" fill="${k}" fill-opacity=".12"/>`;
        if (own) {
          // legs 1 to 3 only: the pullback after H2 was drawn dashed as a provisional 4th leg, which read as part of
          // the pattern (user, 2026-12-10)
          const lg = fxLegs(bars, c, gone ? c.end : row.ke + (w.to === Infinity ? 0 : 1)),
            pts = q => q.map(p => `${X(p.i)},${y(p.w)}`).join("L");
          under += `<path d="M${pts([c.sw, c.a, c.b, ...lg.slice(0, 1)])}" fill="none" stroke="${k}" stroke-width="2"/>`;
          // its points, named on their candles (user, 2026-12-10: clearer, but simple)
          if (!isCs) over += text(X(c.a.i), y(c.a.w) + (c.dir > 0 ? -px(6) : f + px(4)), "H1", k, "middle") + text(X(c.b.i), y(c.b.w) + (c.dir > 0 ? f + px(4) : -px(6)), "L1", k, "middle");
        }
        if (zf) over += line(xa, y(c.fs), k, 2) + tag(y(c.fs), `${nm} FS`, k);
        if (z1) over += line(at(c.b.i) - dx / 2, y(c.p100), k, 1.5, "5 3") + tag(y(c.p100), `${nm} 100`, k);
        // the BOC (user, 2026-12-11): a touch of it after the zone puts the pattern to sleep
        if (!isCs && c.c && c.boc != null && isFinite(c.boc)) over += line(at(c.c.i), y(c.boc), k, 1.5) + tag(y(c.boc), `${nm} BOC`, k);
        // no zone of it added: the name alone. One that ended inside the period: its name where it ends
        if (!isCs && gone) over += text(xe + px(3), y(zf || !z1 ? c.fs : c.p100) + f * 0.35, nm, k, "start", f * 0.9);
        else if (!zf && !z1) over += tag0(y(c.fs), nm, k);
      }
      for (const v of [...(it.revs || []), ...(it.csP && it.csP.zones ? [it.csP] : [])]) {
        const isCs = v === it.csP;
        const k = isCs ? FX_AGAINST : K,
          up = v.dir > 0,
          hx = at(v.head.i),
          nm = `${v.inner ? "inner " : ""}${v.kind}`,
          zs = true,
          gone = !isCs && v.end != null && v.end <= row.ke + 1,
          xe = gone ? Math.min(xEnd, at(v.end) + dx / 2) : xEnd,
          line = (x0, yy, cl, wd, dash) => `<path d="M${Math.min(x0, xe - dx)},${yy}H${xe}" stroke="${cl}" stroke-width="${own ? wd : wd + 1}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`,
          tag = (yy, s, cl) => (isCs ? (/ S1/.test(s) && yy === y(v.zone) + (own ? 0 : f * 0.75) ? tag0(yy, csNm, cl) : "") : gone ? (/ neck/.test(s) ? text(xe + px(3), yy + f * 0.35, nm, cl, "start", f * 0.9) : "") : tag0(yy, s, cl));
        under += v.zones.filter(z => zs && z.at <= row.ke && (!isCs || z.edge === v.zone)).map((z, j) => (zx => `<rect x="${zx}" y="${Math.min(y(z.edge), y(z.wick))}" width="${Math.max(0, xe - zx)}" height="${Math.max(1, Math.abs(y(z.wick) - y(z.edge)))}" fill="${k}" fill-opacity=".2" stroke="${k}" stroke-opacity=".6"/>${tag(y(z.edge) + (own ? 0 : f * 0.75), `${nm} S1${j ? ` (${j + 1})` : ""}`, k)}`)(at(z.s) - dx / 2)).join("");
        over += `<path d="M${hx - dx},${y(v.head.p)}H${hx + dx * (own ? 1 : 2)}" stroke="${k}" stroke-width="2.5"/>${text(hx, y(v.head.p) + (up ? f + px(4) : -px(6)), "head", k, "middle")}` + line(at(v.neckI) - dx / 2, y(v.neck), k, 1.5, "5 3") + tag(y(v.neck), `${nm} neck`, k);
        if (!isCs && v.rs != null && v.rs <= row.ke && v.boc != null && isFinite(v.boc)) over += line(at(v.top.i), y(v.boc), k, 1.5) + tag(y(v.boc), `${nm} BOC`, k);
        // its points, named on their candles: every left shoulder, the head (above), S2 (below)
        if (own && !isCs) over += v.zones.filter(z => z.at <= row.ke).map(z => text(at(z.s), y(up ? T2[z.s].l : T2[z.s].h) + (up ? f + px(4) : -px(6)), "S1", k, "middle")).join("");
        if (own && v.rs != null && v.rs <= row.ke) over += text(at(v.rs), y(up ? T2[v.rs].l : T2[v.rs].h) + (up ? f + px(8) : -px(10)), "S2", k, "middle");
      }
      if (it.cs && !it.csP) over += line(at(it.cs.at) - dx / 2, y(it.cs.p), FX_AGAINST, 1.5, "2 3") + tag(y(it.cs.p), csNm, FX_AGAINST);
      // the fib level; its target (the −27 FC) only with Targets on
      if (it.fib) for (const [q, l] of [["l618", fxFibName(row.tf)], ...(fxS.fxTargets ? [["fc27", "−27 FC"]] : [])]) if (it.fib[q] != null) over += line(X(fxCnt(bars, w.from)) - dx * 12, y(it.fib[q]), K, 1.5, "5 3") + tag(y(it.fib[q]), `fib ${l}`, K);
    }
  }
  // where the levels were hit: a ring on the candle, at the level
  const end = fxEnd(d, w);
  if (end) {
    const j = Math.min(len - 1, fxCnt(bars, w.to - 1)),
      yy = (v => (v > T + f && v < H - Bm - f ? v : y(bars[j].c)))(end.p == null ? NaN : y(end.p)), // a level off the chart: at the candle's close
      a = px(5),
      left = X(j) + px(10) + fxEndText(d, w).length * f * 0.62 > W - R;
    over += `<path d="M${X(j) - a},${yy - a}l${2 * a},${2 * a}m0,${-2 * a}l${-2 * a},${2 * a}" fill="none" stroke="#fff" stroke-width="${px(5)}" stroke-linecap="round"/><path d="M${X(j) - a},${yy - a}l${2 * a},${2 * a}m0,${-2 * a}l${-2 * a},${2 * a}" fill="none" stroke="#111" stroke-width="${px(2.5)}" stroke-linecap="round"><title>Ended here: ${esc(fxEndText(d, w))}</title></path>` + text(X(j) + (left ? -px(10) : px(10)), yy + f * 0.35, esc(fxEndText(d, w)), "#111", left ? "end" : "start");
  }
  const ent = fxEntry(d, w);
  if (ent && (ent.t != null || ent.lvl != null)) {
    const up = (w.dir || fxA().dir || 1) > 0,
      xa = X(fxCnt(bars, w.from)) - dx / 2,
      a = px(6);
    if (ent.type === "limit") over += `<path d="M${xa},${y(ent.lvl)}H${zEnd}" stroke="#111" stroke-width="${px(1.5)}" stroke-dasharray="${px(2)} ${px(3)}"/>` + (ent.t == null ? text(xa + px(3), y(ent.lvl) - px(4), "limit, not filled", "#111") : "");
    if (ent.t != null) {
      const j = fxCnt(bars, ent.t),
        yy = y(ent.px),
        s = up ? 1 : -1;
      over += `<path d="M${X(j)},${yy}l${-a},${s * a * 1.6}h${2 * a}z" fill="#111" stroke="#fff" stroke-width="${px(1.5)}"><title>Entry: ${fxWhen(ent.t)} at ${labFmt(ent.px, fxM.digits(bars))}</title></path>` + text(X(j), yy + s * (a * 1.6 + f) + (up ? 0 : f * 0.7), "entry", "#111", "middle");
    }
  }
  for (const t of fxAdds(d, w)) {
    const s = (w.dir || fxA().dir || 1) > 0 ? 1 : -1,
      a = px(5),
      xx = X(fxCnt(bars, t.e.t)),
      yy = y(t.e.px);
    over += `<path d="M${xx},${yy}l${-a},${s * a * 1.6}h${2 * a}z" fill="#fff" stroke="#111" stroke-width="${px(1.5)}"><title>Scale in (${esc(fxSetupName(t.j))}): ${fxWhen(t.e.t)} at ${labFmt(t.e.px, fxM.digits(bars))}</title></path>` + text(xx, yy + s * (a * 1.6 + f) + (s > 0 ? 0 : f * 0.7), "scale in", "#111", "middle");
  }
  const stop = fxStop(d, w);
  if (stop != null) {
    const xa = X(fxCnt(bars, w.from)) - dx / 2;
    over += `<path d="M${xa},${y(stop)}H${zEnd}" stroke="${FX_AGAINST}" stroke-width="${px(1.5)}" stroke-dasharray="${px(2)} ${px(3)}"><title>Stop: ${labFmt(stop, fxM.digits(bars))}</title></path>` + text(xa + px(3), y(stop) + f + px(1), "stop", FX_AGAINST);
  }
  // the trade as a position tool draws it (user, 2026-12-11: "clearly display the loss zone", "like a long position"):
  // red from the fill to the stop, green from it to the target, the entry line between; from the entry's candle to the
  // one that ended the trade, or to the chart's edge while it is open
  const dirS = w.dir || fxA().dir || 1,
    tgts = (fxTargets(d, w) || []).filter(x => x.px != null && (!ent || ent.t == null || (x.px - ent.px) * dirS > 0)),
    sh = x => `${+(x.f * 100).toFixed(1)}%`;
  for (const x of tgts) over += `<path d="M${X(fxCnt(bars, w.from)) - dx / 2},${y(x.px)}H${zEnd}" stroke="${FX_WIN}" stroke-width="${px(1.5)}" stroke-dasharray="${px(2)} ${px(3)}"><title>Exit: sell ${sh(x)} at ${labFmt(x.px, fxM.digits(bars))}${x.prov ? " (provisional: from the candle still open)" : ""}</title></path>`;
  if (ent && ent.t != null && (stop != null || tgts.length)) {
    const res = fxOutcome(d, w),
      done = res && res.t != null && !res.rest,
      x0 = X(fxCnt(bars, ent.t)),
      x1 = Math.max(x0 + dx, done ? Math.min(W - R, X(fxCnt(bars, res.t))) : W - R),
      dg = fxM.digits(bars),
      risk = stop != null ? Math.abs(ent.px - stop) : 0,
      far = tgts.length ? tgts.reduce((m, x) => ((x.px - m.px) * dirS > 0 ? x : m)) : null,
      lbl = (p, name, more) => `${name} ${labFmt(Math.abs(ent.px - p), dg)} (${((Math.abs(ent.px - p) / ent.px) * 100).toFixed(1)}%${more ? `, ${more}` : ""})`,
      box = (p, k, s2) => `<rect x="${x0}" y="${Math.min(y(ent.px), y(p))}" width="${x1 - x0}" height="${Math.max(px(2), Math.abs(y(ent.px) - y(p)))}" fill="${k}" fill-opacity="0.28"><title>${s2}</title></rect>`,
      dot = (t, p, k, s2, title) => `<circle cx="${X(fxCnt(bars, t))}" cy="${y(p)}" r="${px(5)}" fill="${k}" stroke="#fff" stroke-width="${px(1.5)}"><title>${title}: ${fxWhen(t)} at ${labFmt(p, dg)}</title></circle>` + text(X(fxCnt(bars, t)) + px(9), y(p) + f * 0.35, s2, k);
    if (stop != null) over += box(stop, FX_AGAINST, lbl(stop, "Stop")) + text((x0 + x1) / 2, y(stop) + (y(stop) > y(ent.px) ? -px(4) : f), lbl(stop, "Stop"), FX_AGAINST, "middle");
    if (far) over += box(far.px, FX_WIN, lbl(far.px, "Target"));
    // each exit: a line across the green, its share and distance under it
    for (const x of tgts) over += (x === far ? "" : `<path d="M${x0},${y(x.px)}H${x1}" stroke="${FX_WIN}" stroke-width="${px(1)}"/>`) + text((x0 + x1) / 2, y(x.px) + (y(x.px) < y(ent.px) ? f : -px(4)), lbl(x.px, `Sell ${sh(x)}${x.prov ? " (provisional)" : ""}`, risk > 0 && !fxInPct() ? `${+(Math.abs(x.px - ent.px) / risk).toFixed(2)}R` : ""), FX_WIN, "middle");
    over += `<path d="M${x0},${y(ent.px)}H${x1}" stroke="#111" stroke-width="${px(1.5)}"/>`;
    for (const q of (res && res.sold) || []) over += dot(q.t, q.px, FX_WIN, `sold ${+(q.f * 100).toFixed(1)}%`, `Sold ${+(q.f * 100).toFixed(1)}%`);
    if (res && (res.out === "stop" || res.out === "part")) over += dot(res.t, res.px, res.why === "stop" ? FX_AGAINST : "#111", res.why === "be" ? "break even" : res.why === "trail" ? "trailing stop" : "stopped", res.why === "be" ? "Out at break even" : res.why === "trail" ? "Out on the trailing stop" : "Stopped");
    // the stop in force once it has moved: a stepped red line from each move to the next
    if (res && res.steps.length > 1) over += `<path d="${res.steps.map((q, n) => `${n ? "H" : "M"}${X(fxCnt(bars, q.t))}${n ? "V" : ","}${y(q.px)}`).join("")}H${x1}" fill="none" stroke="${FX_AGAINST}" stroke-width="${px(1.5)}"><title>The stop in force: ${res.steps.map(q => `${fxWhen(q.t)} ${labFmt(q.px, dg)}${q.why === "be" ? " (break even)" : q.why === "trail" ? " (trailing)" : ""}`).join(", ")}</title></path>`;
  }
  for (const h of fxWhyHits(d, why, tf)) over += `<circle cx="${X(h.j)}" cy="${y(h.p)}" r="${px(h.high ? 6 : 4)}" fill="${h.c === "#fff" ? "#6b6b6b" : "#fff"}" stroke="${h.c}" stroke-width="${h.high ? 2.5 : 1.5}"><title>${esc(h.s)}: ${fxWhen(bars[h.j].t)}</title></circle>`;
  // the names. Own levels: one column right of the period (a period that runs to the chart's edge: inside it).
  // Higher ones: at the chart's right edge. Top to bottom, spread where they would overlap
  const wdOf = q => q.s.length * (q.own ? f : f * 1.1) * 0.62,
    mine = tags.filter(q => q.own),
    high = tags.filter(q => !q.own),
    wd = Math.max(0, ...mine.map(wdOf)),
    tx = Math.min(zEnd + px(14), W - R - px(4) - wd),
    spread = list => {
      const gap = f * 1.3,
        lo = T + f,
        hi = H - Bm - px(4);
      list.sort((a, b) => a.y - b.y);
      list.forEach((q, n) => (q.y = Math.max(lo, q.y, n ? list[n - 1].y + gap : -Infinity)));
      for (let n = list.length - 1; n >= 0; n--) list[n].y = Math.min(list[n].y, n === list.length - 1 ? hi : list[n + 1].y - gap);
    };
  if (tx + wd > W - R - px(4) - Math.max(0, ...high.map(wdOf))) spread(tags);
  else spread(mine), spread(high);
  for (const q of mine) over += `${tx > zEnd ? `<path d="M${zEnd},${q.y0}L${tx - px(3)},${q.y}" stroke="${q.c}" stroke-opacity=".6"/>` : ""}${text(tx, q.y + f * 0.35, q.s, q.c)}`;
  for (const q of high) over += text(W - R - px(4), q.y + f * 0.35, q.s, q.c, "end", f * 1.1);
  return { under, over };
}
const fxWhen = t => (t === Infinity ? "now" : Number.isFinite(t) ? new Date(t + (fxM.days ? 432e5 : 0)).toISOString().slice(0, fxM.days ? 10 : 16).replace("T", " ") : "–"); // a market of days: the date only (half a day on: an exchange's midnight can be the evening before in UTC)
const fxCnt = (B, t) => {
  // candles closed at t
  let lo = 0,
    hi = B.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (B[m].end <= t) lo = m + 1;
    else hi = m;
  }
  return lo;
};
// History's chart, drawn and handled like the Invest Lab's (invPlot): grey paper, blue / red candles by the previous
// close, scroll to zoom, drag to move, drag the prices to stretch, double-click to fit
const FX_SPAN = { W: 156, D: 200, H4: 240, M: 120, "3M": 80, "6M": 60, "12M": 40 }; // candles in view at the start
// log price scale: a market that has it (stocks over decades), unless switched off. A price in scale units, and back
const fxLog = () => !!fxM.log && fxS.fxLog !== false,
  fxSc = p => (fxLog() ? Math.log(Math.max(p, 1e-9)) : p),
  fxPr = u => (fxLog() ? Math.exp(u) : u);
const fxTfNow = d => (d.bars[fxS.fxTf] ? fxS.fxTf : (fxM.open || FX_TF[1][0])); // the market's opening one when none is picked
// the engine's whole read drawn over History's chart, as it stood at the last candle in view (drag the chart back to
// replay). Only without an Analysis, and switched on by hand; with one the chart draws fxWhySvg. Only the patterns live then; "Ended" adds the ones that ended,
// whole, which fills the chart fast. The lookback is the one of this timeframe in Analysis
const FX_ENG = [["hl", "Highs / lows"], ["cont", "Continuations"], ["rev", "Reversals"], ["fib", "Fib"], ["room", "Room"], ["inner", "Inner"], ["past", "Ended"]];
const fxEng = () => ({ on: false, hl: true, cont: true, rev: true, fib: false, room: true, inner: false, past: false, ...(fxS.fxEng || {}) });
const fxEngLook = tf => fxRowLook(fxRow(tf));
// the engine's read at candle k. With a lookback: as a chart at k shows it with Start N candles back (a run per k, the
// last one kept); without: the one run over all history serves every k
function fxEngRun(d, tf, k) {
  const look = fxEngLook(tf),
    key = `${tf}|${look}|${k}|${fxOptKey(tf)}`;
  if (!look) return fxEngAll(d, tf);
  if (d.engAt?.key !== key) d.engAt = { key, r: FxEngine.run(d.bars[tf].slice(0, k + 1), { ...fxOpts(tf), lookback: look }) };
  return d.engAt.r;
}
function fxEngSvg(d, tf, { bars, len, s0, n, X, y, dx, px, dg, at }) {
  const S = fxEng(),
    e0 = s0 + n - 1,
    kl = at ?? Math.min(e0, len - 1),
    r = fxEngRun(d, tf, kl),
    look = fxEngLook(tf),
    f = px(10),
    col = dir => (dir > 0 ? "#1f4fd8" : "#c62828"), // bullish blue, bearish red
    L = i => X(i) - dx / 2,
    Rt = i => X(i) + dx / 2,
    txt = (x, yy, s, c, anchor = "start") => `<text x="${x}" y="${yy}" text-anchor="${anchor}" style="font-size:${f}px" fill="${c}">${s}</text>`,
    // a mark beyond a candle's wick, on the pattern's far side (under a low for a bullish one)
    liveAt = q => q.at <= kl && (q.end == null || q.end > kl), // live at the last candle in view
    upTo = a => (S.past ? a : a.filter(i => i <= kl)),
    dot = (i, dir, c) => `<circle cx="${X(i)}" cy="${dir > 0 ? y(bars[i].l) + px(5) : y(bars[i].h) - px(5)}" r="${px(2.5)}" fill="${c}"/>`;
  let under = "",
    over = "";
  if (look && kl - look + 1 > s0) over += `<path d="M${L(kl - look + 1)},0V9999" stroke="#111" stroke-opacity=".5" stroke-dasharray="5 4"><title>The lookback starts here: ${look} candles back</title></path>`;
  if (S.hl) {
    const P = r.points.filter(p => S.past || p.at <= kl).sort((a, b) => a.i - b.i),
      vis = P.filter((p, j) => (P[j + 1]?.i ?? p.i) >= s0 && (P[j - 1]?.i ?? p.i) <= e0);
    if (vis.length > 1) over += `<polyline fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="${px(1.4)}" stroke-linejoin="round" points="${vis.map(p => `${X(p.i)},${y(p.w)}`).join(" ")}"/>`;
    if (vis.length <= 90) for (const p of vis) over += txt(X(p.i), p.k === "HH" || p.k === "LH" ? y(p.w) - px(4) : y(p.w) + f + px(2), p.k, "#111", "middle");
    for (const b of r.bos) if (b.i >= s0 && b.i <= e0) over += `<path d="M${L(b.i) - dx * 3},${y(b.lvl)}H${Rt(b.i)}" stroke="${col(b.dir)}" stroke-width="1.5" stroke-dasharray="1 3"/>${txt(L(b.i) - dx * 3, y(b.lvl) + (b.dir > 0 ? -px(3) : f), "BOS", col(b.dir), "end")}`;
  }
  if (S.cont)
    for (const c of r.conts) {
      const end = S.past ? (c.end ?? len - 1) : kl;
      if ((c.inner && !S.inner) || c.sw.i > e0 || end < s0 || (!S.past && !liveAt(c))) continue;
      const k = col(c.dir),
        a = Rt(end),
        legs = [c.sw, c.a, c.b, ...fxLegs(bars, c, end)].map(q => `${X(q.i)},${y(q.w)}`).join("L");
      under += `<rect x="${L(c.a.i)}" y="${Math.min(y(c.fs), y(c.p100))}" width="${Math.max(0, a - L(c.a.i))}" height="${Math.abs(y(c.p100) - y(c.fs))}" fill="${k}" fill-opacity=".1"><title>${c.inner ? "Inner" : "Outer"} ${c.kind}: FS ${labFmt(c.fs, dg)}, 100 ${labFmt(c.p100, dg)}${c.why ? `, ended by ${c.why === "bos" ? "a BOS" : "the next one"}` : ", live"}</title></rect><path d="M${legs}" fill="none" stroke="${k}" stroke-width="1.5"${c.inner ? ` stroke-dasharray="4 3"` : ""}/>`;
      over += `<path d="M${L(c.a.i)},${y(c.fs)}H${a}" stroke="${k}" stroke-width="1.5"/><path d="M${L(c.b.i)},${y(c.p100)}H${a}" stroke="${k}" stroke-width="1" stroke-dasharray="4 3"/>${txt(L(c.a.i) + px(2), y(c.fs) + (c.dir > 0 ? -px(3) : f), `${c.inner ? "inner " : ""}${c.kind} FS`, k)}`;
      if (c.c && c.zoneAt != null && c.zoneAt <= end) over += `<path d="M${X(c.c.i)},${y(c.boc)}H${a}" stroke="#000" stroke-width="1" stroke-dasharray="2 3"/>${txt(a - px(3), y(c.boc) - px(3), "BOC", "#000", "end")}`;
      over += upTo(c.actions).map(i => dot(i, c.dir, k)).join("") + upTo(c.bocAt).map(i => txt(X(i), y(c.boc) + f / 3, "×", "#000", "middle")).join("") + upTo(c.fake).map(i => txt(X(i), c.dir > 0 ? y(bars[i].l) + f + px(8) : y(bars[i].h) - px(10), "F", k, "middle")).join("");
    }
  if (S.rev)
    for (const v of r.revs) {
      const end = S.past ? (v.end ?? len - 1) : kl,
        from = Math.min(...v.zones.map(z => z.s));
      if ((v.inner && !S.inner) || from > e0 || end < s0 || (!S.past && !liveAt(v))) continue;
      const k = col(v.dir),
        a = Rt(end),
        hx = X(v.head.i);
      under += v.zones.filter(z => S.past || z.at <= kl).map(z => `<rect x="${L(z.s)}" y="${Math.min(y(z.edge), y(z.wick))}" width="${Math.max(0, a - L(z.s))}" height="${Math.max(1, Math.abs(y(z.wick) - y(z.edge)))}" fill="${k}" fill-opacity=".18" stroke="${k}" stroke-opacity=".5"><title>${v.kind} S1 zone${z.ic ? " (IC)" : ""}: ${labFmt(z.edge, dg)} to ${labFmt(z.wick, dg)}</title></rect>`).join("");
      over += `<path d="M${hx - dx},${y(v.head.p)}H${hx + dx}" stroke="${k}" stroke-width="2"/>${txt(hx, y(v.head.p) + (v.dir > 0 ? f * 1.3 : -px(4)), `${v.inner ? "inner " : ""}${v.kind} ${v.conf}${v.dbl ? " · double head" : ""}`, k, "middle")}
        <path d="M${L(v.neckI)},${y(v.neck)}H${Rt(v.at)}" stroke="${k}" stroke-width="1" stroke-dasharray="4 3"><title>Neck ${labFmt(v.neck, dg)}; ${v.why ? `ended: ${v.why}` : "live"}</title></path>`;
      if (v.rs != null && v.rs <= end) over += `<path d="M${X(v.top.i)},${y(v.top.w)}H${a}" stroke="#000" stroke-width="1" stroke-dasharray="2 3"/>${txt(a - px(3), y(v.top.w) - px(3), "BOC", "#000", "end")}${txt(X(v.rs), v.dir > 0 ? y(bars[v.rs].l) + f + px(8) : y(bars[v.rs].h) - px(10), "S2", k, "middle")}` + upTo(v.actions.slice(1)).map(i => dot(i, v.dir, k)).join("") + upTo(v.bocAt).map(i => txt(X(i), y(v.top.w) + f / 3, "×", "#000", "middle")).join("");
    }
  const now = r.bars[kl];
  if (S.fib && now?.fib) {
    const fb = now.fib,
      same = q => q && q.p0 === fb.p0 && q.p100 === fb.p100;
    let st = kl;
    while (st > 0 && same(r.bars[st - 1].fib)) st--;
    over += [["p0", "0"], ["l618", `${fxFibName(tf)} · ${fb.state}`], ["p100", "100"], ["fc27", "−27 FC"], ["fc68", "−68 FC"]].map(([q, l]) => `<path d="M${L(st)},${y(fb[q])}H${Rt(kl)}" stroke="#3a2a00" stroke-width="${q === "l618" ? 1.5 : 1}"${q === "p0" || q === "p100" ? "" : ` stroke-dasharray="5 3"`}/>${txt(Rt(kl) - px(3), y(fb[q]) - px(3), l, "#3a2a00", "end")}`).join("");
  }
  if (S.room && now)
    for (const [cs, ar] of [[now.room.up, "↑"], [now.room.dn, "↓"]])
      if (cs) over += `<path d="M${L(cs.at)},${y(cs.p)}H${Rt(kl)}" stroke="#111" stroke-width="1.5" stroke-dasharray="2 3"/>${txt(Rt(kl) - px(3), y(cs.p) - px(3), `CS ${ar} ${cs.inner ? "inner " : ""}${cs.kind} · ${cs.tapped ? "tapped" : "room"}`, "#111", "end")}`;
  return { under, over };
}
// where the chart is: the market's view, or a sheet showing one trade (fxHost)
let fxHost = null;
const fxRoot = () => fxHost || $(fxM.view);
function fxPlot(d) {
  const tf = fxTfNow(d),
    bars = d.bars[tf],
    len = bars.length,
    W = 1000,
    box = fxRoot()?.querySelector("#fxChartBox"), // this market's own: the other market's view may hold one too
    boxW = fxFull ? innerWidth - 40 : box?.clientWidth || ($(fxM.view)?.clientWidth || W) - 36,
    K = W / Math.max(200, boxW), // chart units per screen pixel
    px = n => +(n * K).toFixed(1),
    H = fxFull ? Math.max(340, Math.round(K * (innerHeight - 90))) : Math.round((W * 9) / 16), // 16:9, like a standard monitor
    R = Math.round(60 * K),
    T = Math.round(10 * K),
    Bm = Math.round(20 * K),
    w = (fxFilterOn() ? fxValid(d) || [] : []).find(p => p.key === fxS.fxPer),
    run = d.open && d.open[tf]; // the running candle: drawn after the last closed one, not read
  const why = w ? fxWhy(d, w) : null;
  if (!fxView) {
    const n = Math.min(len, FX_SPAN[tf]);
    fxView = { i0: len - n + (run ? 1 : 0), n };
    if (w) {
      // the picked period with this timeframe's own patterns from their start, filling a bit over half the chart:
      // room on the right for the names of the levels (one valid now sits at the right)
      const now = w.to === Infinity,
        a = Math.min(len - 1, fxCnt(bars, w.from)),
        z = now ? len - 1 : Math.max(a, fxCnt(bars, w.to) - 1),
        e0 = Math.min(a, ...why.filter(q => q.tf === tf).flatMap(q => q.items.flatMap(it => [...(it.conts || []).map(c => c.sw.i), ...(it.revs || []).map(r => Math.min(r.neckI, ...r.zones.map(zn => zn.s)))]))),
        e = Math.min(e0, ...fxWhyHits(d, why, tf).filter(h => h.high && e0 - h.j < 250).map(h => h.j - 2)), // a higher timeframe's hit, when not far back
        core = z - e + 1,
        base = { W: 30, D: 40, H4: 50 }[tf] || 20,
        m = Math.max(base, core + Math.min(Math.round(core * 0.8), base)); // room around it, no more than a short period's view for a long one
      fxView = { i0: now ? z + Math.max(3, Math.round(m * 0.08)) + 1 - m : e - (m - core) * 0.3, n: m };
    }
  }
  const v = fxView;
  v.n = Math.max(Math.min(len, 8), Math.min(len * 2, v.n));
  v.i0 = Math.max(Math.min(3, len) - v.n, Math.min(len - Math.min(3, len), v.i0));
  const s0 = Math.max(0, Math.ceil(v.i0 - 0.5)),
    B = bars.slice(s0, Math.max(s0, Math.floor(v.i0 + v.n + 0.5))),
    off = s0 - v.i0;
  if (v.lo == null && B.length) {
    // the picked period's near levels (an FS, an S1, the CS) stay in view when they are close to the candles
    const seen = run && s0 + B.length >= len ? [...B, run] : B, // the running candle too, when the view reaches it
      c0 = Math.min(...seen.map(b => b.l)),
      c1 = Math.max(...seen.map(b => b.h)),
      near = (why || []).flatMap(q => q.items.flatMap(it => [...(it.conts || []).map(c => c.fs), ...(it.revs || []).map(z => z.zone), ...(it.cs ? [it.cs.p] : [])])).filter(p => p > c0 - (c1 - c0) && p < c1 + (c1 - c0)),
      a0 = Math.min(c0, ...near),
      a1 = Math.max(c1, ...near),
      r = fxSc(a1) - fxSc(a0) || 0.01;
    v.lo = fxSc(a0) - r * 0.05;
    v.hi = fxSc(a1) + r * 0.08;
  }
  // the view's lo / hi are in scale units: prices, or their logs on a log scale
  const { lo, hi } = v,
    y = p => T + ((hi - fxSc(p)) / (hi - lo)) * (H - T - Bm),
    dx = (W - R) / v.n,
    x = i => dx * (i + off + 0.5), // i: a candle's place in B
    X = j => x(j - s0), // j: its place in all the candles
    bw = Math.max(1, dx * 0.6),
    dg = fxM.digits(bars);
  Object.assign(fxPlot, { W, H, R, T, Bm });
  const candles = B.map((b, i) => {
    const pc = i + s0 > 0 ? bars[i + s0 - 1].c : b.o,
      // no gaps: each candle opens at the previous close, its wick stretched to reach it (drawing only)
      o = fxS.fxNoGap !== false ? pc : b.o, // on unless switched off
      top = y(Math.max(o, b.c));
    return `<line x1="${x(i)}" x2="${x(i)}" y1="${y(Math.max(b.h, o))}" y2="${y(Math.min(b.l, o))}" stroke="#2e2e2e"/><rect x="${x(i) - bw / 2}" y="${top}" width="${bw}" height="${Math.max(1, y(Math.min(o, b.c)) - top)}" fill="${b.c >= pc ? "#4b77ef" : "#e75f61"}" stroke="#2e2e2e"/>`;
  }).join("") + (() => {
    // the running candle, faded and dashed: the Lab reads it once it has closed
    if (!run || !len || X(len) + bw / 2 > W - R || X(len) < 0) return "";
    const pc = bars[len - 1].c,
      o = fxS.fxNoGap !== false ? pc : run.o,
      top = y(Math.max(o, run.c)),
      col = run.c >= pc ? "#4b77ef" : "#e75f61";
    return `<g opacity=".55"><title>Still open (from ${fxWhen(run.t)}): not read until it closes</title><line x1="${X(len)}" x2="${X(len)}" y1="${y(Math.max(run.h, o))}" y2="${y(Math.min(run.l, o))}" stroke="#2e2e2e" stroke-dasharray="${px(3)} ${px(2)}"/><rect x="${X(len) - bw / 2}" y="${top}" width="${bw}" height="${Math.max(1, y(Math.min(o, run.c)) - top)}" fill="${col}" fill-opacity=".45" stroke="#2e2e2e" stroke-dasharray="${px(3)} ${px(2)}"/></g>`;
  })();
  // only the picked period is marked (user, 2026-12-08, as the Invest chart): a band from its start to its end
  let band = "";
  if (w) {
    // under it, fainter: all of what this timeframe's own options rest on (user, 2026-12-11): the whole pattern, the
    // stretch the room has been free (fxWhy's spans)
    const sp = ((why || []).find(q => q.tf === tf)?.items || []).flatMap(it => it.spans);
    if (sp.length) {
      const fa = X(Math.min(...sp.map(q => q[0]))) - dx / 2,
        fz = X(Math.max(...sp.map(q => q[1]))) + dx / 2;
      band = `<rect x="${fa}" y="${T}" width="${Math.max(0, fz - fa)}" height="${H - T - Bm}" fill="#fff" fill-opacity=".13"><title>All of what the ${FX_TFN[tf][1]} options rest on</title></rect>`;
    }
    const a = X(fxCnt(bars, w.from)) - dx / 2,
      z = Math.max(a + dx, w.to === Infinity ? X(len - 1) + dx / 2 : X(fxCnt(bars, w.to)) - dx / 2); // shorter than a candle here: the whole candle it falls in (user, 2026-12-10: a sliver is hard to notice)
    if (z > 0 && a < W - R) band += `<rect x="${a}" y="${T}" width="${z - a}" height="${H - T - Bm}" fill="#fff" fill-opacity=".3"><title>Every ticked option holds: ${fxWhen(w.from)} to ${w.to === Infinity ? "now" : `${fxWhen(w.to)}, ended by ${esc(fxEndText(d, w, true))}`}</title></rect>`;
  }
  // with an Analysis: only what the picked period's options rest on (none picked: bare candles). Without one: the
  // engine's whole read at the last candle in view, when switched on (user, 2026-12-10)
  const eng = !B.length ? { under: "", over: "" } : why ? fxWhySvg(d, why, w, { tf, bars, len, X, y, dx, px }) : !fxFilterOn() && fxEng().on ? fxEngSvg(d, tf, { bars, len, s0, n: B.length, X, y, dx, px, dg }) : { under: "", over: "" };
  // round prices at least 55 screen pixels apart
  const yt = [],
    fits = p => y(p) > T + px(8) && y(p) < H - Bm - px(8);
  if (fxLog()) {
    // log scale: round prices top down, each at least 55 pixels under the last. Even steps sized for the top of the
    // view, and 1, 2, 5 times a power of ten for the part below, where even steps crowd
    const ph = fxPr(hi),
      pl = fxPr(lo),
      raw = ph * (1 - Math.exp((-(hi - lo) * px(55)) / (H - T - Bm))),
      e10 = 10 ** Math.floor(Math.log10(raw)),
      st = [1, 2, 5, 10].map(m => m * e10).find(q => q >= raw),
      cand = new Set();
    for (let p = Math.floor(ph / st) * st; p > pl && cand.size < 400; p -= st) cand.add(+p.toPrecision(10));
    for (let e = Math.ceil(Math.log10(ph)); e >= Math.floor(Math.log10(pl)) - 1; e--) for (const m of [5, 2, 1]) cand.add(+(m * 10 ** e).toPrecision(10));
    for (const p of [...cand].sort((a, b) => b - a)) fits(p) && (!yt.length || y(p) - y(yt[yt.length - 1]) >= px(55)) && yt.push(p);
  } else {
    const raw = ((hi - lo) * px(55)) / (H - T - Bm),
      e10 = 10 ** Math.floor(Math.log10(raw)),
      st = [1, 2, 5, 10].map(m => m * e10).find(q => q >= raw);
    for (let p = Math.ceil(lo / st) * st; p < hi; p += st) fits(p) && yt.push(p);
  }
  // time marks where the year, month or day turns (by how much time is in view), at least 70 screen pixels apart
  const days = B.length ? (B[B.length - 1].t - B[0].t) / 864e5 : 0,
    MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    part = t => {
      const q = new Date(t + 3 * 36e5); // a day starts at 17:00 New York: its date is the day it ends in
      return days > 900 ? [q.getUTCFullYear(), `${q.getUTCFullYear()}`] : days > 70 ? [q.getUTCFullYear() * 12 + q.getUTCMonth(), q.getUTCMonth() ? MON[q.getUTCMonth()] : `${q.getUTCFullYear()}`] : [Math.floor((t + 3 * 36e5) / 864e5), `${q.getUTCDate()} ${MON[q.getUTCMonth()]}`];
    },
    marks = [];
  B.forEach((b, i) => {
    if (!i || part(b.t)[0] === part(B[i - 1].t)[0]) return;
    const xx = x(i) - dx / 2;
    if (!marks.length || xx - marks[marks.length - 1][0] >= px(70)) marks.push([xx, part(b.t)[1]]);
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${FX_TFN[tf][1]} candles of ${esc(fxS.fxPair)}" style="display:block;background:#9c9c9c;border-radius:6px;--line:rgba(0,0,0,.14);--muted:#2b2b2b">
  <style>#fxChartBox line,#fxChartBox rect{vector-effect:non-scaling-stroke}</style>
  ${yt.map(p => `<line x1="0" x2="${W - R}" y1="${y(p)}" y2="${y(p)}" stroke="var(--line)"/><text x="${W - R + px(6)}" y="${y(p) + px(4)}" style="font-size:${px(11)}px" fill="var(--muted)">${p.toFixed(dg)}</text>`).join("")}
  ${marks.map(([xx, l]) => `<line x1="${xx}" x2="${xx}" y1="${T}" y2="${H - Bm}" stroke="var(--line)" stroke-dasharray="2 3"/><text x="${xx + px(3)}" y="${H - px(6)}" style="font-size:${px(11)}px" fill="var(--muted)">${l}</text>`).join("")}
  <defs><clipPath id="fxClip"><rect x="0" y="${T}" width="${W - R}" height="${H - T - Bm}"/></clipPath></defs>
  <g clip-path="url(#fxClip)">${band}${eng.under}${candles}${eng.over}</g>
  <line id="fxCross" x1="-10" x2="-10" y1="${T}" y2="${H - Bm}" stroke="var(--muted)" stroke-dasharray="3 3" pointer-events="none"/>
  <g id="fxCrossY" visibility="hidden" pointer-events="none"><line x1="0" x2="${W - R}" y1="0" y2="0" stroke="var(--muted)" stroke-dasharray="3 3"/><rect x="${W - R + 1}" y="${-px(9)}" width="${R - 2}" height="${px(18)}" rx="${px(3)}" fill="#d1d4dc"/><text x="${W - R + px(6)}" y="${px(4)}" style="font-size:${px(11)}px" fill="#131722"></text></g></svg>`;
}
// full screen, as the Invest chart's: the chart's panel over the whole screen, Esc leaves it
function fxFullSet(on) {
  fxFull = on;
  const fs = document.fullscreenElement;
  if (on && !fs && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  if (!on && fs) document.exitFullscreen().catch(() => {});
  fxView = null;
  fxM.draw();
}
document.addEventListener("fullscreenchange", () => !document.fullscreenElement && fxFull && fxFullSet(false));
document.addEventListener("keydown", e => e.key === "Escape" && fxFull && fxFullSet(false));
window.addEventListener("resize", () => typeof tab !== "undefined" && fxM && tab === fxM.tab && $("#fxChartBox") && fxM.draw());
function fxPlotBind(d) {
  const box = fxRoot()?.querySelector("#fxChartBox"),
    info = fxRoot()?.querySelector("#fxInfo");
  if (!box) return;
  const bars = d.bars[fxTfNow(d)],
    dg = fxM.digits(bars),
    idle = info ? info.innerHTML : "",
    redraw = () => (box.innerHTML = fxPlot(d));
  redraw();
  const at = e => {
    const { W, R } = fxPlot,
      r = box.getBoundingClientRect(),
      u = (((e.clientX - r.left) / r.width) * W) / (W - R),
      i = Math.floor(fxView.i0 + u * fxView.n);
    return { u, i, r, ok: u >= 0 && u < 1 && i >= 0 && i < bars.length };
  };
  box.onwheel = e => {
    e.preventDefault();
    const { u } = at(e),
      n = fxView.n * (e.deltaY > 0 ? 1.15 : 1 / 1.15);
    Object.assign(fxView, { i0: fxView.i0 + u * fxView.n - u * n, n });
    redraw();
  };
  let drag = null;
  box.onpointerdown = e => {
    drag = { x: e.clientX, y: e.clientY, i0: fxView.i0, lo: fxView.lo, hi: fxView.hi, axis: at(e).u >= 1, moved: false };
    box.setPointerCapture(e.pointerId);
  };
  box.onpointermove = e => {
    const { W, H, R, T, Bm } = fxPlot,
      a = at(e);
    if (drag) {
      const dy = e.clientY - drag.y;
      if (Math.abs(e.clientX - drag.x) > 3 || Math.abs(dy) > 3) drag.moved = true;
      if (!drag.moved) return;
      if (drag.axis) {
        const mid = (drag.lo + drag.hi) / 2,
          half = ((drag.hi - drag.lo) / 2) * Math.exp(dy * 0.006);
        Object.assign(fxView, { lo: mid - half, hi: mid + half });
      } else {
        const shift = (dy / ((a.r.height * (H - T - Bm)) / H)) * (drag.hi - drag.lo);
        fxView.i0 = drag.i0 - ((e.clientX - drag.x) / a.r.width) * (W / (W - R)) * fxView.n;
        Object.assign(fxView, { lo: drag.lo + shift, hi: drag.hi + shift });
      }
      box.style.cursor = "grabbing";
      return redraw();
    }
    const cy = $("#fxCrossY"),
      fy = ((e.clientY - a.r.top) / a.r.height) * H,
      inY = fy >= T && fy <= H - Bm;
    if (cy) {
      cy.setAttribute("visibility", inY && a.u >= 0 && a.u < 1 ? "visible" : "hidden");
      cy.setAttribute("transform", `translate(0,${fy.toFixed(1)})`);
      cy.querySelector("text").textContent = fxPr(fxView.hi - ((fy - T) / (H - T - Bm)) * (fxView.hi - fxView.lo)).toFixed(dg);
    }
    const cross = $("#fxCross");
    if (!a.ok) return cross && (cross.setAttribute("x1", -10), cross.setAttribute("x2", -10));
    const cx = (W - R) * ((a.i - fxView.i0 + 0.5) / fxView.n),
      b = bars[a.i];
    if (cross) cross.setAttribute("x1", cx), cross.setAttribute("x2", cx);
    // the candle's time and the engine's facts at its close (with a lookback: only once Analysis has read them)
    const tf = fxTfNow(d),
      look = fxEngLook(tf),
      job = look ? d.facts?.[`${tf}|${look}|${fxOptKey(tf)}`] : null,
      eg = !look ? fxEngAll(d, tf).bars[a.i] : job?.done ? job.out[a.i] : null,
      ar = q => (q > 0 ? `<b style="color:#4b77ef">▲</b>` : q < 0 ? `<b style="color:#e75f61">▼</b>` : "–"),
      // room at this candle: nothing there, or the nearest counter structure (free until it is tapped)
      rm = cs => (!cs ? "nothing there" : `${cs.inner ? "inner " : ""}${cs.kind} ${cs.tapped ? "tapped" : "not tapped"}`);
    if (info) info.innerHTML = `${fxWhen(b.t)}${eg ? ` · MS ${ar(eg.ms)} trend ${ar(eg.trend)}${eg.fib ? ` · fib ${eg.fib.state}` : ""} · above: ${rm(eg.room.up)} · below: ${rm(eg.room.dn)}` : ""}`;
  };
  box.onpointerleave = () => {
    $("#fxCrossY")?.setAttribute("visibility", "hidden");
    $("#fxCross")?.setAttribute("x1", -10);
    $("#fxCross")?.setAttribute("x2", -10);
    if (info) info.innerHTML = idle;
  };
  box.onpointerup = () => ((drag = null), (box.style.cursor = "crosshair"));
  box.ondblclick = () => ((fxView = null), redraw());
}
function fxHistory(signed) {
  const pair = fxS.fxPair,
    d = fxData[pair],
    ready = d && !d.loading && !d.err,
    tf = d && d.bars ? fxTfNow(d) : FX_TFN[fxS.fxTf] ? fxS.fxTf : (fxM.open || FX_TF[1][0]);
  let per = "",
    whyHtml = "";
  if (ready && fxFilterOn()) {
    const ps = fxValid(d),
      MAX = 300,
      w = ps && ps.find(p => p.key === fxS.fxPer);
    // the picked period: what every ticked option rests on when it starts (the chart draws the same)
    if (w) {
      // label, one plain line, quiet notes under it; a rule only between timeframes; the levels are in the hover and on the chart
      const cell = "padding:5px 12px 5px 0;border:0;vertical-align:top",
        rowsHtml = fxWhy(d, w).flatMap((q, n) =>
          q.items.map((it, j) => {
            const low = fxTfIdx(q.tf) > fxTfIdx(tf),
              top = j || !n ? "" : ";border-top:1px solid var(--line);padding-top:10px";
            return `<tr${low ? ` style="opacity:.55"` : ""}${it.full || low ? ` title="${esc([low ? `Drawn on the ${FX_TFN[q.tf][1]} chart` : "", it.full.split(" | ").join("\n")].filter(Boolean).join("\n"))}"` : ""}><td style="${cell}${top};width:1%">${j ? "" : `<button type="button" class="btn small ghost" data-fxgo="${q.tf}" title="Show the ${FX_TFN[q.tf][1]} chart"><span aria-hidden="true" style="display:inline-block;width:9px;height:9px;margin-right:6px;border-radius:2px;border:1px solid #8a8a8a;background:${fxTfCol(fxWhy(d, w), q.tf)}"></span>${FX_TFN[q.tf][1]}</button>`}</td><td style="${cell}${top};width:1%;color:var(--muted)">${esc(it.label)}</td><td style="${cell}${top};white-space:normal">${esc(it.text)}${it.notes.length ? `<div style="color:var(--muted);font-size:12px;margin-top:2px">${esc(it.notes.join(", "))}</div>` : ""}</td></tr>`;
          })
        );
      whyHtml = `<p class="hint" style="margin:8px 0 6px">Valid from ${fxWhen(w.from)} ${w.to === Infinity ? "until now" : `to ${fxWhen(w.to)}`}</p><table class="invtab" style="margin-bottom:10px;width:auto"><tbody>${rowsHtml.join("")}</tbody></table>`;
    }
    const sets = fxSets(),
      show = sets.length > 1 && sets[fxS.fxSetShow] ? String(+fxS.fxSetShow) : "",
      hasEnt = !fxS.noSetup && fxSetups().some(q => q.entry), // every setup is live
      hasStop = !fxS.noSetup && fxSetups().some(q => q.stop && q.stop.pt),
      hasTgt = !fxS.noSetup && fxSetups().some(q => q.target),
      stopC = v => (v == null ? `<span class="hint" style="margin:0">No level</span>` : `<span class="num">${labFmt(v, fxM.digits(d.bars[fxM.fine]))}</span>`),
      stopTd = p => stopC(fxStop(d, p)),
      tgtC = T => (T || []).map(x => `<span class="num">${+(x.f * 100).toFixed(1)}%</span> ${x.px == null ? `<span class="hint" style="margin:0">No level</span>` : `<span class="num">${labFmt(x.px, fxM.digits(d.bars[fxM.fine]))}</span>${x.prov ? ` <span class="hint" style="margin:0" title="From the high of the candle still open: it can still move until that candle closes">provisional</span>` : ""}`}`).join("<br>"),
      tgtTd = p => tgtC(fxTargets(d, p)),
      resC = h => {
          if (!h) return "";
          const val = fxInPct() ? `${h.pct > 0 ? "+" : ""}${h.pct.toFixed(1)}%` : h.r == null ? "" : `${h.r > 0 ? "+" : ""}${h.r.toFixed(1)}R`,
            part = h.sold.length && h.out !== "target" ? `${Math.round((1 - (h.out === "open" ? h.rest : h.sold.reduce((m, q) => m - q.f, 1))) * 100)}% sold` : "";
          if (h.out === "open") return (now => `<span style="color:${h.run > 1e-9 ? FX_WIN : h.run < -1e-9 ? FX_AGAINST : "inherit"}" title="Open: the result so far, at the last close${part ? ". Sold so far: " + val : ""}">Open ${now}</span>${part ? `<br><span class="hint" style="margin:0">${part} ${val}</span>` : ""}`)(fxInPct() ? `${h.run > 0 ? "+" : ""}${h.run.toFixed(1)}%` : h.runR == null ? "" : `${h.runR > 0 ? "+" : ""}${h.runR.toFixed(1)}R`);
          return `<b style="color:${h.pct > 1e-9 ? FX_WIN : h.pct < -1e-9 ? FX_AGAINST : "inherit"}">${h.out === "target" ? "Target" : h.why === "be" ? "Break even" : h.why === "trail" ? "Trailing stop" : "Stopped"} ${val}</b>${part ? `<br><span class="hint" style="margin:0">${part}</span>` : ""}<br>${fxWhen(h.t)} <span class="num">${labFmt(h.px, fxM.digits(d.bars[fxM.fine]))}</span>`;
        },
      resTd = p => resC(fxOutcome(d, p)),
      entC = (e, j) => (!e ? "" : e.t == null ? `<span class="hint" style="margin:0">${e.type === "limit" && e.lvl == null ? "No level" : e.tight ? "Stop too close" : e.low ? "Too little potential" : "Not filled"}</span>` : `${fxWhen(e.t)}<br><span class="num">${labFmt(e.px, fxM.digits(d.bars[fxM.fine]))}</span>${fxSetups().length > 1 ? `<br><span class="hint" style="margin:0">${esc(fxSetupName(j))}</span>` : ""}`),
      entTd = p => entC(fxEntry(d, p), fxPick(d, p));
    per = `<div class="panel"><h2>Valid periods</h2>${
      !ps
        ? `<p class="hint" id="fxFacts">Reading the lookback… ${esc(d.factsBusy || "")}</p>`
        : ps.length
          ? `<p class="hint">${ps.length} on ${esc(pair)}${ps.length > MAX ? `, the last ${MAX} shown` : ""}. Click one to see it on the chart.</p>${sets.length > 1 ? `<select id="fxSetShow" aria-label="Show the periods of" style="width:auto;margin-bottom:8px"><option value="">All strategies</option>${sets.map((q, j) => `<option value="${j}"${show === String(j) ? " selected" : ""}>${esc(q.name)} (${ps.filter(p => p.set === j).length})</option>`).join("")}</select>` : ""}<div class="invscanlist"><table class="invtab"><thead><tr><th>Valid from</th><th>Until</th>${sets.length > 1 ? "<th>Strategy</th>" : ""}<th>On</th>${hasEnt ? "<th>Entry</th>" : ""}${hasStop ? "<th>Stop</th>" : ""}${hasTgt ? "<th>Target</th>" : ""}${hasEnt && (hasStop || hasTgt) ? `<th title="How the trade went: every exit reached (Target), or stopped, with what was sold before, with the result (Invest: in % of the entry; forex: in risk, R), the date and the price out. Open: neither so far">Result</th>` : ""}<th class="c-x">Ended by</th></tr></thead><tbody>${ps
              .filter(p => show === "" || p.set === +show)
              .slice(0, MAX)
              .map(p => {
                // the picked one: an accent bar on its left, a tinted row and heavier text
                const on = p.key === fxS.fxPer,
                  st = on ? ` style="background:color-mix(in srgb, var(--accent) 24%, transparent);font-weight:600"` : "";
                return `<tr class="clickrow${on ? " sel" : ""}" data-fxper="${esc(p.key)}" tabindex="0"${on ? ` aria-selected="true" title="Picked: click again to unpick"` : ""}><td${on ? ` style="background:color-mix(in srgb, var(--accent) 24%, transparent);font-weight:600;box-shadow:inset 3px 0 0 var(--accent)"` : ""}>${fxWhen(p.from)}</td><td${st}>${p.to === Infinity ? "<b>valid now</b>" : fxWhen(p.to)}</td>${sets.length > 1 ? `<td${st}>${esc(sets[p.set].name)}</td>` : ""}<td${st}>${p.pats.map(q => esc(q.name)).join("<br>")}</td>${hasEnt ? `<td${st}>${entTd(p)}</td>` : ""}${hasStop ? `<td${st}>${stopTd(p)}</td>` : ""}${hasTgt ? `<td${st}>${tgtTd(p)}</td>` : ""}${hasEnt && (hasStop || hasTgt) ? `<td${st}>${resTd(p)}</td>` : ""}<td class="c-x"${st}>${esc(fxEndText(d, p, true))}</td></tr>${fxAdds(d, p).map(t => `<tr class="fxaddrow"><td colspan="${3 + (sets.length > 1 ? 1 : 0)}" style="text-align:right;border-top:0"><span class="hint" style="margin:0">scale in</span></td>${hasEnt ? `<td style="border-top:0">${entC(t.e, t.j)}</td>` : ""}${hasStop ? `<td style="border-top:0">${stopC(t.stop)}</td>` : ""}${hasTgt ? `<td style="border-top:0">${tgtC(t.tg)}</td>` : ""}${hasEnt && (hasStop || hasTgt) ? `<td style="border-top:0">${resC(t.res)}</td>` : ""}<td style="border-top:0"></td></tr>`).join("")}`;
              })
              .join("")}</tbody></table></div>`
          : `<p class="hint">No time on ${esc(pair)} where every ticked option holds.</p>`
    }</div>`;
  }
  return {
    bar: `<div class="panel"><form class="invbar" id="fxForm" style="margin:0">${fxM.pick(pair)}<button class="btn small" type="submit" ${signed && !d?.loading ? "" : "disabled"}>Load</button><span class="hint" id="fxBusy" style="margin:0">${!signed ? "Sign in to load candles." : d?.loading ? esc(d.loading) : d?.err ? `<span style="color:var(--bad)">${esc(d.err)}</span>` : ""}</span></form></div>`,
    body: ready
      ? `${per ? `<div class="fxsplit">${per}<div class="invchartcol">` : ""}<div class="panel" ${fxFull ? `style="position:fixed;inset:0;z-index:100;margin:0;border-radius:0;overflow:auto"` : ""}><div class="invtools"><span class="eyebrow">${esc(pair)}</span>
        ${fxFilterOn() ? "" : `<label class="seg" title="Draw everything the engine reads on this chart, as it stood at the last candle in view"><input type="checkbox" id="fxEngOn" ${fxEng().on ? "checked" : ""}/><span>Engine</span></label>${fxEng().on ? FX_ENG.map(([k, l]) => `<label class="seg"><input type="checkbox" data-fxeng="${k}" ${fxEng()[k] ? "checked" : ""}/><span>${l}</span></label>`).join("") : ""}`}</div>
        ${whyHtml}<p id="fxInfo" class="hint num">Scroll to zoom · drag to move · drag the prices to stretch · double-click to reset</p>
        <div style="position:relative"><div id="fxChartBox" style="touch-action:none;cursor:crosshair;user-select:none"></div>
        <div style="position:absolute;left:6px;top:6px;display:flex;gap:4px;align-items:center"><div class="segs" role="radiogroup" aria-label="Candles">${FX_TF.map(([k, , s]) => `<label class="seg"><input type="radio" name="fxTf" value="${k}" ${tf === k ? "checked" : ""}><span style="padding:3px 10px;font-size:12px">${s}</span></label>`).join("")}</div></div><div style="position:absolute;right:6px;top:6px;display:flex;gap:4px;align-items:center">${per.includes("data-fxper=") ? [["fxPrev", "‹", "Older period (left arrow key)"], ["fxNext", "›", "Newer period (right arrow key)"]].map(([id, ch, t]) => `<button type="button" class="btn small ghost" style="background:var(--paper);color:inherit;border:1px solid var(--line);border-radius:8px;padding:3px 12px;font-size:14px;line-height:inherit" id="${id}" title="${t}" aria-label="${t}">${ch}</button>`).join("") : ""}<button type="button" class="btn small ghost" style="background:var(--paper);color:inherit;border:1px solid var(--line);border-radius:8px;padding:3px 10px;font-size:12px;line-height:inherit" id="fxFit" title="Fit: the picked period, else the latest candles (double-click the chart does the same)">Fit</button><button type="button" class="btn small ${fxFull ? "" : "ghost"}" style="${fxFull ? "" : "background:var(--paper);color:inherit;"}border:1px solid var(--line);border-radius:8px;padding:3px 10px;font-size:12px;line-height:inherit" id="fxFull" title="${fxFull ? "Exit full screen (Esc)" : "Full screen"}" aria-label="Full screen" aria-pressed="${fxFull}">⛶</button></div>
        <div style="position:absolute;right:6px;bottom:6px;display:flex;gap:4px">${fxM.log ? `<label class="seg" title="Log price scale: the same percentage move is the same height everywhere"><input type="checkbox" id="fxLogOn" ${fxLog() ? "checked" : ""}/><span style="padding:3px 10px;font-size:12px">Log</span></label>` : ""}${whyHtml ? `<label class="seg" title="Also draw the targets of a picked period: the fib's −27 FC"><input type="checkbox" id="fxTgtOn" ${fxS.fxTargets ? "checked" : ""}/><span style="padding:3px 10px;font-size:12px">Targets</span></label>` : ""}<label class="seg" title="Each candle opens at the previous close"><input type="checkbox" id="fxNoGap" ${fxS.fxNoGap !== false ? "checked" : ""}/><span style="padding:3px 10px;font-size:12px">No gaps</span></label></div></div>${fxFilterOn() ? (whyHtml ? "" : `<p class="hint">Click a period to see what it rests on.</p>`) : `<p class="hint">Add a timeframe in Analysis and tick its options to see when they hold.</p>`}</div>${per ? "</div></div>" : ""}`
      : "",
  };
}
function fxHistoryBind(v, signed) {
  const pair = fxS.fxPair,
    d = fxData[pair],
    go = () => (labSave(), fxM.draw());
  if (v.querySelector("#fxPair")) v.querySelector("#fxPair").onchange = e => ((fxS.fxPair = fxM.sym(e.target.value)), (fxS.fxPer = null), (fxView = null), go());
  if (v.querySelector("#fxForm")) v.querySelector("#fxForm").onsubmit = e => (e.preventDefault(), signed && fxLoad(fxS.fxPair));
  if (signed && !d) return void fxLoad(pair);
  if (!d || d.loading || d.err) return;
  v.querySelectorAll('input[name="fxTf"]').forEach(i => (i.onchange = () => ((fxS.fxTf = i.value), (fxView = null), go())));
  fxPlotBind(d);
  if (v.querySelector("#fxTgtOn")) v.querySelector("#fxTgtOn").onchange = e => ((fxS.fxTargets = e.target.checked), labSave(), fxM.draw());
  if (v.querySelector("#fxLogOn")) v.querySelector("#fxLogOn").onchange = e => ((fxS.fxLog = e.target.checked), (fxView = null), go());
  v.querySelector("#fxNoGap").onchange = e => ((fxS.fxNoGap = e.target.checked), go()); // the view stays as it is
  v.querySelector("#fxFull").onclick = () => fxFullSet(!fxFull);
  if (v.querySelector("#fxEngOn")) v.querySelector("#fxEngOn").onchange = e => ((fxS.fxEng = { ...fxEng(), on: e.target.checked }), go());
  v.querySelectorAll("[data-fxeng]").forEach(i => (i.onchange = () => ((fxS.fxEng = { ...fxEng(), [i.dataset.fxeng]: i.checked }), go())));
  v.querySelectorAll("[data-fxgo]").forEach(b => (b.onclick = () => ((fxS.fxTf = b.dataset.fxgo), (fxView = null), go())));
  v.querySelector("#fxFit").onclick = () => ((fxView = null), fxM.draw());
  if (v.querySelector("#fxSetShow")) v.querySelector("#fxSetShow").onchange = e => ((fxS.fxSetShow = e.target.value), labSave(), fxM.draw());
  v.querySelectorAll("[data-fxper]").forEach(
    tr =>
      (tr.onclick = tr.onkeydown = e => {
        if (e.type === "keydown" && e.key !== "Enter") return;
        fxS.fxPer = tr.dataset.fxper === fxS.fxPer ? null : tr.dataset.fxper; // again: unpick it
        const pk = fxS.fxPer && (fxValid(fxData[fxS.fxPair]) || []).find(p => p.key === fxS.fxPer);
        if (pk && pk.set != null) fxSetGo(pk.set, true); // a period of another setup: that setup comes on screen
        // a picked period opens on the highest timeframe with a ticked option (user, 2026-12-11); its buttons go lower
        const top = fxA().rows.filter(r => fxRowTests(r, 1).length).sort((a, b) => fxTfIdx(a.tf) - fxTfIdx(b.tf))[0];
        if (fxS.fxPer && top) fxS.fxTf = top.tf;
        fxView = null;
        go();
      })
  );
  // ‹ ›: through the periods as the list shows them (newest first: ‹ goes back in time)
  for (const [id, by] of [["#fxPrev", 1], ["#fxNext", -1]])
    if (v.querySelector(id))
      v.querySelector(id).onclick = () => {
        const L = [...v.querySelectorAll("[data-fxper]")],
          i = L.findIndex(tr => tr.dataset.fxper === fxS.fxPer),
          to = L[i < 0 ? 0 : Math.min(L.length - 1, Math.max(0, i + by))];
        if (!to || to.dataset.fxper === fxS.fxPer) return; // at the end of the list
        to.onclick({ type: "click" });
        const row = v.querySelector("[data-fxper].sel"),
          list = row && row.closest(".invscanlist");
        if (list) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 2; // the list follows, not the page
      };
}
addEventListener("keydown", e => {
  if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  const b = [...document.querySelectorAll(e.key === "ArrowLeft" ? "#fxPrev" : "#fxNext")].find(x => x.offsetParent || x.getClientRects().length);
  if (b) e.preventDefault(), b.click();
});

let fxRowNew = null; // the timeframe just added: its row opens (the others start folded)
function fxRender() {
  const v = $(fxM.view);
  if (fxStHome()) return fxStHomePaint(v);
  const fxTab = fxM.tabs ? fxS.fxTab || (fxM.scan ? "scan" : "bt") : "ticker",
    signed = typeof SB !== "undefined" && SB,
    A = fxA(),
    sets = fxSets();
  fxS.fxPair ||= fxM.first();
  // Screener: a stock picked from the list shows its chart and periods under it
  const hist = fxTab === "ticker" || (fxTab === "scan" && fxM.scan && fxS.scanPick) ? fxHistory(signed) : null,
    listY = v.querySelector(".invscanlist")?.scrollTop || 0,
    rows = FX_TF.map(([tf]) => A.rows.find(r => r.tf === tf)).filter(Boolean), // top down, whatever order they were added in
    pat = A.dir > 0 ? ["BM", "IHS"] : A.dir < 0 ? ["BW", "HS"] : ["BM / BW", "IHS / HS"],
    sumOf = r => [...(names => (r.any && fxAlts(r).length > 1 ? (st => [...names.filter(q => st.includes(q.k)).map(q => q.name), `any of: ${names.filter(q => !st.includes(q.k)).map(q => q.name).join(", ")}`])(["ms", "trend", "room"]) : names.map(q => q.name)))(fxRowTests(r, A.dir || 1)), fxRowLook(r) ? `lookback ${fxRowLook(r)}` : "", r.inner && fxHasPat(r) && fxIb(r) !== "cw" ? `inner break: ${fxIbName(r)}` : "", r.far && fxHasPat(r) && A.rows.some(q => q.tf === r.far && fxTfIdx(q.tf) < fxTfIdx(r.tf) && fxHasPat(q)) ? `furthest point (${FX_TFN[r.far][2]})` : "", r.first && fxHasPat(r) ? "first only" : ""].filter(Boolean).join(" · "),
    // one of a group (click the ticked one again to clear) / a plain tick
    one = (r, k, val, l, tip) => `<label class="seg"${tip ? ` title="${tip}"` : ""}><input type="checkbox" data-fxr="${r.tf}" data-k="${k}" data-v="${val}" ${String(r[k] ?? "") === String(val) ? "checked" : ""}/><span>${l}</span></label>`,
    tick = (r, k, l, on, tip) => `<label class="seg"${tip ? ` title="${tip}"` : ""}><input type="checkbox" data-fxr="${r.tf}" data-k="${k}" ${on ? "checked" : ""}/><span>${l}</span></label>`,
    // one of a few: a dropdown (user, 2026-12-11: fewer buttons). Its own arrow: the browser's sits on the edge
    selCss = `appearance:none;-webkit-appearance:none;padding-right:30px;background-repeat:no-repeat;background-position:right 11px center;background-size:10px 6px;background-image:url(&quot;data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23a0a0a8' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E&quot;)`,
    sel = (r, k, opts, cur, name, tip) => `<select data-fxr="${r.tf}" data-k="${k}" style="${selCss}" aria-label="${FX_TFN[r.tf][1]} ${name}"${tip ? ` title="${esc(tip)}"` : ""}>${opts.map(([val, l]) => `<option value="${val}"${String(cur) === String(val) ? " selected" : ""}>${l}</option>`).join("")}</select>`,
    // Bullish / Bearish with their arrows: buttons, not a dropdown (user, 2026-12-11)
    side = (c, a, l) => `<b style="color:${c};font-size:.8em;margin-right:5px" aria-hidden="true">${a}</b>${l}`,
    both = (r, k) => one(r, k, 1, side("#4b77ef", "▲", "Bullish")) + one(r, k, -1, side("#e75f61", "▼", "Bearish")),
    // a zone's name: with its pattern (the fib has none)
    zName = k => (FX_ZDEF[k].k === "f" ? "Fib" : `${pat[FX_ZDEF[k].k === "c" ? 0 : 1]} ${FX_ZDEF[k].name}`),
    // a pattern's Valid tick: ticked and fixed while one of its zones asks for the pattern anyway
    valid = (r, key, k, l, tip) => (fxZones(r).some(z => FX_ZDEF[z.z].k === k) ? `<label class="seg" title="A zone of it is added: the pattern has to be valid anyway"><input type="checkbox" checked disabled/><span>${l}</span></label>` : one(r, key, "valid", l, tip)),
    pair = (l, body) => `<span style="display:inline-flex;align-items:center;gap:8px"><span class="hint" style="margin:0">${l}</span><span class="segs">${body}</span></span>`,
    slim = h => h.replace('style="', 'style="width:auto;flex:none;'),
    LEG = (r, k, what, l = "Break leg", ti = "the leg that makes the break may take") => `<span style="display:inline-flex;align-items:center;gap:8px;margin-left:12px"><span class="hint" style="margin:0">${l} at most</span><input type="number" data-fxr="${r.tf}" data-k="${k}" min="1" step="1" inputmode="numeric" placeholder="any" value="${esc(String(r[k] ?? ""))}" style="width:5em" aria-label="${FX_TFN[r.tf][1]} ${l.toLowerCase()} at most, in candles" title="The most candles ${ti}: ${what}. Empty: any length"/><span class="hint" style="margin:0">candles</span></span>`,
    CONF = r => pair("confirmed by", slim(sel(r, "conf", [["", "BOS or SoM"], ["BOS", "BOS"], ["SoM", "SoM"]], r.conf || "", "reversal confirmed by", "A reversal always needs a close past its neckline.\nBOS: the outer market structure has turned to its side since the head. One confirmed by SoM becomes BOS when that happens.\nSoM: the outer structure has not turned since the head; the leg from the head to the neckline close took no more candles than the leg before it"))),
    IBSEL = r => pair("inner break", slim(sel(r, "ib", [...FX_IB.map(q => [q[0], q[1]]), ["cb+ww", "Close past body and wick past wick"]], fxIb(r), "inner break", FX_IB.map(q => `${q[1]}: ${q[2]}`).join("\n")))),
    // the fine-tuning of a row's patterns folds into one line (user, 2026-12-12: too many controls), as rounding and
    // buffer do in the Setup: the leg limits, the SoM leg and the inner break. The line says what is set
    FINE = r => {
      const c = fxHasPat(r, "c"),
        rv = fxHasPat(r, "r"),
        set = [c && r.cleg && `${pat[0]} break leg ≤ ${r.cleg}`, c && r.csize && `${pat[0]} all 3 legs ≤ ${r.csize}`, rv && r.rleg && `${pat[1]} break leg ≤ ${r.rleg}`, rv && r.rsize && `${pat[1]} head + break ≤ ${r.rsize}`, r.inner && fxIb(r) !== "cw" && `inner break: ${fxIbName(r)}`].filter(Boolean),
        line = (l, body) => `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin-top:8px"><span style="min-width:5em;font-weight:600">${l}</span>${body}</div>`,
        flat = h => h.replace("margin-left:12px", "margin-left:0");
      return `<details id="fxFine${r.tf}"${v.querySelector(`#fxFine${r.tf}`)?.open ? " open" : ""}><summary class="hint" style="margin:0;cursor:pointer;width:max-content">Fine-tune${set.length ? `: ${esc(set.join(", "))}` : ""}</summary>${c ? line(pat[0], flat(LEG(r, "cleg", "from its low (L1) to the candle it appears on")) + flat(LEG(r, "csize", "from where its first leg starts to the candle it appears on", "All 3 legs", "leg 1, the pullback and the break may take together"))) : ""}${rv ? line(pat[1], flat(LEG(r, "rleg", "from the head to the close past the neckline")) + flat(LEG(r, "rsize", "from the neckline down to the head, and up to the close past the neckline", "Head + break", "the move to the head and the break may take together"))) : ""}${r.inner ? line("Inner", IBSEL(r)) : ""}</details>`;
    },
    // the Setup's sections fold (user, 2026-12-11): folded, each says what is set in a line
    sec = (k, name, sum) => `<details class="fxsec fxfold" id="fxSec${k}" aria-label="${name}"${v.querySelector(`#fxSec${k}`)?.open ? " open" : "" /* folded until opened (user, 2026-12-11) */}><summary><b class="fxtag">${name}</b><span class="sumval">${esc(sum)}</span></summary>`,
    lvName = E => `${(FX_TFN[E.tf] || [, , E.tf])[2]} ${(FX_KEYLV.find(q => q[0] === E.pt) || [, E.pt])[1].replace("%c", pat[0]).replace("%r", pat[1])}, ${E.at === "wick" ? "wick" : "body"}`,
    // where an exit, the break even or the trailing sits: a distance from the entry, or a level
    atName = (k, val) => (k === "pct" ? `${val}%` : k === "r" ? `${val}R` : k === "entry" ? "the entry" : (([tf, pt]) => `${(FX_TFN[tf] || [, , tf])[2]} ${((FX_TGTLV.find(q => q[0] === pt) || [, pt])[1] || "").replace("%p", (r => [r && fxHasPat(r, "c") && pat[0], r && fxHasPat(r, "r") && pat[1]].filter(Boolean).join(" / "))(rows.find(r => r.tf === tf)))}`)(String(k).split("|"))),
    SU = fxSetups()[fxSetupI()],
    scaleRow =
      fxSetups().length < 2 || !A.entry || fxM.key === "fx" /* a pair takes one trade at a time, and a scale-in has no R */
        ? ""
        : `<span style="flex-basis:100%;height:0"></span><label class="seg" title="This setup may also fill in a period where another setup's trade is already open. It is then a trade of its own, with this setup's stop and exits"><input type="checkbox" id="fxScaleOn" ${SU.scale ? "checked" : ""}/><span>Scale in</span></label>${SU.scale ? `<select id="fxScaleBE" style="width:auto;flex:none;${selCss}" aria-label="Scale in when" title="While a trade is open: from the candle after its entry. At break even: only once that trade's stop is at its entry or better">${[["", "while a trade is open"], ["1", "once a trade is at break even"]].map(([u, n]) => `<option value="${u}"${!!SU.scaleBE === !!u ? " selected" : ""}>${n}</option>`).join("")}</select><span class="hint" style="margin:0">up to</span><input type="number" id="fxScaleMax" min="1" step="1" inputmode="numeric" value="${Math.max(1, SU.scaleMax | 0)}" style="width:64px;flex:none" aria-label="Most scale-ins in a period" title="This setup only fills as a scale-in while fewer than this many scale-ins were taken in the period"/><span class="hint" style="margin:0">scale-ins a period</span>` : ""}`,
    minOpts = k => rows.map(r => `<optgroup label="${FX_TFN[r.tf][1]}">${fxTgtLv(r).map(q => `<option value="${r.tf}|${q[0]}" title="${q[3]}"${k === `${r.tf}|${q[0]}` ? " selected" : ""}>${FX_TFN[r.tf][2]} ${q[1].replace("%p", [fxHasPat(r, "c") && pat[0], fxHasPat(r, "r") && pat[1]].filter(Boolean).join(" / "))}</option>`).join("")}</optgroup>`).join(""),
    minL = (L => (L.length ? L : [{ v: "", k: "" }]))(fxMins(SU)),
    minRow = !A.entry || !rows.length ? "" : minL.map((m, n) => `<span style="flex-basis:100%;height:0"></span><span class="hint" style="margin:0">${n ? "and at least" : "Only with at least"}</span><input type="number" data-fxmin="${n}" data-k="v" min="0" step="any" inputmode="decimal" placeholder="any" value="${esc(String(m.v ?? ""))}" style="width:72px;flex:none" aria-label="Least potential ${n + 1} in %" title="A trade is only taken when the level is at least this many % past the fill. Empty: not used. A period without that level is not taken"/><span class="hint" style="margin:0">% to</span><select data-fxmin="${n}" data-k="k" style="width:auto;flex:none;${selCss}" aria-label="Potential ${n + 1} measured to" title="The key level the potential is measured to, from the fill">${minOpts(m.k)}</select>${minL.length > 1 ? `<button type="button" class="btn small ghost" data-fxmindel="${n}" aria-label="Remove this rule" title="Remove this rule">×</button>` : ""}${n === minL.length - 1 ? `<button type="button" class="btn small" id="fxMinAdd" title="Another level the trade must also have this much room to">+ Add level</button>` : ""}`).join(""),
    sumE = !A.entry ? "none" : A.entry.type === "market" ? "Market order" : (A.entry.pt ? `Limit at ${lvName(A.entry)}` : "Limit") + (SU.scale && fxSetups().length > 1 ? `, scale in${SU.scaleBE ? " at break even" : ""}` : "") + (A.min ? `, at least ${A.min.map(m => `${m.v}% to ${atName(m.k)}`).join(" and ")}` : ""),
    sumS = A.stop ? `${lvName(A.stop)}${A.stop.hit === "close" ? `, on a ${FX_TFN[A.stop.hitTf][1]} close` : ""}${A.minRisk ? `, at least ${A.minRisk}% from the entry` : ""}` : "No stop",
    sumT = ((A.target || {}).exits || []).map(x => `${x.sh || 0}% at ${atName(x.k, x.v)}`).join(", ") || "No exit",
    sumM = A.stop ? [A.stop.be.length && `break even at ${A.stop.be.map(x => atName(x.k, x.v)).join(" or ")}`, A.stop.trK && `trailing from ${atName(A.stop.trK, A.stop.trV)}`].filter(Boolean).join(", ") || "Off" : "",
    rowHtml = r => {
      const was = v.querySelector(`#fxRow${r.tf}`);
      return `<details class="subsec fxfold" id="fxRow${r.tf}"${(was ? was.open : fxRowNew === r.tf) ? " open" : ""}><summary><input type="checkbox" data-fxon="${r.tf}" ${r.off ? "" : "checked"} title="Untick to leave this timeframe out of the analysis: its settings are kept" aria-label="Use ${FX_TFN[r.tf][1]}" style="margin:0 2px 0 0"/><span${r.off ? ' style="opacity:.45;text-decoration:line-through"' : ""}>${FX_TFN[r.tf][1]}</span><span class="sumval"${r.off ? ' style="opacity:.45"' : ""}>${esc(r.off ? "off" : sumOf(r))}</span><button type="button" class="btn small ghost" data-fxdel="${r.tf}" style="margin-left:auto" aria-label="Remove ${FX_TFN[r.tf][1]}">Remove</button></summary><div class="wgrp" style="display:flex;flex-direction:column;gap:12px">
        <div class="fxsec sub" role="group" aria-label="${FX_TFN[r.tf][1]} structure"><b class="fxtag">Structure</b><div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px 28px;flex:1;min-width:0">${pair("Market structure", both(r, "ms"))}${pair("Trend", both(r, "trend"))}${tick(r, "room", "Room", r.room, "No structure against the trade, or the closest one is not tapped")}${r.room ? `<span style="display:inline-flex;align-items:center;gap:8px"><span class="hint" style="margin:0">only the last</span><input type="number" data-fxr="${r.tf}" data-k="back" min="1" step="1" inputmode="numeric" placeholder="any" value="${esc(String(r.back ?? ""))}" style="width:5em" aria-label="${FX_TFN[r.tf][1]} room: only structures from the last N outer structures" title="Only the newest N outer structures of this timeframe (the newest is 1) can count as room. Older ones are ignored, even when they are not broken. Empty: every unbroken one counts, however old"/><span class="hint" style="margin:0">structures</span></span>` : ""}<span>${pair("Lookback", `<input type="number" data-fxr="${r.tf}" data-k="look" min="5" step="1" inputmode="numeric" placeholder="All" value="${esc(String(r.look ?? ""))}" style="width:5.5em" aria-label="${FX_TFN[r.tf][1]} lookback in candles" title="In candles. Every candle is read as a chart there shows it with Start N candles back set to this. Empty: all history"/>`)}</span></div></div>
        <div class="fxsec sub" role="group" aria-label="${FX_TFN[r.tf][1]} patterns"><b class="fxtag">Patterns</b><div style="display:flex;flex-direction:column;gap:8px;min-width:0"><div class="segs">${valid(r, "cont", "c", pat[0], "A valid continuation: from the close that makes it valid until it is broken or replaced")}</div><div class="segs">${valid(r, "rev", "r", pat[1], "A valid reversal: from the close past the neck until it ends")}${fxHasPat(r, "r") ? CONF(r) : "" /* beside the reversal it belongs to */}</div>${fxHasPat(r) ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px 28px">` + pair("from", tick(r, "outer", "Outer", r.outer !== false, "Patterns of the outer structure") + tick(r, "inner", "Inner", !!r.inner, "Patterns inside one leg of the outer structure")) + (A.rows.some(q => !q.off && fxTfIdx(q.tf) < fxTfIdx(r.tf) && fxHasPat(q)) ? tick(r, "first", "First only", !!r.first, "Only the first pattern of this timeframe on each pattern of the highest one: later tries on the same setup are left out, also when the first did not fill. A pattern at a deeper low (short: a higher high) starts the count again") : "") + (H => H.map(q => one(r, "far", q.tf, `Furthest point${H.length > 1 ? ` (${FX_TFN[q.tf][2]})` : ""}` /* the user's name for it, 2026-12-11 */, `Only a pattern that made the ${A.dir < 0 ? "high" : "low"} of the ${FX_TFN[q.tf][1]} pullback: the furthest price has gone against the trade since that timeframe's pattern.\nA reversal: its head is that point. A continuation: its first leg starts there.\nPatterns that form later are left out. A new ${A.dir < 0 ? "high" : "low"} ends the period, and a pattern from it counts again`)).join(""))(rows.filter(q => fxTfIdx(q.tf) < fxTfIdx(r.tf) && fxHasPat(q))) + "</div>" + FINE(r) : ""}</div></div>
        <div class="fxsec sub" role="group" aria-label="${FX_TFN[r.tf][1]} zones of interest"><b class="fxtag">Zones</b><div style="display:flex;flex-direction:column;gap:8px;flex:1;min-width:0">
          ${(r.zones || []).filter(z => FX_ZDEF[z.z]).map(z => `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span style="min-width:5em;font-weight:600" title="${FX_ZDEF[z.z].tip}">${zName(z.z)}</span><select data-fxz="${r.tf}" data-z="${z.z}" style="width:13em;flex:none;${selCss}" aria-label="${zName(z.z)} state" title="${FX_ZST.map(q => `${q[1]}: ${q[2]}`).join("\n")}"><option value=""${fxZState(z) ? "" : " selected"}>Pick a state</option>${FX_ZST.map(([k, l]) => `<option value="${k}"${fxZState(z) === k ? " selected" : ""}>${l}</option>`).join("")}</select>${z.z === "fib" ? `<input type="number" data-fxr="${r.tf}" data-k="fib" min="1" max="99" step="0.1" inputmode="decimal" placeholder="61.8" value="${fxFibPct(r) || ""}" style="width:6em" aria-label="${FX_TFN[r.tf][1]} fib level in percent" title="The level in percent. Empty: 61.8"/>` : ""}${z.n || z.h || z.x ? "" : `<span class="hint" style="margin:0">Pick a state, or this zone is not used.</span>`}<button type="button" class="btn small ghost" data-fxzdel="${r.tf}" data-z="${z.z}" style="margin-left:auto" aria-label="Remove ${zName(z.z)}" title="Remove this zone">×</button></div>`).join("")}
          <div class="segs" style="align-items:center">${fxAlts({ ...r, any: true }).length > 1 ? sel(r, "any", [["", "All"], ["1", "Any"]], r.any ? "1" : "", "patterns and zones", "All: every pattern and zone of this timeframe at the same time.\nAny: one of them is enough. Market structure, trend and room are always asked").replace('style="', 'style="width:auto;flex:none;') : ""}${Object.keys(FX_ZDEF).filter(k => !(r.zones || []).some(z => z.z === k)).map(k => `<button type="button" class="btn small ghost" data-fxzadd="${r.tf}" data-z="${k}" title="${FX_ZDEF[k].tip}">+ ${zName(k)}</button>`).join("") || `<span class="hint" style="margin:0">All zones are added.</span>`}</div>
        </div></div>
      </div></details>`;
    };
  // the open strategy: its bar, the strategy's two parts, then the sections as tabs (user, 2026-12-11: as the old Invest
  // Lab) right above what the tab shows (2026-12-12: above the two parts they seemed to do nothing)
  const tabs = fxM.tabs ? `<nav class="invnav" role="tablist" aria-label="Lab sections" style="margin:4px 0 20px">${[
    ["scan", "Screener"],
    ["bt", "Backtest"],
    ["ticker", "History"],
  ]
    .map(([k, l]) => `<button role="tab" type="button" data-fxtab="${k}" aria-selected="${k === fxTab}">${l}</button>`)
    .join("")}</nav>` : "";
  v.innerHTML = `${fxStBar()}
    <details class="panel fxfold" id="fxFoldA"${(v.querySelector("#fxFoldA")?.open ?? true) ? " open" : ""}><summary style="cursor:pointer;font-family:var(--display);font-stretch:85%;font-weight:600;font-size:16px"><span style="margin-left:4px">Analysis</span><span class="sumval" style="margin-left:12px">${esc(rows.length ? `${A.dir > 0 ? "Long" : A.dir < 0 ? "Short" : "Long and short"} · ${rows.map(r => `${FX_TFN[r.tf][2]} ${sumOf(r) || "nothing ticked"}`).join(" · ")}` : "no timeframes")}</span></summary><div style="height:14px"></div>
      <div style="display:flex;flex-direction:column;gap:12px"><div class="fxsec sub"><b class="fxtag">Direction</b><div class="segs">${[[1, "Long"], [-1, "Short"]].map(([dv, l]) => `<label class="seg"><input type="checkbox" name="fxDir" value="${dv}" ${A.dir === dv ? "checked" : ""}/><span>${l}</span></label>`).join("") + (A.dir ? "" : `<span class="hint" style="margin:0 0 0 8px;align-self:center">Both sides. The short side is the mirror of what is ticked.</span>`)}</div></div>
      <div class="fxsec sub"><b class="fxtag">Timeframes</b><div class="segs">${FX_TF.filter(([tf]) => !rows.some(r => r.tf === tf)).map(([tf, name]) => `<button type="button" class="btn small ghost" data-fxadd="${tf}">+ ${name}</button>`).join("") || `<span class="hint" style="margin:0">All are added.</span>`}</div></div></div>
      ${rows.map(rowHtml).join("")}</details>
    <details class="panel" id="fxFoldE"${fxS.noSetup ? ` data-off="1"` : (was => (was && !was.dataset.off ? was.open : true))(v.querySelector("#fxFoldE")) ? " open" : ""}><summary style="cursor:pointer;font-family:var(--display);font-stretch:85%;font-weight:600;font-size:16px"><input type="checkbox" id="fxSetupOn" ${fxS.noSetup ? "" : "checked"} title="Untick to see the analysis alone, without entry, stop or target. The settings are kept" aria-label="Use the setup" style="margin:0 2px 0 4px"/><span style="margin-left:4px${fxS.noSetup ? ";opacity:.45;text-decoration:line-through" : ""}">Setup</span></summary><div style="height:14px"></div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:14px" role="tablist" aria-label="Setups">${fxSetups().length > 1 ? fxSetups().map((q, j) => `<span style="display:inline-flex;align-items:center;gap:5px"><input type="checkbox" data-fxsuon="${j}" ${q.off ? "" : "checked"} aria-label="${esc(fxSetupName(j))} on" title="Unticked: this setup takes no trades"/><label class="seg" title="Open this setup to edit it. Every ticked setup is live: in a period the one whose entry is reached first fills"><input type="radio" name="fxSetup" value="${j}" ${j === fxSetupI() ? "checked" : ""}/><span${q.off ? ` style="text-decoration:line-through;opacity:.6"` : ""}>${esc(fxSetupName(j))}</span></label></span>`).join("") : ""}<button type="button" class="btn small ghost" id="fxSetupNew" title="Another entry, stop and target beside this one. Every setup is live: in a period the one whose entry is reached first fills, with its own stop and exits">+ Setup</button><button type="button" class="btn small ghost" id="fxSetupCopy" title="A new setup that starts as a copy of this one">Duplicate</button>${fxSetups().length > 1 ? `<input type="text" id="fxSetupName" value="${esc(fxSetupName(fxSetupI()))}" maxlength="24" aria-label="Name of this setup" title="Name of this setup" style="width:11em;margin-left:auto"/><button type="button" class="btn small ghost" id="fxSetupDel" title="Delete this setup">Delete setup</button>` : ""}</div>
      ${sec("E", "Entry", sumE)}<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${[["market", "Market order", "In on the first candle of the valid period"], ["limit", "Limit", "An order at a key level of one of the added timeframes"]].map(([k, l, t]) => `<label class="seg" title="${t}"><input type="radio" name="fxEnt" value="${k}" ${A.entry && A.entry.type === k ? "checked" : ""}/><span>${l}</span></label>`).join("")}${!A.entry ? "" : A.entry.type === "market" ? "" : rows.length ? fxLvCtl(A, rows, pat, selCss, A.entry, "fxent", "fxEntLv", {}) : `<span class="hint" style="margin:0">Add a timeframe in Analysis first.</span>`}${scaleRow}${minRow}</div></details>${sec("S", "Stop loss", sumS)}<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${rows.length ? fxLvCtl(A, rows, pat, selCss, A.stop, "fxstop", "fxStopLv", { stop: true }) + (A.stop && A.entry ? `<span style="flex-basis:100%;height:0"></span><span class="hint" style="margin:0">Only with the stop at least</span><input type="number" id="fxStopMin" min="0" step="any" inputmode="decimal" placeholder="any" value="${esc(String(SU.stopMin ?? ""))}" style="width:72px;flex:none" aria-label="Least distance of the stop from the entry, in %" title="A trade is only taken when its stop sits at least this many % from the fill. A closer stop means a small pattern. Empty: every trade"/><span class="hint" style="margin:0">% from the entry</span>` : "") : `<span class="hint" style="margin:0">Add a timeframe in Analysis first.</span>`}</div></details>${sec("T", "Target", sumT)}<div style="display:flex;flex-direction:column;gap:8px;align-items:flex-start">${((A.target || {}).exits || []).map((x, n) => `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="hint" style="margin:0">Sell</span><input type="number" min="0" max="100" step="any" data-tgi="${n}" data-tgk="sh" value="${x.sh}" aria-label="Exit ${n + 1}: % of the position" style="width:64px;flex:none"/><span class="hint" style="margin:0">% at</span><select data-tgi="${n}" data-tgk="k" style="width:auto;flex:none;${selCss}" aria-label="Exit ${n + 1} at" title="Where this share is sold: a distance from the entry, or a level of one of the added timeframes"><option value="${fxInPct() ? "pct" : "r"}"${x.k === "pct" || x.k === "r" ? " selected" : ""}>${fxInPct() ? "% above the entry" : "R multiple"}</option>${rows.map(r => `<optgroup label="${FX_TFN[r.tf][1]}">${fxTgtLv(r).map(q => `<option value="${r.tf}|${q[0]}" title="${q[3]}"${x.k === `${r.tf}|${q[0]}` ? " selected" : ""}>${FX_TFN[r.tf][2]} ${q[1].replace("%p", [fxHasPat(r, "c") && pat[0], fxHasPat(r, "r") && pat[1]].filter(Boolean).join(" / "))}</option>`).join("")}</optgroup>`).join("")}</select>${x.k === "pct" || x.k === "r" ? `<input type="number" min="0.1" step="any" data-tgi="${n}" data-tgk="v" value="${x.v}" aria-label="Exit ${n + 1}: ${x.k === "pct" ? "% above the entry" : "multiple of the risk"}" style="width:64px;flex:none"/><span class="hint" style="margin:0">${x.k === "pct" ? "%" : "R"}</span>` : ""}<button type="button" class="btn small ghost" data-tgdel="${n}" aria-label="Remove exit ${n + 1}" title="Remove this exit">×</button></div>`).join("")}<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><button type="button" class="btn small" id="fxTgtAdd" title="Sell a share of the position at a level, or at a distance from the entry">+ Add exit</button>${(tot => (!A.target ? `<span class="hint" style="margin:0">No exit: a trade is stopped or stays open.</span>` : tot === 100 ? "" : `<span class="hint" style="margin:0">${tot > 100 ? `${tot}% in total: the furthest exits sell what is left.` : `${tot}% sold at exits, ${+(100 - tot).toFixed(1)}% runs until the stop.`}</span>`))(+((A.target || {}).exits || []).reduce((m, x) => m + (+x.sh || 0), 0).toFixed(1))}</div></div></details>${A.stop ? `${sec("M", "Management", sumM)}<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${fxMgmtCtl(A, rows, pat, selCss, A.stop, "fxstop")}</div></details>` : "" /* it moves the stop: nothing to manage without one */}</details>${tabs}${hist && fxTab === "ticker" ? hist.bar : ""}${fxM.scan && fxTab === "scan" ? fxM.scan.html(v) : ""}${fxM.bt && fxTab === "bt" ? fxM.bt.html(v) : ""}${hist ? hist.body : ""}`;
  fxStBind(v);
  if (fxM.scan) fxM.scan.bind(v);
  if (fxM.bt) fxM.bt.bind(v);
  (b => ((b.onclick = e => e.stopPropagation()), (b.onchange = () => ((fxS.noSetup = !b.checked), labSave(), fxM.draw()))))(v.querySelector("#fxSetupOn"));
  if (fxS.noSetup) v.querySelectorAll("#fxBtGo, #invFxBtGo").forEach(b => ((b.disabled = true), b.insertAdjacentHTML("afterend", `<span class="hint" style="margin:0">Tick Setup to test trades</span>`)));
  v.querySelectorAll('input[name="fxSetup"]').forEach(i => (i.onchange = () => ((fxS.fxSetupI = +i.value), labSave(), fxM.draw())));
  v.querySelectorAll("[data-fxsuon]").forEach(i => (i.onchange = () => ((q => (i.checked ? delete q.off : (q.off = true)))(fxSetups()[+i.dataset.fxsuon]), labSave(), fxM.draw())));
  v.querySelector("#fxSetupNew").onclick = () => (fxSetupAdd(false), fxM.draw());
  v.querySelector("#fxSetupCopy").onclick = () => (fxSetupAdd(true), fxM.draw());
  if (v.querySelector("#fxSetupDel")) v.querySelector("#fxSetupDel").onclick = () => (fxSetupDel(), fxM.draw());
  if (v.querySelector("#fxSetupName")) v.querySelector("#fxSetupName").onchange = e => ((fxSetups()[fxSetupI()].name = e.target.value.trim()), labSave(), fxM.draw());
  v.querySelectorAll("[data-fxtab]").forEach(b => (b.onclick = () => ((fxS.fxTab = b.dataset.fxtab), labSave(), fxM.draw())));
  v.querySelectorAll('input[name="fxEnt"]').forEach(i => (i.onchange = () => fxASet(a => (a.entry = { ...a.entry, type: i.value }))));
  v.querySelectorAll("#fxEntLv").forEach(i => (i.onchange = () => fxASet(a => (([tf, pt]) => (a.entry = { ...a.entry, type: "limit", tf, pt }))(i.value.split("|")))));
  v.querySelectorAll("#fxStopLv").forEach(i => (i.onchange = () => fxASet(a => (([tf, pt]) => (a.stop = { ...a.stop, tf: tf || "", pt: pt || "" }))(i.value.split("|")))));
  v.querySelectorAll("[data-tgi]").forEach(i => (i.onchange = () => fxASet(a => (a.target.exits[+i.dataset.tgi][i.dataset.tgk] = i.dataset.tgk === "k" ? i.value : i.value === "" ? "" : +i.value))));
  v.querySelectorAll("[data-tgdel]").forEach(b => (b.onclick = () => fxASet(a => (a.target.exits.splice(+b.dataset.tgdel, 1), a.target.exits.length || delete a.target))));
  if (v.querySelector("#fxTgtAdd")) v.querySelector("#fxTgtAdd").onclick = () => fxASet(a => (a.target = { exits: [...((a.target || {}).exits || []), { k: fxInPct() ? "pct" : "r", sh: Math.max(0, 100 - ((a.target || {}).exits || []).reduce((m, x) => m + (+x.sh || 0), 0)) || 50 }] }));
  const suSet = f => (f(fxSetups()[fxSetupI()]), labSave(), fxM.draw()); // a setup's own settings (not entry / stop / target)
  if (v.querySelector("#fxStopMin")) v.querySelector("#fxStopMin").onchange = e => suSet(q => (q.stopMin = e.target.value === "" ? "" : Math.max(0, +e.target.value || 0)));
  // the potential rules of this setup: a list (an older single one becomes its first)
  const minSet = f => suSet(q => { const L = fxMins(q).map(m => ({ ...m })); if (!L.length) L.push({ v: "", k: "" }); f(L); q.min = L; });
  v.querySelectorAll("[data-fxmin]").forEach(i => (i.onchange = () => minSet(L => { const m = L[+i.dataset.fxmin] || (L[+i.dataset.fxmin] = { v: "", k: "" }); if (i.dataset.k === "k") m.k = i.value; else { m.v = i.value === "" ? "" : Math.max(0, +i.value || 0); m.k = m.k || v.querySelector(`select[data-fxmin="${i.dataset.fxmin}"]`).value; } })));
  v.querySelectorAll("[data-fxmindel]").forEach(b => (b.onclick = () => minSet(L => L.splice(+b.dataset.fxmindel, 1))));
  if (v.querySelector("#fxMinAdd")) v.querySelector("#fxMinAdd").onclick = () => minSet(L => L.push({ v: "", k: "" }));
  if (v.querySelector("#fxScaleOn")) v.querySelector("#fxScaleOn").onchange = e => suSet(S => (e.target.checked ? (S.scale = true) : delete S.scale));
  if (v.querySelector("#fxScaleBE")) v.querySelector("#fxScaleBE").onchange = e => suSet(S => (S.scaleBE = e.target.value === "1"));
  if (v.querySelector("#fxScaleMax")) v.querySelector("#fxScaleMax").onchange = e => suSet(S => (S.scaleMax = Math.max(1, +e.target.value | 0)));
  v.querySelectorAll("[data-bei]").forEach(i => (i.onchange = () => fxASet(a => (a.stop.be[+i.dataset.bei][i.dataset.bek] = i.dataset.bek === "k" ? i.value : +i.value))));
  v.querySelectorAll("[data-bedel]").forEach(b => (b.onclick = () => fxASet(a => a.stop.be.splice(+b.dataset.bedel, 1))));
  if (v.querySelector("#fxBeAdd")) v.querySelector("#fxBeAdd").onclick = () => fxASet(a => a.stop.be.push({ k: fxInPct() ? "pct" : "r" }));
  v.querySelectorAll("[data-fxstop]").forEach(i => (i.onchange = () => fxASet(a => (a.stop = { ...a.stop, [i.dataset.fxstop]: i.tagName === "SELECT" ? i.value : +i.value || 0 }))));
  v.querySelectorAll("[data-fxent]").forEach(i => (i.onchange = () => fxASet(a => (a.entry = { ...a.entry, [i.dataset.fxent]: i.tagName === "SELECT" ? i.value : +i.value || 0 }))));
  v.querySelectorAll('input[name="fxDir"]').forEach(i => (i.onchange = () => fxASet(a => (a.dir = i.checked ? +i.value : 0)) /* click the ticked one again: neither, both sides */));
  v.querySelectorAll("[data-fxadd]").forEach(b => (b.onclick = () => ((fxRowNew = b.dataset.fxadd), fxASet(a => a.rows.push({ tf: b.dataset.fxadd, zones: [], ...(fxM.key === "fx" ? { first: true } : {}) })), (fxRowNew = null))));
  v.querySelectorAll("[data-fxon]").forEach(b => ((b.onclick = e => e.stopPropagation()), (b.onchange = () => fxASet(a => (r => (b.checked ? delete r.off : (r.off = true)))(a.rows.find(r => r.tf === b.dataset.fxon))))));
  v.querySelectorAll("[data-fxdel]").forEach(b => (b.onclick = e => (e.preventDefault(), fxASet(a => (a.rows = a.rows.filter(r => r.tf !== b.dataset.fxdel))))));
  const zEdit = (b, f) => fxASet(a => (r => f(r, (r.zones ||= [])))(a.rows.find(q => q.tf === (b.dataset.fxz || b.dataset.fxzadd || b.dataset.fxzdel))));
  v.querySelectorAll("[data-fxz]").forEach(i => (i.onchange = () => zEdit(i, (r, Z) => ((z, st) => ((z.n = st === "n" || st === "o"), (z.h = st === "h" || st === "r" || st === "o"), (z.x = st === "x" || st === "r")))(Z.find(z => z.z === i.dataset.z), i.value))));
  v.querySelectorAll("[data-fxzadd]").forEach(b => (b.onclick = () => zEdit(b, (r, Z) => Z.push({ z: b.dataset.z, h: true })))); // a new zone starts as Holding
  v.querySelectorAll("[data-fxzdel]").forEach(b => (b.onclick = () => zEdit(b, r => (r.zones = r.zones.filter(z => z.z !== b.dataset.z)))));
  v.querySelectorAll("[data-fxr]").forEach(
    i =>
      (i.onchange = () =>
        fxASet(a => {
          const r = a.rows.find(q => q.tf === i.dataset.fxr),
            k = i.dataset.k,
            num = k === "ms" || k === "trend" || k === "som";
          if (k === "any") r.any = !!i.value;
          else if (i.tagName === "SELECT") r[k] = k === "ib" ? (i.value === "cw" ? null : { cb: i.value.includes("cb"), ww: i.value.includes("ww") }) : num ? +i.value : i.value;
          else if (k === "fib") r.fib = i.value === "" ? "" : Math.min(99, Math.max(1, +(+i.value).toFixed(2) || 61.8));
          else if (k === "cleg" || k === "rleg" || k === "csize" || k === "rsize" || k === "back") r[k] = i.value === "" ? "" : Math.max(1, Math.round(+i.value || 0));
          else if (k === "look") r.look = i.value === "" ? "" : Math.max(5, Math.round(+i.value || 0));
          else if (k === "ib") r.ib = i.dataset.v === "cw" ? null : { ...r.ib, [i.dataset.v]: i.checked }; // the last two can go together; the first stands alone
          else if (i.dataset.v != null) r[k] = !i.checked ? (num ? 0 : "") : num ? +i.dataset.v : i.dataset.v;
          else r[k] = i.checked;
          if (r.outer === false && !r.inner) r[k === "outer" ? "inner" : "outer"] = true; // one of the two stays ticked
        }))
  );
  if (hist) {
    if (listY && v.querySelector(".invscanlist")) v.querySelector(".invscanlist").scrollTop = listY;
    fxHistoryBind(v, signed);
  }
  return;
  labPhCol();
  const pairs = labPairList();
  const strat = labSel.view === "strat";
  v.innerHTML = `<div class="row" style="gap:6px;margin-bottom:12px">${[
    ["phases", "Blueprint"],
    ["strat", "Strategies"],
    ["sit", "Situations"],
    ["check", "Journal check"],
  ]
    .map(([k, l]) => `<button type="button" class="btn small ${(labSel.view || "phases") === k ? "" : "ghost"}" data-labview="${k}">${l}</button>`)
    .join("")}<span class="hint" id="labData" style="margin:0 0 0 auto;align-self:center"></span></div>
  ${labSel.view === "check" ? labChkView(signed) : labSel.view === "sit" ? labSitView() : strat ? labStratView(signed) : `<div class="panel"><span class="eyebrow">Lab</span><h2>Blueprint on price history</h2>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
      <div style="flex:1;min-width:260px;max-width:520px">${labPairsPick(labSel.pairs)}</div>
      <button type="button" class="btn" id="labGo" ${labBusy || !signed || !labSel.pairs.length ? "disabled" : ""}>${labSel.pairs.every(p => labResAll[p]) ? "Refresh" : "Load"}</button>
      <span class="hint" id="labBusy" style="margin:0">${esc(labBusy)}</span>
    </div>
    ${labErr ? `<p class="hint" style="color:#e5484d">${esc(labErr)}</p>` : ""}
    ${!signed ? `<p class="hint">Sign in to load candles.</p>` : `<p class="hint">Candles come from the Lab's shared data account, never from your own cTrader accounts, and are kept in this browser, so the next load only fetches what is new.</p>`}</div>
  ${labView()}`}`;
  v.querySelectorAll("[data-labview]").forEach(
    b =>
      (b.onclick = () => {
        labSel.view = b.dataset.labview;
        labWin = null;
        labCog = false;
        labMark = null;
        labSave();
        fxM.draw();
      })
  );
  if (signed && !labDataP) labDataP = labDataLoad();
  labDataShow();
  if (strat) return labStratBind();
  if (labSel.view === "sit") return labSitBind();
  if (labSel.view === "check") return labChkBind();
  // the ticked pairs (the same picker as a strategy's pairs); Load runs them
  labPairsBind(() => labSel.pairs, ps => (labSel.pairs = ps));
  $("#labGo").onclick = () => labLoad();
  // Open chart: one pair at a time; switching pairs keeps the same dates in view
  v.querySelectorAll("[data-labchart]").forEach(
    b =>
      (b.onclick = () => {
        const p = b.dataset.labchart;
        if (labSel.chart === p) return (labSel.chart = null), labSave(), fxM.draw();
        const t = labRes && labRes.test && labWin ? labRes.test.bars[Math.max(0, Math.min(labRes.test.bars.length - 1, Math.round(labWin.i0)))].t : null,
          n = labWin && labWin.n;
        labSel.chart = p;
        labSave();
        labWin = null;
        const R = labResAll[p];
        if (t != null && R) {
          const i = R.test.bars.findIndex(x => x.t >= t);
          labWin = { i0: i < 0 ? R.test.bars.length - 1 : i, n };
        }
        fxM.draw();
      })
  );
  labChartPanelBind();
}

// the chart panel's controls (labChartPanel)
function labChartPanelBind() {
  const v = $("#view-lab");
  labChartBind();
  v.querySelectorAll("[data-ind]").forEach(
    el =>
      (el.onchange = () => {
        const k = el.dataset.ind,
          val = el.type === "checkbox" ? el.checked : el.type === "number" ? +el.value : el.value;
        labSel.ind = { ...(labSel.ind || {}), [k]: val };
        labSave();
        labPhCol();
        if (["pcColor", "avgLen", "bodyMult", "distMult", "fibSrc"].includes(k)) {
          const w = labWin;
          labRunAll();
          labWin = w; // a rules setting re-runs the engine; keep the view where it is
        }
        labRender();
      })
  );
  const fb = $("#labFull");
  if (fb) fb.onclick = () => labFullSet(!labFull);
  const cog = $("#labCog");
  if (cog)
    cog.onclick = () => {
      labCog = !labCog;
      labRender();
    };
  v.querySelectorAll("[data-cogtab]").forEach(el => (el.onchange = () => ((labCogTab = el.value), labRender())));
  const cx = $("#labCogX");
  if (cx) cx.onclick = () => ((labCog = false), labRender());
  const ir = $("#labIndReset");
  if (ir)
    ir.onclick = () => {
      labSel.ind = {};
      labSave();
      labPhCol();
      labRunAll();
      labRender();
    };
  v.querySelectorAll("[data-labspan]").forEach(
    b =>
      (b.onclick = () => {
        labSel.span = +b.dataset.labspan;
        labWin = null;
        localStorage.setItem("tj-lab", JSON.stringify(labSel));
        labRender();
      })
  );
}

/* ---------- strategies: cards (private docs, kind "strategy"), run, results ---------- */
const LAB_TFN = { W1: "Weekly", D1: "Daily", H4: "4H", H2: "2H", H1: "1H" };
// The menu shows only what the Lab can recognise today; it grows as the plan's blocks get definitions.
// Every card is read in this simple shape (fields it does not show are reset to the defaults).
// indicator values that are strategy choices (lookback, FC levels), saved with the strategy; the phase rules come from ⚙
const labIndOf = (c = {}) => {
  const I = labInd(),
    i = c.ind || {},
    v = (k, d) => (i[k] != null ? i[k] : d);
  return { lookback: v("lookback", c.lookback > 0 ? c.lookback : null), fcA: 27, fcB: 68 }; // the FCs are fixed at −27 / −68 (user, 2026-12-05)
};
// A strategy follows the user's plan (2026-12-05): the weekly market structure sets the direction, a weekly phase
// filter, then a setup:
//  "wzone":  price touches a weekly zone: the FS of a weekly BM / BW (only while it lies within the Blueprint's 61.8
//            zone), the Blueprint 61.8 or the 100;
//  "wdaily": a daily BM / BW with the weekly MS retraces to its FS or 100.
// Entry = a limit at the zone level touched, one trade per level (FS and 100 each). Stop, take profit and break-even sit
// on key levels of any timeframe. c.pats = the Patterns timeframes (settings: swings, lookback) whose levels can be used.
const LAB_KINDS = { wzone: "Weekly zone", wdaily: "Weekly - Daily" };
const LAB_ZONE = { wzone: [["fs", "FS (within the 61.8)"], ["61.8", "61.8"], ["100", "100"]], wdaily: [["fs", "Daily FS"], ["100", "Daily 100"]] };
// Structure (user's plan): outer = the market structure swings, inner = the line chart (closes). The Blueprint fib is outer
// only, so with inner the zone's FS and 100 come from the inner weekly pattern; phase 3 never takes an inner structure.
const LAB_STRUCT = { outer: "Outer", inner: "Inner" };
const LAB_MSC = [["D1", "Daily MS"], ["H4", "4H MS"], ["H1", "1H MS"]]; // optional market structure conditions besides the weekly direction
const LAB_SUBTFS = ["D1", "H4", "H1"]; // the timeframes below the weekly, each with its own swings, Market Structure, Fib and Patterns
// Swings per timeframe (c.src: { D1: "line" }; unset = outer). The weekly's is the setup's Inner / outer (c.setup.struct).
// Patterns and Fib on a timeframe both use its swings. Older cards: a Patterns row's own swings, and a Weekly - Daily
// setup's Inner / outer, which used to pick the daily pattern's swings.
function labSrcOf(c) {
  const out = {};
  if (c.src) LAB_SUBTFS.forEach(tf => c.src[tf] === "line" && (out[tf] = "line"));
  else {
    labPatsOf(c).forEach(p => LAB_SUBTFS.includes(p.tf) && p.src === "line" && (out[p.tf] = "line"));
    if (c.setup && c.setup.kind === "wdaily" && c.setup.struct === "inner") out.D1 = "line";
  }
  return out;
}
const labSrc = (c, tf) => (tf === "W1" ? (labInner(c) ? "line" : "ms") : (c.src || {})[tf] === "line" ? "line" : "ms");
const LAB_TREND = [["With", "✓ With"], ["Against", "✗ Against"], ["Neutral", "↔ Neutral"]]; // weekly trend (2 HH / 2 LL in a row) vs the trade
const labInner = c => c.setup.struct === "inner";
const labSetupTf = c => (c.setup.kind === "wdaily" ? "D1" : "W1");
const labNeedPats = c => (c.setup.kind === "wdaily" ? ["D1"] : c.setup.levels.includes("fs") || (labInner(c) && c.setup.levels.includes("100")) ? ["W1"] : []);
// the Patterns timeframes: the setup's own first, then the ones added for stop / take profit levels
const labPats = c => {
  const need = labNeedPats(c).filter(tf => !c.pats.some(p => p.tf === tf)).map(tf => ({ tf }));
  return [...need, ...c.pats].sort((a, b) => LAB_MS_TFS.indexOf(a.tf) - LAB_MS_TFS.indexOf(b.tf));
};
// an older card (indicator criteria and entry levels) in the setup shape
function labSetupOf(c) {
  if (c.setup)
    return {
      kind: LAB_KINDS[c.setup.kind] ? c.setup.kind : "wzone",
      struct: c.setup.struct === "inner" ? "inner" : "outer",
      phase: [...(c.setup.phase || [])],
      levels: [...(c.setup.levels || ["fs", "100"])],
      ms: Object.fromEntries(LAB_MSC.map(([tf]) => [tf, [...((c.setup.ms || {})[tf] || [])]]).filter(([, v]) => v.length)),
      // only when set, so strategies saved before the trend filter keep their last run (its key)
      ...((c.setup.trend || {}).W1 && c.setup.trend.W1.length ? { trend: { W1: [...c.setup.trend.W1] } } : {}),
    };
  const E = c.entry || {},
    refs = (E.levels || []).map(String),
    crit = Array.isArray(c.crit) ? c.crit : [],
    bpc = crit.find(x => x.type === "blueprint"),
    phase = (bpc && bpc.on !== false && bpc.when && bpc.when.phase) || (c.steps && c.steps[0] && c.steps[0].phase) || [],
    daily = refs.some(r => r.startsWith("patterns@D1:")),
    lv = refs.map(r => r.split(":").pop()).filter(k => ["fs", "61.8", "100"].includes(k));
  const pr = (Array.isArray(c.crit) ? c.crit : []).find(x => x.type === "patterns"),
    r0 = pr && (pr.rows || [pr]).find(r => r.tf === (daily ? "D1" : "W1"));
  return { kind: daily ? "wdaily" : "wzone", struct: r0 && r0.src === "line" ? "inner" : "outer", phase: [...phase], ms: {}, levels: [...new Set(lv.length ? lv : ["fs", "100"])].filter(k => daily ? k !== "61.8" : true) };
}
function labPatsOf(c) {
  if (Array.isArray(c.pats)) return c.pats.map(p => ({ tf: p.tf, ...(p.src ? { src: p.src } : {}), ...(p.look > 0 ? { look: p.look } : {}) }));
  const pc = (Array.isArray(c.crit) ? c.crit : []).find(x => x.type === "patterns");
  return pc ? (pc.rows || (pc.tf ? [pc] : [])).map(r => ({ tf: r.tf, ...(r.src ? { src: r.src } : {}), ...(r.look > 0 ? { look: r.look } : {}) })) : [];
}
// A strategy's trade sits on key levels: stop, take profit and break-even are each a level "indicator:key" (e.g.
// "blueprint:fc1", "patterns@D1:100"). Older cards had bare keys: those belong to the model's indicator.
const labRef = (k, trig) => {
  const x = String(k);
  return x.includes(":") ? x : `${trig === "pattern" ? "patterns" : "blueprint"}:${x}`;
};
const labSimple = (c = {}) => {
  const X = c.exit || {},
    S = c.stop || {},
    E = c.entry || {},
    trig = E.trigger,
    pat = trig === "pattern",
    p0 = labPatsOf(c)[0],
    // an older plain "patterns:" level = that card's own (first) Patterns timeframe
    ref = k => (r => (p0 && r.startsWith("patterns:") ? `patterns@${p0.tf}${r.slice(8)}` : r))(labRef(k, trig));
  return labFixRefs({
    name: c.name || "New strategy",
    pairs: c.pairs && c.pairs.length ? c.pairs : ["EURUSD"],
    from: c.from || "2020-06-01",
    to: c.to || "",
    ...(c.period ? { period: c.period } : {}),
    ind: labIndOf(c),
    setup: labSetupOf(c),
    pats: labPatsOf(c).map(({ src, ...p }) => p), // swings are per timeframe now (src)
    ...(Object.keys(labSrcOf(c)).length ? { src: labSrcOf(c) } : {}),
    ...(c.lvTf ? { lvTf: { ...c.lvTf } } : {}),
    entry: { overlap: !!E.overlap },
    stop: { kind: ["rr", "level", "pips"].includes(S.kind) ? S.kind : "rr", level: ref(S.level || "100"), buffer: S.buffer != null ? S.buffer : 2, pips: S.pips || 30 },
    exit: { target: X.target === "r" ? "r" : ref(X.target || (pat ? "top" : "fc1")), rr: X.rr || 3, r: X.r || (pat ? 2 : 3), minR: X.minR > 0 ? X.minR : null, beMode: X.beMode || (pat || X.be === null ? "off" : "r"), be: X.be > 0 ? X.be : 1, beLevel: ref(X.beLevel || (pat ? "top" : "boc")) },
  });
};
// the card the runner takes: the setup as entry levels on the Blueprint / Patterns, direction from the weekly MS
function labRunCard(c) {
  const S = c.setup,
    inner = labInner(c),
    lv = S.kind === "wdaily" ? S.levels.map(k => `patterns@D1:${k}`) : S.levels.map(k => (k === "fs" || (inner && k === "100") ? `patterns@W1:${k}` : `blueprint:${k}`)),
    // with inner, phase 3 is out (no phase ticked = any: 1, 2 and 4)
    phase = inner ? (S.phase.length ? S.phase : [1, 2, 3, 4]).filter(n => n !== 3) : [...S.phase],
    ms = Object.fromEntries([
      ...Object.entries(S.ms || {}).filter(([, v]) => v.length).map(([tf, v]) => [`s:${tf}`, [...v]]),
      ...Object.entries(S.trend || {}).filter(([, v]) => v.length).map(([tf, v]) => [`t:${tf}`, [...v]]),
    ]);
  return {
    ...c,
    dirFrom: "ms",
    steps: [{ tf: "W1", phase }],
    crit: [
      // the setup's own pattern takes its swings from the structure choice
      { type: "patterns", on: false, rows: labPats(c).map(p => ({ ...p, src: labSrc(c, p.tf), when: {} })) },
      { type: "fib", on: false, rows: LAB_SUBTFS.map(tf => ({ tf, src: labSrc(c, tf) })) },
      ...(Object.keys(ms).length ? [{ type: "structure", on: true, when: ms }] : []),
    ],
    entry: { tf: "W1", trigger: "level", type: "level", levels: lv, overlap: c.entry.overlap, perLevel: true, in618: S.kind === "wzone" },
  };
}
// level names, with the strategy's own FC values
const labLvName = (k, ind) => ({ boc: "BOC", 61.8: "61.8", 100: "100", ext: "0 (extreme wick)", fc1: `−${ind.fcA} FC`, fc2: `−${ind.fcB} FC`, fs: "FS", top: "leg 3 high / low" })[k] || k;
const LAB_EXTRA = { blueprint: ["ext"], fib: ["ext"], patterns: ["top"] }; // stop / take profit / break-even only
const LAB_SETUP = { blueprint: "Fib", fib: "Fib", patterns: "Patterns BM / BW" }; // "blueprint" levels = the weekly fib (the Fib indicator)
const labIndName = t => (t === "blueprint" ? "Fib" : Backtest.IND[t] ? Backtest.IND[t].name : t);
// The setups a trade's levels can come from: the weekly Fib (the Blueprint's: "blueprint"), the Fib on every lower timeframe
// ("fib@D1") and each Patterns timeframe ("patterns@D1")
const labSetups = c => [{ id: "blueprint", type: "blueprint" }, ...LAB_SUBTFS.map(tf => ({ id: `fib@${tf}`, type: "fib" })), ...labPats(c).map(p => ({ id: `patterns@${p.tf}`, type: "patterns" }))];
// "Patterns 4H" (setup: "Patterns 4H BM / BW"); a plain "patterns" (older trades) is just "Patterns"
const labSetupName = (id, setup) => {
  const [t, tf] = String(id).split("@");
  return `${setup && LAB_SETUP[t] ? LAB_SETUP[t].replace(/^(\S+)/, `$1${tf ? " " + LAB_TFN[tf] : ""}`) : labIndName(t) + (tf ? " " + LAB_TFN[tf] : "")}`;
};
// a setup's timeframe: the Blueprint's own (weekly), a Patterns one's ("patterns@D1")
const labTfOf = id => (String(id).includes("@") ? String(id).split("@")[1].split(":")[0] : Backtest.IND[String(id).split(":")[0]] ? Backtest.IND[String(id).split(":")[0]].tf : null);
const labTfList = c => [...new Set(labSetups(c).map(s => labTfOf(s.id)))].sort((a, b) => LAB_MS_TFS.indexOf(a) - LAB_MS_TFS.indexOf(b));
// the timeframe a part of the trade (target, stop, be) is based on: its choice (c.lvTf), else its level's, else the first
const labPartRef = (c, k) => (k === "target" ? (c.exit.target !== "r" ? c.exit.target : null) : k === "stop" ? c.stop.level : c.exit.beLevel);
function labPartTf(c, k) {
  const tfs = labTfList(c),
    pick = (c.lvTf || {})[k],
    ref = labPartRef(c, k),
    own = ref ? labTfOf(ref) : null;
  return tfs.includes(pick) ? pick : tfs.includes(own) ? own : tfs[0];
}
const labLvOpts = c => labSetups(c).flatMap(s => [...Backtest.IND[s.type].levels.map(L => L.k), ...(LAB_EXTRA[s.type] || [])].map(k => `${s.id}:${k}`));
// an older "patterns:key" level = the first Patterns timeframe's
const labNormRef = (c, r) => {
  if (typeof r !== "string" || !(r === "patterns" || r.startsWith("patterns:"))) return r;
  const p = labPats(c)[0];
  return p ? `patterns@${p.tf}${r.slice(8)}` : r;
};
const labRefName = (ref, ind) => {
  const [t, k] = String(ref).split(":");
  return `${labSetupName(t)} ${labLvName(k, ind)}`;
};
// a level whose timeframe is gone can't be used: fall back to the first level
function labFixRefs(c) {
  const X = c.exit,
    S = c.stop,
    nr = r => labNormRef(c, r);
  X.target = nr(X.target);
  X.beLevel = nr(X.beLevel);
  S.level = nr(S.level);
  const all = labLvOpts(c);
  if (X.target !== "r" && !all.includes(X.target)) X.target = all.find(r => r === "blueprint:fc1") || all[0];
  if (X.target === "r" && S.kind === "rr") S.kind = "pips";
  if (!all.includes(S.level)) S.level = all[0];
  if (!all.includes(X.beLevel)) X.beLevel = all[0];
  return c;
}
const labNewCard = () => labSimple();
let labBtProg = { pair: 0, all: 0, pairName: "", count: "" }, // progress of the running test, 0..1
  labCard = null, // the card being edited (a copy)
  labCardId = null, // its doc id, null = not saved yet
  labBt = null, // last run: { key, trades, sum, perPair, skipped }
  labBtBusy = "";
const labStrats = () => docs.filter(d => d.kind === "strategy").sort((a, b) => (a.name || "").localeCompare(b.name || ""));
const labCardKey = c => JSON.stringify(c);
// a run is out of date when the strategy or the chart's ⚙ phase rules changed
const labRunKey = c => labCardKey(c) + JSON.stringify(labEngOpts());

// pairs dropdown: checkboxes grouped by the first currency (styled like the trade form's account picker)
let labPairsOpen = false;
function labPairsPick(sel) {
  const all = labPairList(),
    on = new Set(sel),
    groups = [...new Set(all.map(p => p.slice(0, 3)))],
    box = v => `<span class="box for">${v ? "✓" : ""}</span>`,
    sum = !sel.length ? `<span class="ph">Pick pairs</span>` : sel.length === all.length ? `All ${all.length} pairs` : sel.length <= 6 ? esc(sel.join(", ")) : `${esc(sel.slice(0, 5).join(", "))} +${sel.length - 5}`;
  return `<div class="lcms" style="position:relative">
    <button type="button" class="ms-field" id="lcPairsBtn" aria-expanded="${labPairsOpen}" aria-haspopup="listbox"><span style="font-size:14px">${sum}</span><span class="hint" style="margin:0 0 0 auto;padding-right:4px">${sel.length} of ${all.length} · choose</span><span class="caret" style="font-size:16px;color:var(--ink)">▾</span></button>
    ${labPairsOpen ? `<ul class="ms-list" id="lcPairsList" role="listbox" aria-multiselectable="true" style="max-height:340px;overflow:auto">
      <li data-lcpk="*" aria-selected="${sel.length === all.length}">${box(sel.length === all.length)}<b>All pairs</b><em>${sel.length} of ${all.length}</em></li>
      ${groups
        .map(g => {
          const ps = all.filter(p => p.startsWith(g)),
            n = ps.filter(p => on.has(p)).length;
          return `<li class="ms-grp" data-lcpk="${g}*" style="cursor:pointer" title="Select or clear all ${g} pairs">${g} <em>${n} / ${ps.length}</em></li>${ps.map(p => `<li data-lcpk="${p}" role="option" aria-selected="${on.has(p)}">${box(on.has(p))}${p}</li>`).join("")}`;
        })
        .join("")}</ul>` : ""}
  </div>`;
}
// the pairs picker of the Blueprint page and Situations: get / set the ticked pairs, saved with the Lab's settings
function labPairsBind(get, set) {
  const v = $("#view-lab"),
    pb = $("#lcPairsBtn");
  if (pb) pb.onclick = () => ((labPairsOpen = !labPairsOpen), labRender());
  v.querySelectorAll("[data-lcpk]").forEach(
    li =>
      (li.onclick = () => {
        const k = li.dataset.lcpk,
          all = labPairList(),
          cur = new Set(get()),
          ps = k === "*" ? all : k.endsWith("*") ? all.filter(p => p.startsWith(k.slice(0, -1))) : [k],
          allOn = ps.every(p => cur.has(p));
        ps.forEach(p => (allOn ? cur.delete(p) : cur.add(p)));
        set(all.filter(p => cur.has(p)).concat([...cur].filter(p => !all.includes(p))));
        labSave();
        const st = $("#lcPairsList").scrollTop;
        labRender();
        const l = $("#lcPairsList");
        if (l) l.scrollTop = st;
      })
  );
}
// clicks outside the open pairs list close it
document.addEventListener("click", e => {
  if ((labPairsOpen || labYearsOpen) && e.target.isConnected && !e.target.closest(".lcms")) { // a re-rendered list item is no longer in the page
    labPairsOpen = labYearsOpen = false;
    labSave(); // Situations' period ticks are saved here
    if (tab === "lab") labRender();
  }
});

// a labelled progress bar; labProgSet moves it without re-rendering the page
const labProgBar = (id, l, v, txt) => `<div style="display:grid;grid-template-columns:72px 1fr 110px;gap:10px;align-items:center">
  <span class="hint" style="margin:0">${l}</span>
  <div role="progressbar" aria-label="${l} progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(v * 100)}" style="height:6px;border-radius:99px;background:var(--line);overflow:hidden"><div id="${id}" style="height:100%;width:${(v * 100).toFixed(1)}%;background:var(--accent);transition:width .3s"></div></div>
  <span class="hint num" id="${id}T" style="margin:0;text-align:right">${esc(txt)} · ${Math.round(v * 100)}%</span></div>`;
function labProgSet(id, v, txt) {
  const b = $("#" + id),
    t = $("#" + id + "T");
  if (b) {
    b.style.width = (v * 100).toFixed(1) + "%";
    b.parentNode.setAttribute("aria-valuenow", Math.round(v * 100));
  }
  if (t) t.textContent = `${txt} · ${Math.round(v * 100)}%`;
}

// last-run summary per strategy for the start screen (read from this browser once)
let labRuns = null;
function labRunsLoad() {
  if (labRuns) return;
  labRuns = {};
  Promise.all(labStrats().map(d => labGet("bt|" + d.id).then(b => b && (labRuns[d.id] = { sum: Backtest.summary(b.trades), at: b.at, stale: b.key !== labRunKey(labSimple(d.card)) }))))
    .then(() => tab === "lab" && labSel.view === "strat" && !labSel.stratOpen && labRender())
    .catch(() => {});
}
function labStratFront() {
  labRunsLoad();
  const left = labRunLeft();
  const card = d => {
    const c = labSimple(d.card),
      r = labRuns[d.id],
      s = r && r.sum;
    return `<div class="projwrap"><button type="button" class="proj" data-lcopen="${d.id}">
      <div class="row spread"><h3>${esc(d.name || "Untitled")}</h3>${r && r.stale ? `<span class="pill warn" title="The strategy or the phase rules changed since its last run">Changed</span>` : ""}</div>
      <span class="meta">${esc(`${LAB_KINDS[c.setup.kind]}: ${(LAB_ZONE[c.setup.kind] || []).filter(([k]) => c.setup.levels.includes(k)).map(([, l]) => l.replace(" (within the 61.8)", "")).join(" / ") || "no level"}`)} · ${c.pairs.length === labPairList().length ? "All pairs" : c.pairs.length <= 3 ? esc(c.pairs.join(", ")) : c.pairs.length + " pairs"} · ${c.period ? esc(labPeriodText(c)) : `${esc(c.from || "…")} → ${esc(c.to || "now")}`}</span>
      <span class="nums">${s ? `<span>${s.n} trades</span><span>${fmtP(s.winRate)}</span><span class="${s.avgR > 0 ? "pos" : s.avgR < 0 ? "neg" : ""}">${fmtR(s.avgR)}</span><span class="${s.totalR > 0 ? "pos" : s.totalR < 0 ? "neg" : ""}">${fmtR(s.totalR)}</span><span class="neg" title="Max drawdown">DD ${fmtR(-s.maxDD)}</span>` : `<span>Not run yet</span>`}</span></button></div>`;
  };
  return `${left ? labLeftBanner(left) : ""}<section class="desk">
    <div class="row spread"><h2><span>Lab</span> strategies</h2><button type="button" class="btn" data-lcnew>New strategy</button></div>
    <p class="hint" style="margin:0">Each strategy is a set of rules tested on candle history. Open one to change its settings, run it on more pairs and go through its trades. Strategies are saved privately with your journal; test results stay in this browser.</p>
    <div class="projects">${labStrats().map(card).join("")}<button type="button" class="proj new" data-lcnew>+ New strategy</button></div></section>`;
}
const labLeftBanner = left => `<div class="panel" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span>The test of <b>${esc(left.card.name)}</b> on ${left.card.pairs.length} pairs stopped before it finished. Candles already downloaded are kept.</span><span class="fhr"><button type="button" class="btn small" id="lcResume">Continue</button><button type="button" class="btn small ghost" id="lcResumeNo">Dismiss</button></span></div>`;

// the Trade section: Entry, Take profit and Stop loss, every level from the switched-on indicators
function labTradeForm(c, f, fd, num) {
  // grid groups use auto-fill (not auto-fit): a group with one field keeps it field-sized; row groups size to their buttons
  const grp = (t, body, row, first) => `<div style="${first ? "" : "margin-top:14px;padding-top:12px;border-top:1px solid var(--line)"}"><h4 style="margin:0 0 8px;font-size:14px">${t}</h4><div ${row ? `style="display:flex;flex-wrap:wrap;gap:16px 28px"` : `class="fields" style="grid-template-columns:repeat(auto-fill,minmax(min(100%,180px),1fr))"`}>${body}</div></div>`,
    S = c.stop,
    X = c.exit,
    all = labSetups(c).map(s => s.id), // the setups: Blueprint, each Patterns timeframe
    tfs = labTfList(c),
    // take profit, stop and break-even each pick a timeframe first; their levels are that timeframe's
    tfOf = k => labPartTf(c, k),
    tfSel = k => (tfs.length > 1 ? f("Timeframe", `<select data-lctfsel="${k}">${tfs.map(t => `<option value="${t}" ${tfOf(k) === t ? "selected" : ""}>${LAB_TFN[t]}</option>`).join("")}</select>`) : ""),
    onTf = k => all.filter(t => labTfOf(t) === tfOf(k)),
    // a level picker: the timeframe's levels, grouped per indicator
    lvSel = (k, cur, extra = [], part = k) => `<select data-lc="${k}">${extra.map(([v, l]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(l)}</option>`).join("")}${onTf(part)
      .map(t => `<optgroup label="${esc(labIndName(t.split("@")[0]))}">${labLvOpts(c).filter(r => r.startsWith(t + ":")).map(r => `<option value="${esc(r)}" ${r === cur ? "selected" : ""}>${esc(labLvName(r.split(":")[1], c.ind))}</option>`).join("")}</optgroup>`)
      .join("")}</select>`,
    plain = (k, opts, cur) => `<select data-lc="${k}">${opts.map(([v, l]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  return (
    grp(
      "Take profit",
      `${tfSel("target")}${f("Take profit", lvSel("exit.target", X.target, S.kind === "rr" ? [] : [["r", "Fixed R"]], "target"))}
      ${X.target === "r" && S.kind !== "rr" ? f("Take profit (R)", num("exit.r", X.r, 0.1, 0.1)) : ""}
      ${S.kind !== "rr" ? f("Skip if reward below (R)", num("exit.minR", X.minR, 0, 0.1, "off")) : ""}`,
      false,
      true
    ) +
    grp(
      "Stop loss",
      `${f("Stop", plain("stop.kind", [["rr", "From the take profit"], ["level", "Beyond a level"], ["pips", "Fixed pips"]], S.kind))}
      ${S.kind === "rr" ? f("Take profit is (R)", num("exit.rr", X.rr, 0.5, 0.5)) : S.kind === "level" ? `${tfSel("stop")}${f("Stop level", lvSel("stop.level", S.level, [], "stop"))}${f("Buffer (pips)", num("stop.buffer", S.buffer, 0, 0.5))}` : f("Stop (pips)", num("stop.pips", S.pips, 1, 1))}
      ${f("Break-even", plain("exit.beMode", [["off", "Off"], ["r", "At R"], ["level", "At a level"]], X.beMode))}
      ${X.beMode === "r" ? f("Break-even at (R)", num("exit.be", X.be, 0.1, 0.1)) : X.beMode === "level" ? tfSel("be") + f("Break-even level", lvSel("exit.beLevel", X.beLevel, [], "be")) : ""}`
    ) +
    `<p class="hint" style="margin:12px 0 0">${esc(labExitSummary(c))}</p>`
  );
}

// Analysis: laid out like the trade form's Analysis: Setup on top, then one part per timeframe. Every part has the same
// groups in the same order: Swings (inner / outer), Market structure, Fib, Patterns; the weekly part adds the Blueprint.
let labSubOpen = { W1: true, D1: true, H4: true, H1: true }; // which timeframe parts are open
const LAB_FIBLV = "0 · 61.8 · 100 · BOC · −27 · −68";
function labAnalysisForm(c, f, fd) {
  const S = c.setup,
    chk = (attr, on, l) => `<label class="seg"><input type="checkbox" ${attr} ${on ? "checked" : ""}><span>${l}</span></label>`,
    rad = (name, attr, on, l) => `<label class="seg"><input type="radio" name="${name}" ${attr} ${on ? "checked" : ""}><span>${l}</span></label>`,
    segs = body => `<div class="segs">${body}</div>`,
    note = t => `<span style="display:block;padding:8px 0">${t}</span>`,
    grp = (t, ...fields) => `<div class="wgrp"><span class="wgl">${t}</span><div class="fields">${fields.join("")}</div></div>`,
    opt = l => `${l} <em class="opt">optional</em>`,
    pats = labPats(c),
    need = labNeedPats(c),
    patOf = tf => pats.find(p => p.tf === tf),
    zone = (LAB_ZONE[S.kind] || []).filter(([k]) => S.levels.includes(k)).map(([, l]) => l.replace(" (within the 61.8)", "")),
    ph = labInner(c) ? (S.phase.length ? S.phase : [1, 2, 4]).filter(n => n !== 3) : S.phase,
    lows = v => v.map(x => x.toLowerCase()).join(" / ");
  // Swings: Inner / outer for the timeframe (the weekly's is the setup's)
  const swings = tf =>
    fd(
      "Inner / outer",
      segs(
        Object.entries(LAB_STRUCT)
          .map(([k, l]) => (tf === "W1" ? rad("lc-struct", `data-lcstruct="${k}"`, S.struct === k, l) : rad(`lc-src-${tf}`, `data-lcsrc="${tf}|${k === "inner" ? "line" : "ms"}"`, (labSrc(c, tf) === "line") === (k === "inner"), l)))
          .join("")
      )
    );
  // Patterns on a timeframe: the setup's own, one added for levels (lookback, remove), or a button to add it
  const patterns = tf => {
    const p = patOf(tf),
      own = need.includes(tf),
      i = c.pats.findIndex(x => x.tf === tf),
      look = p && labSrc(c, tf) !== "line" ? f("Lookback (candles)", `<input type="number" min="5" step="1" data-lcplook="${tf}" value="${(i >= 0 && c.pats[i].look) || ""}" placeholder="All history">`) : "",
      retr = S.kind === "wdaily" && tf === "D1" ? fd("BM / BW retraces to", segs(LAB_ZONE.wdaily.map(([k, l]) => chk(`data-lczone="${k}"`, S.levels.includes(k), l)).join(""))) : "";
    if (!p) return grp("Patterns", fd("BM / BW", `<button type="button" class="btn small ghost" data-lcaddtf="pats|${tf}" style="align-self:start">+ Add Patterns ${LAB_TFN[tf]}</button>`));
    return grp("Patterns", retr || fd("BM / BW", note(own ? "Used by the setup" : "FS · 100 · leg 3 high for the stop, take profit, break-even")), look, own ? "" : fd("&nbsp;", `<button type="button" class="btn small ghost" data-lcdel="pats|${tf}" style="align-self:start">✕ Remove</button>`));
  };
  const ms = tf => grp("Market structure", fd(opt("Structure"), segs(["With", "Against"].map(v => chk(`data-lcms="${tf}|${v}"`, (S.ms[tf] || []).includes(v), v === "With" ? "✓ With" : "✗ Against")).join(""))));
  const fib = tf => grp("Fib", fd("Levels", note(`${LAB_FIBLV} <span class="hint" style="margin:0">· for the stop, take profit, break-even</span>`)));
  const sum = tf =>
    (tf === "W1"
      ? [labInner(c) ? "Inner" : "Outer", ph.length ? `Phase ${ph.join(" / ")}` : "Any phase", ((S.trend || {}).W1 || []).length ? `trend ${lows(S.trend.W1)}` : "", S.kind === "wzone" ? `zone ${zone.join(" / ") || "—"}` : ""]
      : [labSrc(c, tf) === "line" ? "Inner" : "Outer", (S.ms[tf] || []).length ? `MS ${lows(S.ms[tf])}` : "", S.kind === "wdaily" && tf === "D1" ? `BM / BW to ${zone.join(" / ") || "—"}` : "", patOf(tf) ? "Patterns" : ""]
    )
      .filter(Boolean)
      .join(" · ");
  const part = (tf, body) => `<details class="subsec" data-lcsub="${tf}" ${labSubOpen[tf] ? "open" : ""}><summary><span>${LAB_TFN[tf]}</span><span class="sumval">${esc(sum(tf))}</span></summary>${body}</details>`;
  const weekly = part(
    "W1",
    grp("Swings", swings("W1")) +
      grp("Blueprint", fd(opt("Weekly phase"), segs([1, 2, 3, 4].map(n => chk(`data-lcph="${n}"`, S.phase.includes(n), n)).join(""))), f("Lookback (weeks)", `<input type="number" min="5" step="1" data-lc="ind.lookback" value="${c.ind.lookback ?? ""}" placeholder="All history" title="At every candle the weekly phases start this many weeks back, like the indicator's Start N weeks back.">`)) +
      grp("Market structure", fd("Structure", note(`Sets the direction <span class="hint" style="margin:0">· bullish → long, bearish → short</span>`)), fd(opt("Trend"), segs(LAB_TREND.map(([v, l]) => chk(`data-lctr="W1|${v}"`, ((S.trend || {}).W1 || []).includes(v), l)).join("")))) +
      grp("Fib", S.kind === "wzone" ? fd("Zone", segs(LAB_ZONE.wzone.map(([k, l]) => chk(`data-lczone="${k}"`, S.levels.includes(k), l)).join(""))) : "", fd("Levels", note(`${LAB_FIBLV} <span class="hint" style="margin:0">· the Blueprint's fib, outer swings</span>`))) +
      patterns("W1")
  );
  return `<div class="fields">
    ${fd("Setup", segs(Object.entries(LAB_KINDS).map(([k, l]) => rad("lc-kind", `data-lckind="${k}"`, S.kind === k, l)).join("")))}
    ${fd("Positions", segs([[false, "One at a time"], [true, "Several at once"]].map(([v, l]) => rad("lc-overlap", `data-lcov="${v}"`, !!c.entry.overlap === v, l)).join("")))}
  </div>
  ${weekly}${LAB_SUBTFS.map(tf => part(tf, grp("Swings", swings(tf)) + ms(tf) + fib(tf) + patterns(tf))).join("")}
  <p class="hint" style="margin:12px 0 0">${esc(labEntrySummary(c))} Nothing ticked = any. The phase rules (candle colour, impulsive close) come from the Blueprint chart's ⚙ Rules.</p>`;
}

// A limit fills on the first touch of its level, and the criteria are read just before that touch: an entry level that
// must also be "active" in the key levels can never be, so every trade at it is blocked. Say so next to the entry.
function labEntrySummary(c) {
  const S = c.setup,
    inner = labInner(c),
    lv = (LAB_ZONE[S.kind] || []).filter(([k]) => S.levels.includes(k)).map(([, l]) => l),
    phases = inner ? (S.phase.length ? S.phase : [1, 2, 4]).filter(n => n !== 3) : S.phase,
    ph = phases.length ? `, weekly phase ${phases.join(" / ")}` : "",
    ms = [...((S.trend || {}).W1 || []).length ? [`weekly trend ${S.trend.W1.map(v => v.toLowerCase()).join(" or ")}`] : [], ...LAB_MSC.filter(([tf]) => (S.ms[tf] || []).length).map(([tf, l]) => `${l} ${S.ms[tf].map(v => v.toLowerCase()).join(" or ")}`)],
    ov = c.entry.overlap ? ", also while another position is open" : "; skipped while a position is open",
    what = S.kind === "wdaily" ? `a daily BM / BW (${labSrc(c, "D1") === "line" ? "inner" : "outer"} swings) with the weekly MS retraces to its` : `price touches the weekly ${inner ? "inner" : "outer"} structure's`;
  return `Long when the weekly market structure is bullish, short when bearish${ph}${ms.length ? `, ${ms.join(", ")}` : ""}. A limit when ${what} ${lv.length ? lv.join(" or ") : "(no level picked)"}: a trade per level${ov}.${inner && S.phase.includes(3) ? " Phase 3 is skipped: it never takes an inner structure." : ""}`;
}
function labExitSummary(c) {
  const S = c.stop,
    X = c.exit,
    nm = r => labRefName(r, c.ind);
  const tgt = X.target === "r" ? `${X.r}R` : `the ${nm(X.target)}`,
    stop = S.kind === "rr" ? `placed so the take profit is ${X.rr}R` : S.kind === "level" ? `beyond the ${nm(S.level)}${S.buffer ? ` + ${S.buffer} pips` : ""}` : `${S.pips} pips`,
    be = X.beMode === "r" ? `, break-even at ${X.be}R` : X.beMode === "level" ? `, break-even when price reaches the ${nm(X.beLevel)}` : "";
  return `Take profit on ${tgt}; stop ${stop}${be}. A level whose indicator has no fib or pattern at that moment means no trade.`;
}

// the save button: filled while there is something to save (shown in the form header and next to Run test)
const labSaveBtn = (saved, dirty, signed) => `<button type="button" class="btn ${dirty ? "primary" : "ghost"}" data-lcsave ${dirty && signed ? "" : "disabled"}>${saved ? (dirty ? "Save changes" : "Saved ✓") : "Save strategy"}</button>`;

function labStratView(signed) {
  if (!labSel.stratOpen) return labStratFront();
  const list = labStrats();
  if (!labCard) {
    const d = list.find(x => x.id === labSel.strat) || list[0];
    labCard = labSimple(d ? JSON.parse(JSON.stringify(d.card)) : {});
    labCardId = d ? d.id : null;
  }
  const c = labCard,
    saved = labCardId && list.find(x => x.id === labCardId),
    dirty = !saved || labCardKey(labSimple(JSON.parse(JSON.stringify(saved.card)))) !== labCardKey(c);
  // same building blocks as the trade form: fieldsets, labelled fields, segment buttons
  const f = (l, body, wide) => `<label class="f${wide ? " wide" : ""}"><span>${l}</span>${body}</label>`,
    fd = (l, body, wide) => `<div class="f${wide ? " wide" : ""}"><span>${l}</span>${body}</div>`,
    num = (k, v, min, step, hold) => `<input type="number" min="${min}" step="${step}" data-lc="${k}" value="${v ?? ""}" ${hold ? `placeholder="${hold}"` : ""}>`;
  const left = labRunLeft();
  return `${left ? labLeftBanner(left) : ""}
  <nav class="crumbs" aria-label="Breadcrumb" style="margin-bottom:12px"><button type="button" class="crumb" data-lcback>← All strategies</button><span aria-hidden="true">/</span><span>${saved ? esc(saved.name || "Untitled") : "New strategy"}</span></nav>
  <form class="lcform" onsubmit="return false" autocomplete="off">
    <div class="formhead">
      <span class="chip">Lab</span>
      <h3>${saved ? esc(saved.name || "Untitled") : "New strategy"}</h3>
      <span class="fhr">${dirty ? `<small class="hint" style="margin:0">${saved ? "Unsaved changes" : "Not saved yet"}</small>` : ""}${labSaveBtn(saved, dirty, signed)}</span>

    </div>
    <fieldset><legend>Strategy</legend><div class="fields">
      ${f("Name", `<input type="text" data-lc="name" value="${esc(c.name)}">`)}
      ${fd("Pairs", labPairsPick(c.pairs), true)}
      ${fd("Period", labPeriodPick(c), true)}
      ${f("From", `<input type="date" data-lc="from" value="${esc(c.from)}" min="2020-04-01">`)}
      ${f("To", `<input type="date" data-lc="to" value="${esc(c.to)}">`)}
    </div></fieldset>
    <fieldset><legend>Analysis</legend>
      ${labAnalysisForm(c, f, fd)}
    </fieldset>
    <fieldset><legend>Trade</legend>
      ${labTradeForm(c, f, fd, num)}
    </fieldset>
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn" id="lcRun" ${labBtBusy || !signed ? "disabled" : ""}>Run test</button>
      ${labSaveBtn(saved, dirty, signed)}
      ${saved ? `<button type="button" class="btn small ghost" id="lcCopy">Duplicate</button><button type="button" class="btn small ghost danger" id="lcDel">Delete</button>` : ""}
      <span class="hint" id="lcBusy" style="margin:0">${esc(labBtBusy)}</span>
    </div>
    ${labBtBusy ? labProgBar("lcProgPair", "Pair", labBtProg.pair, labBtProg.pairName) + labProgBar("lcProgAll", "All pairs", labBtProg.all, labBtProg.count) : ""}
    ${labErr ? `<p class="hint" style="color:#e5484d;margin:0">${esc(labErr)}</p>` : ""}
  </form>
  ${labBt && labBt.id === labCardId ? labBtView(labBt, labBt.key !== labRunKey(c)) : labBtLoad(labCardId)}`;
}

// Period shortcuts for a strategy's From / To: ticked years, optionally only a half, quarter or month of each.
// c.period = { years, sub } is kept with the card; From / To become its outer range and the runner only takes
// entries inside the ticked years and months (so 2022 + 2024 skips 2023). A range that reaches today gets
// an empty To (= up to now). Typing a date by hand drops the period (Custom).
const LAB_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LAB_SUBS = [
  ["Year", [["", "Whole year"]]],
  ["Halves", [["h1", "H1"], ["h2", "H2"]]],
  ["Quarters", [1, 2, 3, 4].map(k => ["q" + k, "Q" + k])],
  ["Months", LAB_MONTHS.map((l, k) => [String(k), l])],
];
const labSubName = m => LAB_SUBS.flatMap(g => g[1]).find(o => o[0] === m)[1];
function labRange(y, m) {
  const iso = d => d.toISOString().slice(0, 10),
    [a, b] = Backtest.subMonths(m),
    from = iso(new Date(Date.UTC(y, a, 1))),
    to = iso(new Date(Date.UTC(y, b, 0)));
  return [from < "2020-04-01" ? "2020-04-01" : from, to >= iso(new Date()) ? "" : to];
}
const labYears = () => Array.from({ length: new Date().getUTCFullYear() - 2019 }, (_, k) => new Date().getUTCFullYear() - k);
function labSetPeriod(years, sub, c = labCard) {
  years = [...years].sort();
  if (!years.length) (c.period = null), ([c.from, c.to] = ["2020-04-01", ""]);
  else (c.period = { years, sub }), (c.from = labRange(years[0], sub)[0]), (c.to = labRange(years.at(-1), sub)[1]);
}
const labPeriodText = c => (c.period ? `${c.period.years.join(", ")}${c.period.sub ? " · " + labSubName(c.period.sub) : ""}` : c.from === "2020-04-01" && !c.to ? "All (from 2020)" : "");
let labYearsOpen = false;
function labPeriodPick(c) {
  const P = c.period,
    on = new Set(P ? P.years : []),
    box = v => `<span class="box for">${v ? "✓" : ""}</span>`,
    txt = labPeriodText(c);
  return `<div class="row" id="lcPeriod" style="gap:8px;align-items:flex-start;flex-wrap:wrap">
    <div class="lcms" style="position:relative;min-width:190px">
      <button type="button" class="ms-field" id="lcYearsBtn" aria-expanded="${labYearsOpen}" aria-haspopup="listbox"><span style="font-size:14px">${txt ? esc(P ? P.years.join(", ") : txt) : "Custom"}</span><span class="caret" style="margin-left:auto;font-size:16px;color:var(--ink)">▾</span></button>
      ${labYearsOpen ? `<ul class="ms-list" id="lcYearsList" role="listbox" aria-multiselectable="true">
        <li data-lcyk="*" role="option" aria-selected="${!P && txt !== ""}">${box(!P && txt !== "")}<b>All (from 2020)</b></li>
        ${labYears().map(y => `<li data-lcyk="${y}" role="option" aria-selected="${on.has(y)}">${box(on.has(y))}${y}</li>`).join("")}</ul>` : ""}
    </div>
    <select data-lcmo style="width:auto" ${P ? "" : "disabled"} aria-label="Part of each year">${LAB_SUBS.map(([g, os]) => `<optgroup label="${g}">${os.map(([s, l]) => `<option value="${s}" ${P && P.sub === s ? "selected" : ""}>${l}</option>`).join("")}</optgroup>`).join("")}</select>
  </div>`;
}

// While the year list is open a tick redraws only the picker and the From / To fields (instant); the whole
// page (results, Save state) is redrawn when the list closes.
// c: the strategy card, or Situations' settings (labSel.sit)
function labPeriodBind(re, c = labCard) {
  const redraw = () => {
    const w = $("#lcPeriod");
    if (!w) return re();
    w.outerHTML = labPeriodPick(c);
    const f = document.querySelector('[data-lc="from"]'),
      t = document.querySelector('[data-lc="to"]');
    if (f) f.value = c.from;
    if (t) t.value = c.to || "";
    labPeriodBind(re, c);
  };
  const yb = $("#lcYearsBtn");
  if (yb) yb.onclick = () => ((labYearsOpen = !labYearsOpen), labYearsOpen ? redraw() : re());
  document.querySelectorAll("[data-lcyk]").forEach(
    li =>
      (li.onclick = () => {
        const k = li.dataset.lcyk,
          P = c.period,
          cur = new Set(P ? P.years : []);
        if (k === "*") cur.clear();
        else cur.has(+k) ? cur.delete(+k) : cur.add(+k);
        labSetPeriod(cur, P ? P.sub : "", c);
        redraw();
      })
  );
  const mo = document.querySelector("[data-lcmo]");
  if (mo) mo.onchange = () => (labSetPeriod(c.period.years, mo.value, c), (labYearsOpen = false), re());
}

const LAB_MS_TFS = ["W1", "D1", "H4", "H1"]; // timeframe order
function labSet(path, val) {
  const ks = path.split(".");
  let o = labCard;
  ks.slice(0, -1).forEach(k => (o = o[k]));
  o[ks[ks.length - 1]] = val;
}
// A field's change fires when it loses focus, often because a button is being clicked. Redrawing the form
// then would replace that button before the click lands (the click is lost: e.g. Save after typing a name),
// so while the pointer is down the redraw waits until the click is done.
let labPtr = false,
  labLater = null;
addEventListener("pointerdown", () => (labPtr = true), true);
const labFlush = () => {
  labPtr = false;
  const f = labLater;
  labLater = null;
  if (f) setTimeout(f, 0); // after the click's own handler
};
addEventListener("click", labFlush, true);
addEventListener("pointerup", () => setTimeout(() => labPtr && labFlush(), 300), true); // no click followed (a drag)
const labAfterClick = f => (labPtr ? (labLater = f) : f());

function labStratBind() {
  const v = $("#view-lab"),
    re = () => labRender();
  v.querySelectorAll("[data-lc]").forEach(el => {
    el.onchange = () => {
      const k = el.dataset.lc;
      let val = el.value;
      if (k === "pairs") val = val.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
      else if (el.type === "number") val = val === "" ? null : +val;
      else if (el.dataset.kind === "bool") val = val === "true";
      if (k === "stop.kind" && val === "rr" && labCard.exit.target === "r") labCard.exit.target = labLvOpts(labCard)[0] || "r"; // a stop sized from the target needs a level target
      labSet(k, val);
      if (k === "from" || k === "to") labCard.period = null; // a hand-typed range = Custom
      labAfterClick(re);
    };
  });
  labPeriodBind(re);
  // Setup: phase, kind, zone levels
  const S = labCard && labCard.setup, // no card open (the strategy list): none of these fields are on the page
    tog = (a, x) => (a.includes(x) ? a.filter(y => y !== x) : [...a, x]);
  v.querySelectorAll("[data-lcph]").forEach(el => (el.onchange = () => ((S.phase = tog(S.phase, +el.dataset.lcph).sort()), re())));
  v.querySelectorAll("[data-lckind]").forEach(
    el =>
      (el.onchange = () => {
        S.kind = el.dataset.lckind;
        S.levels = S.levels.filter(k => LAB_ZONE[S.kind].some(([z]) => z === k));
        if (!S.levels.length) S.levels = ["fs", "100"];
        labFixRefs(labCard);
        re();
      })
  );
  v.querySelectorAll("[data-lcstruct]").forEach(el => (el.onchange = () => ((S.struct = el.dataset.lcstruct), labFixRefs(labCard), re())));
  v.querySelectorAll("[data-lcms]").forEach(
    el =>
      (el.onchange = () => {
        const [tf, val] = el.dataset.lcms.split("|");
        S.ms = { ...S.ms, [tf]: tog(S.ms[tf] || [], val) };
        if (!S.ms[tf].length) delete S.ms[tf];
        re();
      })
  );
  v.querySelectorAll("[data-lctr]").forEach(
    el =>
      (el.onchange = () => {
        const [tf, val] = el.dataset.lctr.split("|");
        S.trend = { ...(S.trend || {}), [tf]: tog((S.trend || {})[tf] || [], val) };
        if (!S.trend[tf].length) delete S.trend;
        re();
      })
  );
  v.querySelectorAll("[data-lcsub]").forEach(el => (el.ontoggle = () => (labSubOpen[el.dataset.lcsub] = el.open)));
  v.querySelectorAll("[data-lczone]").forEach(el => (el.onchange = () => ((S.levels = tog(S.levels, el.dataset.lczone).sort((a, b) => LAB_ZONE[S.kind].findIndex(([z]) => z === a) - LAB_ZONE[S.kind].findIndex(([z]) => z === b))), labFixRefs(labCard), re())));
  // Settings: a Patterns timeframe's swings / lookback (a timeframe the setup needs gets its own entry on first change)
  const pat = tf => labCard.pats.find(p => p.tf === tf) || (labCard.pats.push({ tf }), labCard.pats[labCard.pats.length - 1]);
  v.querySelectorAll("[data-lcsrc]").forEach(
    el =>
      (el.onchange = () => {
        const [tf, val] = el.dataset.lcsrc.split("|"),
          src = { ...(labCard.src || {}) };
        if (val === "line") src[tf] = "line";
        else delete src[tf];
        if (Object.keys(src).length) labCard.src = src;
        else delete labCard.src;
        re();
      })
  );
  v.querySelectorAll("[data-lcplook]").forEach(el => (el.onchange = () => ((pat(el.dataset.lcplook).look = el.value === "" ? null : +el.value), labAfterClick(re))));
  // a part's timeframe: its level moves to that timeframe's (entry levels of other timeframes go; the rest take the first there)
  v.querySelectorAll("[data-lctfsel]").forEach(
    el =>
      (el.onchange = () => {
        const k = el.dataset.lctfsel,
          tf = el.value,
          c = labCard,
          at = () => labLvOpts(c).filter(x => labTfOf(x) === tf),
          first = () => at()[0];
        c.lvTf = { ...(c.lvTf || {}), [k]: tf };
        if (k === "target" && c.exit.target !== "r" && labTfOf(c.exit.target) !== tf) c.exit.target = first();
        else if (k === "stop" && labTfOf(c.stop.level) !== tf) c.stop.level = first();
        else if (k === "be" && labTfOf(c.exit.beLevel) !== tf) c.exit.beLevel = first();
        labFixRefs(c);
        re();
      })
  );
  v.querySelectorAll("[data-lcov]").forEach(el => (el.onchange = () => ((labCard.entry.overlap = el.dataset.lcov === "true"), re())));
  v.querySelectorAll("[data-lcaddtf]").forEach(
    el =>
      (el.onclick = () => {
        const tf = el.dataset.lcaddtf.split("|")[1];
        labCard.pats = [...labCard.pats, { tf }];
        labFixRefs(labCard);
        re();
      })
  );
  v.querySelectorAll("[data-lcdel]").forEach(
    el =>
      (el.onclick = () => {
        const tf = el.dataset.lcdel.split("|")[1];
        labCard.pats = labCard.pats.filter(p => p.tf !== tf);
        labFixRefs(labCard); // its levels can't be used any more
        re();
      })
  );
  const pk = $("#lcPick");
  if (pk)
    pk.onchange = () => {
      if (!labStrats().some(d => d.id === pk.value)) return;
      labSel.strat = pk.value;
      labSave();
      labCard = null;
      re();
    };
  v.querySelectorAll("[data-lcopen]").forEach(
    b =>
      (b.onclick = () => {
        labSel.strat = b.dataset.lcopen;
        labSel.stratOpen = true;
        labSave();
        labCard = null;
        labJ = { pair: "", how: "", sel: null };
        re();
        window.scrollTo(0, 0);
      })
  );
  v.querySelectorAll("[data-lcnew]").forEach(
    b =>
      (b.onclick = () => {
        labCard = labNewCard();
        labCardId = null;
        labSel.stratOpen = true;
        labSave();
        re();
        window.scrollTo(0, 0);
      })
  );
  const bk = v.querySelector("[data-lcback]");
  if (bk)
    bk.onclick = () => {
      labSel.stratOpen = false;
      labSave();
      labCard = null;
      labRuns = null; // re-read the last runs
      labPairsOpen = false;
      re();
      window.scrollTo(0, 0);
    };
  v.querySelectorAll("[data-lcsave]").forEach(
    save =>
      (save.onclick = async () => {
      const old = labCardId && docs.find(d => d.id === labCardId);
      const d = old ? { ...old, name: labCard.name, card: JSON.parse(JSON.stringify(labCard)), updated: Date.now() } : { id: uid(), kind: "strategy", market: "fx", name: labCard.name, card: JSON.parse(JSON.stringify(labCard)), created: Date.now() };
      labCardId = d.id;
      if (labBt && labBt.id == null) {
        labBt.id = d.id;
        labPut("bt|" + d.id, labBt);
      }
      labSel.strat = d.id;
      labSave();
      await saveDoc(d);
      toast("Strategy saved");
    })
  );
  const del = $("#lcDel");
  if (del)
    del.onclick = () => {
      if (!confirm(`Delete the strategy "${labCard.name}"?`)) return;
      const id = labCardId;
      labCard = null;
      labCardId = null;
      labSel.stratOpen = false;
      labSave();
      labRuns = null;
      labIdb("readwrite", st => st.delete("bt|" + id)).catch(() => {});
      deleteDocs([id]);
    };
  const cp = $("#lcCopy");
  if (cp)
    cp.onclick = () => {
      labCard = { ...JSON.parse(JSON.stringify(labCard)), name: labCard.name + " (copy)" };
      labCardId = null;
      re();
    };
  const run = $("#lcRun");
  if (run) run.onclick = labStratRun;
  const rs = $("#lcResume");
  if (rs)
    rs.onclick = () => {
      const left = labRunLeft();
      if (!left) return;
      labCard = labSimple(left.card);
      labCardId = left.id;
      labSel.stratOpen = true;
      if (left.id) labSel.strat = left.id;
      labSave();
      labStratRun();
    };
  const rn = $("#lcResumeNo");
  if (rn) rn.onclick = () => (localStorage.removeItem("tj-lab-run"), re());
  const sh = $("#lcAll");
  if (sh) sh.onclick = () => ((labBt.all = true), re());
  const pb = $("#lcPairsBtn");
  if (pb) pb.onclick = () => ((labPairsOpen = !labPairsOpen), re());
  v.querySelectorAll("[data-lcpk]").forEach(
    li =>
      (li.onclick = () => {
        const k = li.dataset.lcpk,
          all = labPairList(),
          cur = new Set(labCard.pairs),
          ps = k === "*" ? all : k.endsWith("*") ? all.filter(p => p.startsWith(k.slice(0, -1))) : [k],
          allOn = ps.every(p => cur.has(p));
        ps.forEach(p => (allOn ? cur.delete(p) : cur.add(p)));
        labCard.pairs = all.filter(p => cur.has(p)).concat([...cur].filter(p => !all.includes(p)));
        const st = $("#lcPairsList").scrollTop;
        re();
        const l = $("#lcPairsList");
        if (l) l.scrollTop = st;
      })
  );
  labJournalBind(re);
}

async function labStratRun() {
  if (labBtBusy) return;
  const card = JSON.parse(JSON.stringify(labCard)),
    id = labCardId;
  labErr = "";
  localStorage.setItem("tj-lab-run", JSON.stringify({ id, card, at: Date.now() }));
  const all = [],
    perPair = [],
    skipped = {},
    failed = [];
  // progress: every pair weighs the same; inside a pair weekly candles 5%, 1H candles 90%, the test 5%
  const say = (m, f) => {
    const P = labBtProg;
    labBtBusy = m;
    P.pair = f;
    P.all = Math.min(1, (n + f) / card.pairs.length);
    P.pairName = card.pairs[n] || "";
    P.count = `${Math.min(n + 1, card.pairs.length)} of ${card.pairs.length}`;
    const s = $("#lcBusy");
    if (s) s.textContent = m;
    labProgSet("lcProgPair", P.pair, P.pairName);
    labProgSet("lcProgAll", P.all, P.count);
  };
  let n = 0;
  for (const pair of card.pairs) {
    const at = card.pairs.length > 1 ? `${n + 1}/${card.pairs.length} ` : "";
    try {
      say(`${at}${pair}: weekly candles…`, 0);
      if (n === 0) labRender();
      const w1 = await labBars(pair, "W1");
      say(`${at}${pair}: 1H candles…`, 0.05);
      const h1 = await labBars(pair, "H1", p => say(`${at}${pair}: 1H candles…`, 0.05 + 0.9 * p));
      say(`${at}${pair}: testing…`, 0.95);
      await new Promise(r => setTimeout(r, 0));
      const r = Backtest.run(labRunCard(card), { h1, w1 }, { engine: labEngOpts() });
      r.trades.forEach(t => (t.pair = pair));
      all.push(...r.trades);
      perPair.push({ pair, sum: Backtest.summary(r.trades) });
      for (const [k, v] of Object.entries(r.skipped)) skipped[k] = (skipped[k] || 0) + v;
    } catch (e) {
      failed.push(`${pair} (${e.message || e})`);
    }
    n++;
  }
  if (labLeaving) return; // the page is closing: keep the run marked as unfinished
  all.sort((a, b) => a.t - b.t);
  if (failed.length) labErr = "Not tested: " + failed.join(", ");
  labBt = { id, key: labRunKey(card), card, eng: labEngOpts(), trades: all, sum: Backtest.summary(all), perPair, skipped, at: Date.now() };
  labJ = { pair: "", how: "", sel: null };
  labPut("bt|" + (id || "new"), labBt).catch(() => {});
  labBtBusy = "";
  localStorage.removeItem("tj-lab-run");
  if (tab === "lab") labRender();
}
// closing or refreshing aborts the download in flight: the run must then not count as finished
let labLeaving = false;
addEventListener("pagehide", () => (labLeaving = true));
addEventListener("pageshow", () => (labLeaving = false));
// a test that was still running when the page closed (finished pairs and downloaded candles are kept)
const labRunLeft = () => {
  try {
    return labBtBusy ? null : JSON.parse(localStorage.getItem("tj-lab-run") || "null");
  } catch {
    return null;
  }
};

/* ---------- test journal: the trades of the last run of a strategy, kept in this browser, each opens on a 4H chart ---------- */
let labJ = { pair: "", how: "", sel: null }, // filters and the open trade (index into labBt.trades)
  labBtWant = undefined; // strategy id whose stored run is being read
// the stored run of a strategy (read once, then the view re-renders); returns the placeholder html
function labBtLoad(id) {
  if (labBtWant === id) return "";
  labBtWant = id;
  labGet("bt|" + (id || "new"))
    .then(b => {
      if (!b || labBtWant !== id || labCardId !== id) return;
      labBt = b;
      labJ = { pair: "", how: "", sel: null };
      if (tab === "lab" && labSel.view === "strat") labRender();
    })
    .catch(() => {});
  return "";
}
const LAB_HOW = { tp: "Take profit", sl: "Stop", be: "Break-even", open: "Open" };
const labJList = b => b.trades.map((t, i) => [t, i]).filter(([t]) => (!labJ.pair || t.pair === labJ.pair) && (!labJ.how || t.how === labJ.how));

const LAB_TRTF = [["W1", "W"], ["D1", "D"], ["H4", "4H"], ["H2", "2H"], ["H1", "1H"]];
// candles of one pair on one timeframe, kept per loaded candle set
const labTfCache = new WeakMap();
function labTfData(h1, tf) {
  let m = labTfCache.get(h1);
  if (!m) labTfCache.set(h1, (m = {}));
  if (!m[tf]) m[tf] = { bars: tf === "H1" ? h1.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] })) : Backtest.resample(h1, tf).bars };
  return m[tf];
}
function labTradeChart(h1, t, tf = "H4") {
  const { bars } = labTfData(h1, tf);
  const at = x => {
    let lo = 0,
      hi = bars.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (bars[m].t <= x) lo = m;
      else hi = m - 1;
    }
    return lo;
  };
  const ei = at(t.t),
    xi = t.exitT ? at(t.exitT) : bars.length - 1,
    // zoom fitted to the trade on any timeframe: the trade fills about half the view, with context before and
    // after it; the whole position is always in view, however long it ran.
    dur = Math.max(1, xi - ei),
    before = Math.min(120, Math.max(35, Math.round(dur * 0.6))),
    after = Math.min(60, Math.max(12, Math.round(dur * 0.3))),
    a = Math.max(0, ei - before),
    B = bars.slice(a, Math.min(bars.length, xi + after + 1));
  const lv = [t.entry, t.stop, t.target, t.l618, t.l100, t.boc, t.fs, t.p100, t.beLvl].filter(Number.isFinite), // every drawn level stays in view
    lo0 = Math.min(...B.map(b => b.l), ...lv),
    hi0 = Math.max(...B.map(b => b.h), ...lv),
    pad = (hi0 - lo0) * 0.05 || 1e-4;
  const W = 1000,
    H = 600, // tall enough to read the structure (about 470 px high in the trade sheet)
    R = 150,
    T = 10,
    Bm = 22,
    dx = (W - R) / B.length,
    x = i => dx * (i + 0.5),
    y = v => T + ((hi0 + pad - v) / (hi0 - lo0 + 2 * pad)) * (H - T - Bm),
    d = digitsOf(B),
    e = ei - a,
    xe = xi - a;
  const candles = B.map((b, i) => {
    const prev = bars[a + i - 1],
      up = prev ? b.c >= prev.c : b.c >= b.o, // close vs previous close
      col = up ? "#26a69a" : "#ef5350";
    return `<line x1="${x(i)}" x2="${x(i)}" y1="${y(b.h)}" y2="${y(b.l)}" stroke="${col}"/><rect x="${x(i) - Math.max(0.5, dx * 0.3)}" y="${y(Math.max(b.o, b.c))}" width="${Math.max(1, dx * 0.6)}" height="${Math.max(0.5, Math.abs(y(b.o) - y(b.c)))}" fill="${col}"/>`;
  }).join("");
  // level lines; labels at the same price are joined ("SL · 100"), the others pushed apart so none overlap
  const L = [
    [t.target, "#26a69a", "TP", ""],
    [t.stop, "#ef5350", "SL", ""],
    [t.entry, "var(--muted)", "In", ""],
    [t.beLvl, "#e5a53b", "BE", "2 3"],
    [t.boc, "#9aa0b4", "BOC", "4 3"],
    [t.l618, "#1f3fb8", "61.8", "4 3"],
    [t.l100, "#1f3fb8", "100", "4 3"],
    [t.fs, "#1f3fb8", "FS", "4 3"],
    [t.p100, "#1f3fb8", "P100", "4 3"],
  ].filter(([v]) => Number.isFinite(v));
  const lines = L.map(([v, col, , dash]) => `<line x1="0" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${col}" stroke-width="1" ${dash ? `stroke-dasharray="${dash}"` : ""}/>`).join("");
  const tags = [];
  for (const [v, col, l] of L) {
    const same = tags.find(g => Math.abs(g.v - v) <= Math.abs(v) * 1e-9 + 1e-12);
    if (same) same.l.push(l);
    else tags.push({ v, col, l: [l], y: y(v) });
  }
  tags.sort((p, q) => p.y - q.y);
  const gap = 14;
  tags.forEach((g, k) => k && (g.y = Math.max(g.y, tags[k - 1].y + gap)));
  for (let k = tags.length - 1, lim = H - Bm; k >= 0; k--, lim -= gap) tags[k].y = Math.min(tags[k].y, lim);
  const labels = tags.map(g => `<text x="${W - R + 6}" y="${g.y + 4}" style="font-size:11px" fill="${g.col}">${g.l.join(" · ")} ${labFmt(g.v, d)}</text>`).join("");
  const zone = (v, col) => `<rect x="${x(e) - dx / 2}" y="${Math.min(y(v), y(t.entry))}" width="${Math.max(dx, x(xe) - x(e) + dx)}" height="${Math.abs(y(v) - y(t.entry))}" fill="${col}" fill-opacity=".14"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${LAB_TFN[tf]} chart of the trade" style="display:block">
    ${zone(t.target, "#26a69a")}${zone(t.stop, "#ef5350")}${candles}
    ${lines}${labels}
    <circle cx="${x(e)}" cy="${y(t.entry)}" r="4" fill="var(--ink, #fff)" stroke="#000"/>${t.exitT ? `<circle cx="${x(xe)}" cy="${y(t.exit)}" r="4" fill="${t.r > 0 ? "#26a69a" : t.r < 0 ? "#ef5350" : "#9aa0b4"}" stroke="#000"/>` : ""}
    <text x="2" y="${H - 6}" style="font-size:11px" fill="var(--muted)">${labDate(B[0].t)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end" style="font-size:11px" fill="var(--muted)">${labDate(B[B.length - 1].t)} · ${LAB_TFN[tf]}</text></svg>`;
}

// a test trade as the journal sees one, so the Journal dashboard (tiles, outcomes, equity) shows the run as is
const labAsJournal = (t, i) => ({ id: "lab" + i, status: "taken", r: t.how === "open" ? null : t.r, date: labDate(t.t), closeDate: t.exitT ? labDate(t.exitT) : "", pair: t.pair, dir: t.dir > 0 ? "long" : "short", fase: t.ctx && t.ctx[0] ? t.ctx[0].phase : null, created: t.t });
const labDirAr = dir => `<span class="dirar ${dir > 0 ? "long" : "short"}" title="${dir > 0 ? "Long" : "Short"}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${dir > 0 ? '<path d="M12 19V5M6 11l6-6 6 6"/>' : '<path d="M12 5v14M6 13l6 6 6-6"/>'}</svg></span>`;
const labRes4 = t => (t.how === "open" ? "open" : t.r > 0 ? "win" : t.r < 0 ? "loss" : "be");

// the open test trade, laid out like the trade form (read only)
function labTradeCard(b) {
  const t = b.trades[labJ.sel];
  if (!t) return "";
  const list = labJList(b),
    k = list.findIndex(([, i]) => i === labJ.sel),
    d = t.entry > 20 ? 3 : 5,
    c = t.ctx && t.ctx[0],
    ind = b.card.ind || { fcA: (b.card.exit && b.card.exit.fc) || 27, fcB: 68 },
    trig = b.card.entry.trigger,
    tgtName = b.card.exit.target === "r" ? "" : ` (${labRefName(labRef(b.card.exit.target || (trig === "pattern" ? "top" : "fc1"), trig), ind)})`,
    pS = t.psrc || "patterns", // the Patterns timeframe the trade's pattern levels come from (older runs: none)
    ro = (l, v) => `<label class="f"><span>${l}</span><input type="text" readonly value="${esc(v)}"></label>`,
    segs = (l, opts, cur) => `<div class="f"><span>${l}</span><div class="segs">${opts.map(([v, txt]) => `<label class="seg"><input type="radio" disabled ${v === cur ? "checked" : ""}><span>${txt}</span></label>`).join("")}</div></div>`,
    oc = labRes4(t);
  return `<div class="sheet" id="lcSheet"><div class="scrim" data-lcclose></div>
    <div class="sheet-inner" role="dialog" aria-modal="true" aria-labelledby="lcTrTitle" tabindex="-1">
      <form onsubmit="return false" autocomplete="off">
        <div class="formhead">
          <span class="chip">Lab test</span>
          <h3 id="lcTrTitle">${esc(t.pair)} ${t.dir > 0 ? "long" : "short"}</h3>
          <span class="row" style="gap:6px;align-items:center"><button type="button" class="btn small ghost" data-lcstep="1" ${k >= list.length - 1 ? "disabled" : ""}>‹ Prev</button><small class="hint" style="margin:0">${list.length - k} / ${list.length}</small><button type="button" class="btn small ghost" data-lcstep="-1" ${k <= 0 ? "disabled" : ""}>Next ›</button></span>
          <span class="fhr"><button type="button" class="btn small ghost closex" data-lcclose>Close</button></span>
        </div>
        <fieldset><legend>Context</legend><div class="fields">
          ${ro("Pair", t.pair)}${ro("Date", new Date(t.t).toISOString().slice(0, 16).replace("T", " ") + " UTC")}${ro("Close date", t.exitT ? labDate(t.exitT) : "Open")}
          ${segs("Direction", [[1, "↑ Long"], [-1, "↓ Short"]], t.dir)}
          ${c ? segs("Blueprint phase", [1, 2, 3, 4].map(p => [p, p]), c.phase) : ""}
          ${Object.entries((c && c.patterns) || t.patterns || {}).map(([tf, f]) => ro(`${LAB_TFN[tf]} pattern`, f.pat ? `${f.pat} · ${Backtest.IND.patterns.levels.map(L => `${L.label} ${f[L.k] === "active" ? "active" : "not active"}`).join(" · ")}` : "None")).join("")}
          ${c && c.lv ? ro("Blueprint levels", Backtest.IND.blueprint.levels.map(L => `${L.label} ${c.lv[L.k] === "active" ? "active" : "not active"}`).join(" · ")) : ""}
        </div></fieldset>
        <fieldset><legend>Trade</legend><div class="fields">
          ${t.level ? ro("Entry level", t.level === "market" ? "Market" : labRefName(t.src ? `${t.src}:${t.level}` : labRef(t.level, trig), ind)) : ""}${ro("Entry", labFmt(t.entry, d))}${ro("Stop", labFmt(t.stop, d))}${ro("Take profit" + tgtName, labFmt(t.target, d))}
          ${t.reward ? ro("Reward", t.reward.toFixed(2) + "R") : ""}${ro("Break-even", t.beLvl != null ? labFmt(t.beLvl, d) : "Off")}
          ${[["blueprint:boc", t.boc], ["blueprint:61.8", t.l618], ["blueprint:100", t.l100], ["blueprint:ext", t.ext], ["blueprint:fc1", t.fc1], ["blueprint:fc2", t.fc2], [`${pS}:fs`, t.fs], [`${pS}:100`, t.p100], [`${pS}:top`, t.top]].filter(([, v]) => Number.isFinite(v)).map(([k, v]) => ro(labRefName(k, ind), labFmt(v, d))).join("")}
        </div></fieldset>
        <fieldset><legend>Result</legend><div class="fields">
          <div class="f"><span>Result</span><div><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}<b class="num">${fmtR(t.r)}</b></span></div></div>
          ${ro("Exit", LAB_HOW[t.how])}
          ${t.amb ? `<div class="f wide"><span>Note</span><p class="hint" style="margin:0">Stop and target inside one 1H candle: counted as the worse outcome.</p></div>` : ""}
        </div></fieldset>
        <fieldset><legend>Chart</legend>
          <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
            <div class="segs" role="radiogroup" aria-label="Timeframe">${LAB_TRTF.map(([v, l]) => `<label class="seg"><input type="radio" name="lctrtf" data-lctrtf="${v}" ${(labJ.tf || "H4") === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>
          </div>
          <div id="lcTrChart"><p class="hint">Loading the chart…</p></div>
          <p class="hint" style="margin:8px 0 0">Shaded: target (green) and stop (red) from entry to exit. Dashed blue: the weekly 61.8 and 100, and the pattern's FS and 100 (P100) at entry. ← → step through the trades, Esc closes.</p></fieldset>
        <div style="height:20px"></div>
      </form>
    </div></div>`;
}

function labJournalBind(re) {
  const b = labBt,
    v = $("#view-lab");
  if (!b || b.id !== labCardId) return;
  v.querySelectorAll("[data-lcj]").forEach(el => (el.onchange = () => ((labJ[el.dataset.lcj] = el.value), (labJ.sel = null), re())));
  v.querySelectorAll("[data-lcper]").forEach(el => (el.onchange = () => ((labJ.per = el.dataset.lcper), re())));
  v.querySelectorAll("[data-lctr]").forEach(el => {
    el.onclick = () => ((labJ.sel = +el.dataset.lctr), (labJ.tf = "H4"), re()); // a trade opens on 4H
    el.onkeydown = e => e.key === "Enter" && el.onclick();
  });
  const step = dir => {
    const list = labJList(b),
      k = list.findIndex(([, i]) => i === labJ.sel),
      n = list[k + dir];
    if (n) (labJ.sel = n[1]), re();
  };
  v.querySelectorAll("[data-lcstep]").forEach(el => (el.onclick = () => step(+el.dataset.lcstep)));
  v.querySelectorAll("[data-lcpair]").forEach(el => {
    el.onclick = () => ((labJ.pair = el.dataset.lcpair), (labJ.sel = null), re());
    el.onkeydown = e => e.key === "Enter" && el.onclick();
  });
  const drawTr = () => {
    const t = b.trades[labJ.sel];
    if (t)
      labGet("s|" + t.pair + "|H1").then(h1 => {
        const bx = $("#lcTrChart");
        if (bx && b.trades[labJ.sel] === t) bx.innerHTML = h1 && h1.length ? labTradeChart(h1, t, labJ.tf || "H4") : `<p class="hint">No 1H candles of ${esc(t.pair)} in this browser: run the test again.</p>`;
      });
  };
  v.querySelectorAll("[data-lctrtf]").forEach(el => (el.onchange = () => ((labJ.tf = el.dataset.lctrtf), drawTr())));
  const close = () => ((labJ.sel = null), re());
  v.querySelectorAll("[data-lcclose]").forEach(el => (el.onclick = close));
  document.onkeydown = labJ.sel == null ? null : e => {
    if (tab !== "lab" || labSel.view !== "strat" || (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && !e.target.readOnly)) return;
    if (e.key === "ArrowLeft") step(1);
    if (e.key === "ArrowRight") step(-1);
    if (e.key === "Escape") close();
  };
  if ($("#lcTrChart")) drawTr();
}

// the Journal dashboard plus a max drawdown tile (trades in order of their exit, so overlapping trades on
// different pairs count the way the account would have felt them)
const labWithDD = (html, dd) =>
  html.replace(
    /(<div class="tiles">[\s\S]*?)(<\/div>\s*<div class="panel"><span class="eyebrow">Outcomes)/,
    (m, a, b) => `${a}<div class="tile" style="grid-column:1/-1"><span class="eyebrow">Max drawdown</span><b class="${dd > 0 ? "neg" : ""}">${fmtR(-dd)}</b><small class="hint" style="margin:0">Biggest drop from a high in total R</small></div>${b}`
  );

// results split by the period of the entry (year / half / quarter / month), oldest first: does the edge hold
// in every stretch or come from one? Follows the pair and result filters above.
const LAB_PER = { y: "Year", h: "Half", q: "Quarter", m: "Month" };
function labPerPeriod(trades, cls) {
  const per = LAB_PER[labJ.per] ? labJ.per : "y",
    key = t => {
      const d = new Date(t.t),
        y = d.getUTCFullYear(),
        m = d.getUTCMonth();
      return per === "y" ? `${y}` : per === "h" ? `${y} H${m < 6 ? 1 : 2}` : per === "q" ? `${y} Q${(m / 3 | 0) + 1}` : `${y} ${LAB_MONTHS[m]}`;
    },
    groups = new Map();
  for (const t of trades.slice().sort((a, b) => a.t - b.t)) {
    const k = key(t);
    groups.has(k) || groups.set(k, []);
    groups.get(k).push(t);
  }
  const rows = [...groups].map(([k, ts]) => [k, Backtest.summary(ts)]).filter(([, S]) => S.n);
  if (rows.length < 2 && per === "y") return "";
  const up = rows.filter(([, S]) => S.totalR > 0).length;
  return `<div class="panel"><div class="row spread" style="align-items:center;gap:8px;flex-wrap:wrap"><div><span class="eyebrow">Per period · by entry date</span><h2>${up} of ${rows.length} positive</h2></div>
    <div class="segs">${Object.entries(LAB_PER).map(([k, l]) => `<label class="seg"><input type="radio" name="lcper" data-lcper="${k}" ${per === k ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>
    <div class="tbl"><table><thead><tr><th style="text-align:left">${LAB_PER[per]}</th><th class="r">Trades</th><th class="r">Win rate</th><th class="r">Avg R</th><th class="r">Total R</th><th class="r">Max DD</th></tr></thead><tbody>${rows
      .map(([k, S]) => `<tr><td>${k}</td><td class="r num">${S.n}</td><td class="r num">${fmtP(S.winRate)}</td><td class="r num ${cls(S.avgR)}">${fmtR(S.avgR)}</td><td class="r num ${cls(S.totalR)}">${fmtR(S.totalR)}</td><td class="r num ${S.maxDD > 0 ? "neg" : ""}">${fmtR(-S.maxDD)}</td></tr>`)
      .join("")}</tbody></table></div></div>`;
}

function labBtView(b, stale) {
  const list = labJList(b),
    rows = (b.all ? list : list.slice(-100)).slice().reverse(),
    jp = [...new Set(b.trades.map(t => t.pair))].sort(),
    J = list.map(([t, i]) => labAsJournal(t, i)),
    D = ovData(J),
    few = D.tk.length && D.tk.length < 30 ? `<p class="hint" style="color:#e5a53b;margin:0">Only ${D.tk.length} closed trades: too few to trust the numbers.</p>` : "";
  const sk = b.skipped,
    skTxt = [sk.open && `${sk.open} while a position was open`, sk.filtered && `${sk.filtered} outside the context`, sk.noStop && `${sk.noStop} without a stop level (e.g. no 100 after a BOS)`, sk.badStop && `${sk.badStop} with the stop or target on the wrong side`, sk.lowR && `${sk.lowR} with too little reward`].filter(Boolean).join(" · "),
    amb = b.trades.filter(t => t.amb).length,
    open = b.trades.filter(t => t.how === "open").length,
    ind = b.card.ind || { fcA: 27, fcB: 68 };
  const cls = v => (v > 0 ? "pos" : v < 0 ? "neg" : "");
  return `<div class="panel"><div class="row spread" style="align-items:center;gap:8px;flex-wrap:wrap"><div><span class="eyebrow">Test journal${b.at ? ` · run ${labDate(b.at)}` : ""}${stale ? " · settings changed since this run" : ""}</span><h2>${esc(b.card.name)}</h2></div>
    <div class="row" style="gap:6px">${jp.length > 1 ? `<select data-lcj="pair" style="width:auto" aria-label="Pair"><option value="">All pairs</option>${jp.map(p => `<option ${labJ.pair === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>` : ""}<select data-lcj="how" style="width:auto" aria-label="Result"><option value="">All results</option>${Object.entries(LAB_HOW).map(([k, l]) => `<option value="${k}" ${labJ.how === k ? "selected" : ""}>${l}</option>`).join("")}</select></div></div>
    ${few}${amb || open || skTxt ? `<p class="hint" style="margin:4px 0 0">${amb ? `${amb} with stop and target in one 1H candle (counted as the worse outcome). ` : ""}${open ? `${open} still open (not counted). ` : ""}${skTxt ? "Skipped: " + skTxt + "." : ""}</p>` : ""}</div>
  ${D.tk.length ? labWithDD(overviewHTML(D.tk, D.ps, D.o, { label: "this test" }), Backtest.summary(list.map(([t]) => t)).maxDD) : `<div class="panel"><p class="hint" style="margin:0">No closed trades${labJ.pair || labJ.how ? " with these filters" : ""}.</p></div>`}
  ${b.perPair.length > 1 && !labJ.pair ? `<div class="panel"><span class="eyebrow">Per pair</span><div class="tbl"><table><thead><tr><th style="text-align:left">Pair</th><th class="r">Trades</th><th class="r">Win rate</th><th class="r">Avg R</th><th class="r">Total R</th></tr></thead><tbody>${b.perPair
    .slice()
    .sort((x, y) => y.sum.totalR - x.sum.totalR)
    .map(p => `<tr class="clickrow" data-lcpair="${esc(p.pair)}" tabindex="0" title="Show only ${esc(p.pair)}"><td>${esc(p.pair)}</td><td class="r num">${p.sum.n}</td><td class="r num">${fmtP(p.sum.winRate)}</td><td class="r num ${cls(p.sum.avgR)}">${fmtR(p.sum.avgR)}</td><td class="r num ${cls(p.sum.totalR)}">${fmtR(p.sum.totalR)}</td></tr>`)
    .join("")}</tbody></table></div></div>` : ""}
  ${labPerPeriod(list.map(([t]) => t), cls)}
  <div class="panel"><div class="row spread"><div><span class="eyebrow">${list.length} trades${b.all || list.length <= 100 ? "" : " · last 100"}</span><h2>Test trades</h2></div></div>
    ${rows.length ? `<div class="tbl"><table class="trades"><thead><tr><th>Date</th><th>Pair</th><th>Phase</th><th>Level</th><th>Exit</th><th>Result</th></tr></thead><tbody>
    ${rows
      .map(([t, i]) => {
        const oc = labRes4(t);
        return `<tr class="clickrow" data-lctr="${i}" tabindex="0" title="Open trade"><td class="num c-date">${labDate(t.t)}</td><td class="c-pair">${esc(t.pair)} ${labDirAr(t.dir)}</td><td class="num c-phase">${t.ctx && t.ctx[0] ? t.ctx[0].phase : "—"}</td><td class="num">${t.level != null ? esc(t.level === "market" ? "Market" : labLvName(String(t.level), ind)) : "—"}</td><td>${LAB_HOW[t.how]}${t.exitT ? ` <small class="hint">${labDate(t.exitT)}</small>` : ""}</td><td class="c-res"><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}${oc === "open" ? "" : `<b class="num">${fmtR(t.r)}</b>`}</span>${t.amb ? ` <span class="hint" title="Stop and target inside one 1H candle: counted as the worse outcome">⚑</span>` : ""}</td></tr>`;
      })
      .join("")}</tbody></table></div>` : `<p class="hint">No trades with these filters.</p>`}
    ${!b.all && list.length > 100 ? `<button type="button" class="btn small ghost" id="lcAll">Show all ${list.length}</button>` : ""}</div>
  ${labTradeCard(b)}`;
}
