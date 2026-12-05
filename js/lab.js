/* Lab tab: weekly phases from price history, phase statistics and strategy tests (feat "lab").
   Candles come from the user's cTrader link (ctrader function, action "bars") and are cached in IndexedDB. */
const LAB_FROM = { W1: Date.parse("2012-01-01"), H1: Date.parse("2020-04-01") }; // broker history starts (see HANDOFF)
const LAB_PH = ["#9aa0b4", "#4a63ff", "#5aad5a", "#f5c242", "#e5484d"]; // phase 0-4, same colours as the Pine indicator
// the indicator's settings (same names and defaults as weekly_phase_detector.pine): keep the two in step
const LAB_IND = { startWeeks: 50, line: "dots", labels: true, bg: false, levels: true, fc: true, fcA: 27, fcB: 68, msLine: true, swings: true, msColor: "#787b86", pcColor: true, avgLen: 10, bodyMult: 1.0, distMult: 0.5, c1: "#4a63ff", c2: "#5aad5a", c3: "#f5c242", c4: "#e5484d" };
const labInd = () => ({ ...LAB_IND, ...(labSel.ind || {}) });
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
let labSel = (() => {
  try {
    return { pair: "EURUSD", span: 104, from: "2012-01-01", to: "", ...JSON.parse(localStorage.getItem("tj-lab") || "{}") };
  } catch {
    return { pair: "EURUSD", span: 104, from: "2012-01-01", to: "" };
  }
})();
let labRes = null, // { pair, bars (all loaded weeks), open, test: { from, to, bars, out } }
  labBusy = "",
  labErr = "";

/* ---------- candle cache (IndexedDB: key "PAIR|PERIOD" -> rows [t, o, h, l, c, v]) ---------- */
let labDbP = null;
const labDb = () =>
  (labDbP ||= new Promise((res, rej) => {
    const r = indexedDB.open("tj-lab", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("bars");
    r.onsuccess = () => res(r.result);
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

// cached rows of one pair and period, topped up to now (the last cached bar is fetched again: it may have been open)
async function labBars(pair, period, onStep) {
  const key = pair + "|" + period,
    old = (await labGet(key)) || [];
  const a0 = old.length ? old[old.length - 1][0] : LAB_FROM[period],
    to = Date.now();
  let a = a0,
    got = [];
  while (a < to - 60e3) {
    const d = await labCall({ symbol: pair, period, from: a, to });
    got = got.concat(d.rows);
    if (!(d.next > a)) break;
    a = d.next;
    if (onStep) onStep((a - a0) / (to - a0 || 1));
  }
  const rows = old.filter(r => r[0] < a0);
  for (const r of got.sort((x, y) => x[0] - y[0])) if (!rows.length || r[0] > rows[rows.length - 1][0]) rows.push(r);
  await labPut(key, rows);
  return rows;
}

// weekly candles: closed weeks from W1, the open week built from this week's H1 candles (W1 leaves it out)
async function labWeekly(pair, onStep) {
  const w = await labBars(pair, "W1", onStep);
  const bars = w.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
  const last = bars[bars.length - 1];
  let open = false;
  if (last) {
    const from = last.t + 6.5 * 864e5; // DST moves the weekly open by an hour
    const h = from < Date.now() ? (await labCall({ symbol: pair, period: "H1", from, to: Date.now() })).rows : [];
    if (h.length) {
      bars.push({ t: last.t + 7 * 864e5, o: h[0][1], h: Math.max(...h.map(r => r[2])), l: Math.min(...h.map(r => r[3])), c: h[h.length - 1][4] });
      open = true;
    }
  }
  return { bars, open };
}

async function labLoad() {
  if (labBusy) return;
  const pair = labSel.pair;
  labErr = "";
  labBusy = "Loading " + pair + "…";
  labRender();
  try {
    const { bars, open } = await labWeekly(pair, p => {
      labBusy = `Loading ${pair}… ${Math.round(p * 100)}%`;
      const s = $("#labBusy");
      if (s) s.textContent = labBusy;
    });
    if (!bars.length) throw new Error("no weekly candles for " + pair + " at this broker");
    labRes = { pair, bars, open, at: Date.now() };
    labRun();
  } catch (e) {
    labErr = e.message || String(e);
  }
  labBusy = "";
  if (tab === "lab") labRender();
}

// the test: the engine starts fresh at "from" (like the indicator at the start of a chart) and runs to "to" (empty = now)
function labRun() {
  if (!labRes) return;
  const f = Date.parse(labSel.from) || 0,
    t = labSel.to ? Date.parse(labSel.to) + 864e5 : Infinity;
  const bars = labRes.bars.filter(b => b.t + 864e5 >= f && b.t < t); // weekly bars open Sunday evening: +1 day = the Monday
  const open = labRes.open && bars.length && bars[bars.length - 1] === labRes.bars[labRes.bars.length - 1];
  labWin = null;
  labRes.test = { from: labSel.from, to: labSel.to, bars, out: PhaseEngine.run(bars, { ...labEngOpts(), lastOpen: open }), eng: labEngOpts() };
}
const labSave = () => localStorage.setItem("tj-lab", JSON.stringify(labSel));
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
const LAB_CH = { W: 1000, H: 340, L: 8, R: 64, T: 10, Bm: 22, k: 1 };
// i0 may be negative or run past the last bar (panned beyond the data): those slots stay empty
function labChart(bars, out, i0, n) {
  const s0 = Math.max(0, Math.ceil(i0 - 0.5)),
    B = bars.slice(s0, Math.max(s0, Math.floor(i0 + n + 0.5))),
    O = out.slice(s0, s0 + B.length),
    off = s0 - i0;
  const px = n => (n * (LAB_CH.k || 1)).toFixed(1); // screen pixels -> chart units
  const { W, H, L, R, T, Bm } = LAB_CH,
    ind0 = labInd(),
    fcOn = labFcOn(out),
    lv = O.flatMap((o, i) => [o.lvl, o.boc, o.base, ...(ind0.fc && fcOn[s0 + i] ? [labFc(o, ind0.fcA), labFc(o, ind0.fcB)] : [])]).filter(v => !Number.isNaN(v));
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
    ind = labInd();
  const bg = ind.bg ? O.map((o, i) => (o.phase ? `<rect x="${x(i) - dx / 2}" y="${T}" width="${dx + 0.5}" height="${H - T - Bm}" fill="${LAB_PH[o.phase]}" fill-opacity=".15"/>` : "")).join("") : "";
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
  const lvTag = (px, v, tag) => tag && (lvTags += `<text x="${(px - 2 * pxu).toFixed(1)}" y="${(y(v) - 2 * pxu).toFixed(1)}" text-anchor="end" style="font-size:${(10 * pxu).toFixed(1)}px" fill="#1f3fb8">${tag}</text>`);
  const step = (k, tag) => {
    let s = "",
      last = NaN,
      endX = 0;
    const close = () => !Number.isNaN(last) && lvTag(Math.min(endX, W - R), last, tag);
    O.forEach((o, i) => {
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
    !ind.labels || dx < 9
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
    out.forEach(o => {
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
    out.forEach((o, gi) => {
      if (Number.isNaN(o[vk]) || (skipProv && o.prov) || (skip && skip(o))) return end(cur ? cur.last : gi);
      if (cur && cur.v === o[vk] && cur.t === o[tk]) return (cur.last = gi);
      end(gi);
      cur = { v: o[vk], t: o[tk], a: at.has(o[tk]) ? Math.min(at.get(o[tk]), gi) : gi, last: gi };
    });
    end(cur ? cur.last : 0);
    return d;
  };
  const bocP = ind.levels ? fromCandle("boc", "bocT", true) : "",
    b100P = ind.levels ? fromCandle("base", "baseT", false, "100", o => o.baseBos) : "";
  const yt = [0, 0.25, 0.5, 0.75, 1].map(f => lo + (hi - lo) * f);
  const years = B.map((b, i) => [i, new Date(b.t).getUTCFullYear()]).filter(([i, yr], k, a) => k && yr !== a[k - 1][1]);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Weekly candles of ${esc(labRes.pair)} with the phase of each week" style="display:block;background:#9c9c9c;border-radius:6px;--line:rgba(0,0,0,.14);--muted:#2b2b2b">
  <style>#labChartBox line,#labChartBox path,#labChartBox rect,#labChartBox circle{vector-effect:non-scaling-stroke}</style>
  ${yt.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${W - R + +px(6)}" y="${y(v) + +px(4)}" style="font-size:${px(11)}px" fill="var(--muted)">${labFmt(v, d)}</text>`).join("")}
  ${years.map(([i, yr]) => `<line x1="${x(i) - dx / 2}" x2="${x(i) - dx / 2}" y1="${T}" y2="${H - Bm}" stroke="var(--line)" stroke-dasharray="2 3"/><text x="${x(i) - dx / 2 + +px(3)}" y="${H - px(6)}" style="font-size:${px(11)}px" fill="var(--muted)">${yr}</text>`).join("")}
  <defs><clipPath id="labClip"><rect x="0" y="${T}" width="${W - R}" height="${H - T - Bm}"/></clipPath></defs>
  <g clip-path="url(#labClip)">${bg}${candles}
  ${ind.levels ? `<path d="${step(o => (o.prov ? NaN : o.lvl), "61.8")}${b100P}" fill="none" stroke="#1f3fb8" stroke-width="1"/>
  <path d="${bocP}" fill="none" stroke="#000" stroke-width="2"/>` : ""}
  ${ind.fc ? `<path d="${step((o, i) => (fcOn[s0 + i] ? labFc(o, ind.fcA) : NaN), `-${ind.fcA}`)}${step((o, i) => (fcOn[s0 + i] ? labFc(o, ind.fcB) : NaN), `-${ind.fcB}`)}" fill="none" stroke="#1f3fb8" stroke-width="1" stroke-dasharray="5 4"/>` : ""}
  ${ms ? `<path d="${ms}" fill="none" stroke="${esc(ind.msColor)}" stroke-width="2" stroke-linejoin="round"/>` : ""}
  ${lvTags}${pline}${dots}${tags}${swl}</g>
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
  const box = labFull && document.getElementById("labChartBox");
  if (box) box.innerHTML = labChartNow();
});

function labChartNow() {
  LAB_CH.H = labFull ? Math.max(340, Math.round((LAB_CH.W * (innerHeight - 90)) / Math.max(300, innerWidth - 40))) : 340;
  // the chart is stretched to its box: k = chart units per screen pixel, so text, tags and margins keep their
  // screen size (price column 60 px, years row 20 px) at any width
  const boxW = labFull ? innerWidth - 40 : document.getElementById("labChartBox")?.clientWidth || (document.getElementById("view-lab")?.clientWidth || LAB_CH.W) - 36;
  LAB_CH.k = LAB_CH.W / Math.max(200, boxW);
  LAB_CH.R = Math.round(60 * LAB_CH.k);
  LAB_CH.Bm = Math.round(20 * LAB_CH.k);
  LAB_CH.T = Math.round(10 * LAB_CH.k);
  const t = labRes.test,
    len = t.bars.length;
  if (!labWin) {
    const n = Math.min(len, labSel.span);
    labWin = { i0: len - n, n };
  }
  labWin.n = Math.max(Math.min(len, 8), Math.min(len * 2, labWin.n));
  const keep = Math.min(3, len); // drag past either end, keeping a few bars in view
  labWin.i0 = Math.max(keep - labWin.n, Math.min(len - keep, labWin.i0));
  return labChart(t.bars, t.out, labWin.i0, labWin.n);
}
// a week's details as one line: shown on hover, copied on click (to paste when something looks wrong)
function labWeekLine(i) {
  const t = labRes.test,
    b = t.bars[i],
    o = t.out[i],
    d = digitsOf(t.bars),
    sd = v => (v === 1 ? "bullish" : v === -1 ? "bearish" : "none");
  return `${labRes.pair} week ${labIso(b.t)}: O ${labFmt(b.o, d)} H ${labFmt(b.h, d)} L ${labFmt(b.l, d)} C ${labFmt(b.c, d)} · phase ${o.phase}${o.changes.length ? ` (changes ${o.changes.join(" > ")})` : ""} · cycle ${o.dir > 0 ? "bullish" : o.dir < 0 ? "bearish" : "none"} · structure ${sd(o.structure)} · trend ${sd(o.trend)}${o.swing ? ` · new ${o.swing > 0 ? "HH" : "LL"}` : ""}${o.bos ? " · BOS" : ""} · 61.8 ${labFmt(o.lvl, d)} · BOC ${labFmt(o.boc, d)} · ${labFcName(labInd().fcA)} ${labFmt(labFc(o, labInd().fcA), d)} · ${labFcName(labInd().fcB)} ${labFmt(labFc(o, labInd().fcB), d)}${o.dot3 ? " · BOC touched" : ""}${o.prov ? " · provisional" : ""}${o.closed ? "" : " · open week"} · test from ${t.from} · rules ${PhaseEngine.RULES}`;
}
// short version for hovering: one line, so the chart never moves
function labWeekShort(i) {
  const t = labRes.test,
    b = t.bars[i],
    o = t.out[i],
    d = digitsOf(t.bars),
    sd = v => (v === 1 ? "↑" : v === -1 ? "↓" : "–");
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

// indicator settings, the same as the Weekly Phase Detector inputs: behind the cog on the chart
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
function labIndPanel() {
  const I = labInd(),
    sw = (k, t) => `<input type="color" data-ind="${k}" value="${I[k]}" title="${t}" aria-label="${t}">`,
    tog = (k, l, extra = "") => `<div class="ls-row"><label class="ls-tog"><input type="checkbox" data-ind="${k}" ${I[k] ? "checked" : ""}><span>${l}</span></label>${extra}</div>`,
    num = (k, l, st, mn, unit = "", hint = "") =>
      `<div class="ls-row"><label for="labI-${k}" ${hint ? `title="${hint}"` : ""}>${l}</label><span class="ls-num"><input type="number" id="labI-${k}" data-ind="${k}" value="${I[k]}" step="${st}" min="${mn}">${unit}</span></div>`,
    sec = (t, body) => `<div class="ls-sec"><div class="ls-h">${t}</div>${body}</div>`;
  const style = `
    ${sec("Phases", `
      <div class="ls-row"><span>Line</span><div class="segs ls-segs" role="radiogroup" aria-label="Line">${[["dots", "Dots"], ["line", "Line"], ["off", "Off"]]
        .map(([v, l]) => `<label class="seg"><input type="radio" name="labI-line" data-ind="line" value="${v}" ${I.line === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>
      ${tog("labels", "Phase labels P1–P4")}
      ${tog("bg", "Background shading")}
      <div class="ls-row"><span>Colours</span><span class="ls-sws">${[1, 2, 3, 4].map(n => `<span class="ls-sw">${n}${sw("c" + n, ["", "1 Corrective", "2 Impulsive", "3 Pause / reversal", "4 Extensive"][n])}</span>`).join("")}</span></div>`)}
    ${sec("Levels", `
      ${tog("levels", "61.8 · 100 · BOC")}
      ${tog("fc", "Fib completions", `<span class="ls-num">−<input type="number" data-ind="fcA" value="${I.fcA}" step="1" min="0" aria-label="FC 1 percent">−<input type="number" data-ind="fcB" value="${I.fcB}" step="1" min="0" aria-label="FC 2 percent"></span>`)}`)}
    ${sec("Market structure", `
      ${tog("msLine", "MS line", sw("msColor", "MS line colour"))}
      ${tog("swings", "Swing labels HH · HL · LL · LH")}`)}`;
  const rules = `
    ${sec("History", `
      <div class="ls-row"><label for="labI-startWeeks">Start N weeks back</label><span class="ls-num"><input type="number" id="labI-startWeeks" data-ind="startWeeks" value="${I.startWeeks}" step="1" min="5"><button type="button" class="btn small ghost" id="labStartN" title="Set the range start to N weeks before now, like the indicator">Apply</button></span></div>
      ${tog("pcColor", "Candle colour vs previous close")}`)}
    ${sec("Impulsive close (phase 4)", `
      ${num("avgLen", "Average body over", 1, 1, "wk")}
      ${num("bodyMult", "Min body", 0.1, 0, "× avg")}
      ${num("distMult", "Min close past BOC", 0.1, 0, "× avg")}`)}`;
  return `<div id="labIndPanel" class="labset" role="dialog" aria-label="Indicator settings">
    <div class="ls-top"><div class="segs ls-segs" role="tablist">${[["style", "Style"], ["rules", "Rules"]]
      .map(([v, l]) => `<label class="seg"><input type="radio" name="labCogTab" value="${v}" data-cogtab ${labCogTab === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>
      <button type="button" class="ls-x" id="labCogX" aria-label="Close settings">×</button></div>
    <div class="ls-body">${labCogTab === "style" ? style : rules}</div>
    <div class="ls-foot">${labCogTab === "rules" ? `<span>Changes here re-run the phases</span>` : "<span></span>"}<button type="button" class="btn small ghost" id="labIndReset">Reset all</button></div>
  </div>`;
}

function labView() {
  const r = { pair: labRes.pair, ...labRes.test },
    o = r.out;
  if (!o.length) return `<div class="panel"><p class="hint">No weeks in this range.</p></div>`;
  const all = labRes.bars,
    cur = o[o.length - 1],
    d = digitsOf(r.bars);
  const struct = v => (v === 1 ? "Bullish" : v === -1 ? "Bearish" : "None");
  const m = labTransitions(o);
  const row = f => {
    const tot = m[f].reduce((a, b) => a + b, 0);
    return `<tr><th style="text-align:left"><span style="color:${LAB_PH[f]}">●</span> ${f}</th>${[1, 2, 3, 4]
      .map(t => (t === f ? `<td class="r hint">—</td>` : `<td class="r num">${m[f][t] ? `${m[f][t]} <small class="hint">${fmtP(m[f][t] / tot)}</small>` : "0"}</td>`))
      .join("")}<td class="r num">${tot}</td></tr>`;
  };
  const closedN = o.filter(x => x.closed).length;
  const pre = [
    ["All", labIso(all[0].t), ""],
    ["Last 500 weeks", labIso(all[Math.max(0, all.length - 500)].t), ""],
    ["Last 50 weeks", labIso(all[Math.max(0, all.length - 50)].t), ""],
    ...[0, 1, 2].map(k => new Date().getUTCFullYear() - 1 - k).map(y => [String(y), y + "-01-01", y + "-12-31"]),
  ];
  return `<div class="panel"><span class="eyebrow">Test range</span>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
      <label class="hint" style="margin:0">From <input type="date" id="labFrom" value="${esc(labSel.from)}" min="${labIso(all[0].t)}"></label>
      <label class="hint" style="margin:0">To <input type="date" id="labTo" value="${esc(labSel.to)}"></label>
      <button type="button" class="btn" id="labRun">Run test</button>
    </div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">${pre
      .map(([l, f, t]) => `<button type="button" class="btn small ${labSel.from === f && labSel.to === t ? "" : "ghost"}" data-labpre="${f}|${t}">${l}</button>`)
      .join("")}</div>
    <p class="hint">The engine starts fresh at From, like the indicator at the first bar of your chart, so the first weeks are warm-up until the first swings are found. To match TradingView, pick the same first week as the indicator's "Start structure N bars back". Empty To = up to now.</p></div>
  <div class="panel"><span class="eyebrow">${esc(r.pair)} · weekly · ${cur.closed ? "end of range" : "now"}</span>
    <div class="row" style="margin-top:8px;gap:10px;flex-wrap:wrap;align-items:center">
      <span class="btn small" style="background:${LAB_PH[cur.phase]};color:#fff;border-color:transparent">Phase ${LAB_PHN[cur.phase]}</span>
      <span>Structure <b>${struct(cur.structure)}</b></span><span>Trend <b>${struct(cur.trend)}</b></span>${cur.bos ? "<span><b>BOS</b></span>" : ""}${cur.prov ? `<span class="hint" style="margin:0">provisional swing</span>` : ""}
      <span class="hint" style="margin:0">61.8 ${labFmt(cur.lvl, d)}${cur.baseBos ? "" : ` · 100 ${labFmt(cur.base, d)}`} · BOC ${labFmt(cur.boc, d)}${labInd().fc && labFcOn(o).at(-1) ? ` · ${labFcName(labInd().fcA)} ${labFmt(labFc(cur, labInd().fcA), d)} · ${labFcName(labInd().fcB)} ${labFmt(labFc(cur, labInd().fcB), d)}` : ""}</span>
    </div>
    <p class="hint">Week of ${labDate(cur.t)}${cur.closed ? "" : " (still open: phase 4 only counts at the weekly close)"} · ${closedN} closed weeks from ${labIso(r.bars[0].t)} · engine rules ${esc(PhaseEngine.RULES)}</p></div>
  <div class="panel" ${labFull ? `style="position:fixed;inset:0;z-index:100;margin:0;border-radius:0;overflow:auto"` : ""}><div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><span class="eyebrow">Weekly chart${labFull ? ` · ${esc(r.pair)}` : ""}</span>
    <div class="row" style="gap:6px">${[
      [52, "1Y"],
      [104, "2Y"],
      [260, "5Y"],
      [1e9, "All"],
    ]
      .map(([n, l]) => `<button type="button" class="btn small ${labSel.span === n ? "" : "ghost"}" data-labspan="${n}">${l}</button>`)
      .join("")}<button type="button" class="btn small ${labCog ? "" : "ghost"}" id="labCog" title="Indicator settings" aria-label="Indicator settings" aria-expanded="${labCog}">⚙</button><button type="button" class="btn small ${labFull ? "" : "ghost"}" id="labFull" title="${labFull ? "Exit full screen (Esc)" : "Full screen"}" aria-label="Full screen" aria-pressed="${labFull}">⛶</button></div></div>
    <div style="position:relative">${labCog ? labIndPanel() : ""}
      <div id="labInfo" class="hint num" style="position:absolute;top:0;left:8px;right:72px;margin:0;font-size:12px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;background:var(--paper);opacity:.92;padding:2px 6px;border-radius:6px">Scroll to zoom · drag to move · double-click to reset · click a week to copy its details</div>
      <div id="labChartBox" style="touch-action:none;cursor:crosshair;user-select:none">${labChartNow()}</div>
    </div>
    <p class="hint" ${labFull ? "hidden" : ""}>Dots: phase at the weekly close (${[1, 2, 3, 4].map(p => `<span style="color:${LAB_PH[p]}">●</span> ${p}`).join(" ")}). Blue lines: 61.8 and 100 levels, black: BOC, blue dashed: fib completions, small yellow dot: BOC touched on the way to phase 4.</p></div>
  <div class="panel"><span class="eyebrow">Phase changes · ${closedN} closed weeks</span>
    <div class="tbl"><table><thead><tr><th style="text-align:left">From \\ to</th><th class="r">1</th><th class="r">2</th><th class="r">3</th><th class="r">4</th><th class="r">Total</th></tr></thead><tbody>${[1, 2, 3, 4].map(row).join("")}</tbody></table></div>
    <p class="hint">Every change counts, also several inside one week (2 → 3 → 4). Percentages are of all changes out of that phase. A new swing that restarts phase 1 while already in phase 1 is not a change.</p></div>`;
}

function labRender() {
  labPhCol();
  const v = $("#view-lab");
  const pairs = [...new Set([...trades().map(t => (t.pair || "").toUpperCase()).filter(p => /^[A-Z]{6}$/.test(p)), ...LAB_MAJORS])].sort();
  const signed = typeof SB !== "undefined" && SB;
  const strat = labSel.view === "strat";
  v.innerHTML = `<div class="row" style="gap:6px;margin-bottom:12px">${[
    ["phases", "Phases"],
    ["strat", "Strategies"],
  ]
    .map(([k, l]) => `<button type="button" class="btn small ${(labSel.view || "phases") === k ? "" : "ghost"}" data-labview="${k}">${l}</button>`)
    .join("")}</div>
  ${strat ? labStratView(signed) : `<div class="panel"><span class="eyebrow">Lab</span><h2>Weekly phases from price history</h2>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
      <select id="labPair" aria-label="Pair" ${labBusy || !signed ? "disabled" : ""}>${[...new Set([...pairs, labSel.pair])].map(p => `<option ${p === labSel.pair ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>
      <button type="button" class="btn" id="labGo" ${labBusy || !signed ? "disabled" : ""}>${labRes && labRes.pair === labSel.pair ? "Refresh" : "Load"}</button>
      <span class="hint" id="labBusy" style="margin:0">${esc(labBusy)}</span>
    </div>
    ${labErr ? `<p class="hint" style="color:#e5484d">${esc(labErr)}</p>` : ""}
    ${!signed ? `<p class="hint">Sign in to load candles: they come from your linked cTrader account.</p>` : `<p class="hint">Candles come from your linked cTrader account and are kept in this browser, so the next load only fetches what is new.</p>`}</div>
  ${labRes && labRes.pair === labSel.pair ? labView() : ""}`}`;
  v.querySelectorAll("[data-labview]").forEach(
    b =>
      (b.onclick = () => {
        labSel.view = b.dataset.labview;
        labSave();
        labRender();
      })
  );
  if (strat) return labStratBind();
  const inp = $("#labPair");
  // picking a pair loads it at once; the chart keeps the same dates
  inp.onchange = async () => {
    const t = labRes && labRes.test && labWin ? labRes.test.bars[Math.max(0, Math.min(labRes.test.bars.length - 1, Math.round(labWin.i0)))].t : null,
      n = labWin && labWin.n;
    labSel.pair = inp.value;
    labSave();
    await labLoad();
    if (t != null && labRes && labRes.pair === labSel.pair && labRes.test) {
      let i = labRes.test.bars.findIndex(b => b.t >= t);
      labWin = { i0: i < 0 ? labRes.test.bars.length - 1 : i, n };
      labRender();
    }
    const el = $("#labPair");
    if (el) el.focus();
  };
  $("#labGo").onclick = labLoad;
  const run = () => {
    labSel.from = $("#labFrom").value || labIso(labRes.bars[0].t);
    labSel.to = $("#labTo").value;
    labSave();
    labRun();
    labRender();
  };
  if ($("#labRun")) $("#labRun").onclick = run;
  v.querySelectorAll("[data-labpre]").forEach(
    b =>
      (b.onclick = () => {
        [labSel.from, labSel.to] = b.dataset.labpre.split("|");
        labSave();
        labRun();
        labRender();
      })
  );
  labChartBind();
  v.querySelectorAll("[data-ind]").forEach(
    el =>
      (el.onchange = () => {
        const k = el.dataset.ind,
          val = el.type === "checkbox" ? el.checked : el.type === "number" ? +el.value : el.value;
        labSel.ind = { ...(labSel.ind || {}), [k]: val };
        labSave();
        labPhCol();
        if (["pcColor", "avgLen", "bodyMult", "distMult"].includes(k)) {
          const w = labWin;
          labRun();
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
  const sn = $("#labStartN");
  if (sn)
    sn.onclick = () => {
      const all = labRes.bars,
        n = labInd().startWeeks;
      labSel.from = labIso(all[Math.max(0, all.length - n)].t); // like Pine: the first n weekly bars before now
      labSel.to = "";
      labSave();
      labRun();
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
      labRun();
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
const LAB_TF = [
  ["W1", "Weekly"],
  ["D1", "Daily"],
  ["H4", "4H"],
  ["H1", "1H"],
];
const LAB_TFN = Object.fromEntries(LAB_TF);
// plan items per timeframe that have no block yet (names from the grading criteria); MS is the engine's structure
const LAB_TODO = {
  W1: ["Weekly range", "Weekly FC", "Fib active", "IC", "Weekly pattern", "High / Low", "Weekly S&D zone", "Proven zone", "Weekly last CC", "Weekly engulfing candle"],
  D1: ["Daily pattern", "Daily FC", "Daily last CC", "Daily S&D zone"],
  H4: ["4H channel"],
  H1: [],
};
const LAB_TRIG_TODO = ["BoS", "SoM", "Reversal", "Continuation", "Deceleration", "Engulfing candle"];
const labNewCard = () => ({
  name: "New strategy",
  pairs: ["EURUSD"],
  from: "2020-06-01",
  to: "",
  side: "phase",
  steps: [{ tf: "W1", phase: [2], structure: "any", trend: "any" }],
  entry: { tf: "H4", trigger: "swing" },
  stop: { kind: "structure", buffer: 2, pips: 30 },
  exit: { r: 2, be: 1 },
});
let labCard = null, // the card being edited (a copy)
  labCardId = null, // its doc id, null = not saved yet
  labBt = null, // last run: { key, trades, sum, perPair, skipped }
  labBtBusy = "";
const labStrats = () => docs.filter(d => d.kind === "strategy").sort((a, b) => (a.name || "").localeCompare(b.name || ""));
const labCardKey = c => JSON.stringify(c);

function labStratView(signed) {
  const list = labStrats();
  if (!labCard) {
    const d = list.find(x => x.id === labSel.strat) || list[0];
    labCard = d ? JSON.parse(JSON.stringify(d.card)) : labNewCard();
    labCardId = d ? d.id : null;
  }
  const c = labCard,
    saved = labCardId && list.find(x => x.id === labCardId),
    dirty = !saved || labCardKey(saved.card) !== labCardKey(c);
  const opt = (v, cur, l, dis) => `<option value="${v}" ${String(v) === String(cur) ? "selected" : ""} ${dis ? "disabled" : ""}>${l}</option>`;
  const steps = c.steps
    .map(
      (s, k) => `<div class="panel" style="margin:8px 0 0;padding:12px">
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
        <b>Step ${k + 1}</b>
        <select data-lc="steps.${k}.tf" aria-label="Timeframe">${LAB_TF.slice(0, 3).map(([v, l]) => opt(v, s.tf, l)).join("")}</select>
        <span class="hint" style="margin:0">Phase</span>${[1, 2, 3, 4]
          .map(p => `<button type="button" class="btn small ${(s.phase || []).includes(p) ? "" : "ghost"}" data-lcph="${k}:${p}" style="${(s.phase || []).includes(p) ? `background:${LAB_PH[p]};border-color:${LAB_PH[p]};color:#fff` : ""}">${p}</button>`)
          .join("")}
        <span class="hint" style="margin:0">(none = any)</span>
        <label class="hint" style="margin:0">MS <select data-lc="steps.${k}.structure">${opt("any", s.structure, "Any")}${opt("with", s.structure, "With the trade")}</select></label>
        <label class="hint" style="margin:0">Trend (2 HH / 2 LL) <select data-lc="steps.${k}.trend">${opt("any", s.trend, "Any")}${opt("with", s.trend, "With the trade")}</select></label>
        <button type="button" class="btn small ghost" data-lcdel="${k}" aria-label="Remove step ${k + 1}">Remove</button>
      </div>
      ${LAB_TODO[s.tf].length ? `<p class="hint" style="margin:6px 0 0">Needs a definition first: ${LAB_TODO[s.tf].map(esc).join(" · ")}</p>` : ""}</div>`
    )
    .join("");
  return `<div class="panel"><span class="eyebrow">Strategies</span>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">${list
      .map(d => `<button type="button" class="btn small ${d.id === labCardId ? "" : "ghost"}" data-lcopen="${d.id}">${esc(d.name || "Untitled")}</button>`)
      .join("")}<button type="button" class="btn small ghost" data-lcnew>+ New</button></div>
    <p class="hint">A strategy is a card: steps on chosen timeframes (all must be true), an entry trigger, a stop and an exit. It is saved privately with your journal data, never in the app's code. Blocks your plan uses that have no definition yet are listed so you can see what is still missing.</p></div>
  <div class="panel">
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <input data-lc="name" value="${esc(c.name)}" aria-label="Strategy name" style="font-weight:600;min-width:220px">
      <button type="button" class="btn small" id="lcSave" ${dirty && signed ? "" : "disabled"}>${saved ? (dirty ? "Save changes" : "Saved") : "Save"}</button>
      ${saved ? `<button type="button" class="btn small ghost" id="lcDel">Delete</button><button type="button" class="btn small ghost" id="lcCopy">Duplicate</button>` : ""}
    </div>
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center;margin-top:10px">
      <label class="hint" style="margin:0">Pairs <input data-lc="pairs" value="${esc(c.pairs.join(", "))}" style="width:220px;text-transform:uppercase"></label>
      <label class="hint" style="margin:0">Trades from <input type="date" data-lc="from" value="${esc(c.from)}" min="2020-04-01"></label>
      <label class="hint" style="margin:0">to <input type="date" data-lc="to" value="${esc(c.to)}"></label>
      <label class="hint" style="margin:0">Direction <select data-lc="side">${opt("phase", c.side, "With step 1's phase direction")}${opt("against", c.side, "Against step 1's phase direction")}${opt("long", c.side, "Long only")}${opt("short", c.side, "Short only")}${opt("both", c.side, "Both, from the trigger")}</select></label>
    </div>
    <h3 style="margin:16px 0 0;font-size:15px">Context</h3>${steps}
    <button type="button" class="btn small ghost" data-lcadd style="margin-top:8px">+ Add step</button>
    <h3 style="margin:16px 0 6px;font-size:15px">Entry</h3>
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
      <label class="hint" style="margin:0">Timeframe <select data-lc="entry.tf">${LAB_TF.slice(1).map(([v, l]) => opt(v, c.entry.tf, l)).join("")}</select></label>
      <label class="hint" style="margin:0">Trigger <select data-lc="entry.trigger">${opt("swing", c.entry.trigger, "MS swing: new HH / LL confirmed")}${LAB_TRIG_TODO.map(t => opt("", "-", t + " (needs a definition)", true)).join("")}</select></label>
      <span class="hint" style="margin:0">Entry at the open of the next 1H candle.</span>
    </div>
    <h3 style="margin:16px 0 6px;font-size:15px">Stop and exit</h3>
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
      <label class="hint" style="margin:0">Stop <select data-lc="stop.kind">${opt("structure", c.stop.kind, "Beyond the structural low / high (entry timeframe)")}${opt("pips", c.stop.kind, "Fixed pips")}</select></label>
      ${c.stop.kind === "pips" ? `<label class="hint" style="margin:0">Pips <input type="number" min="1" step="1" data-lc="stop.pips" value="${c.stop.pips}" style="width:70px"></label>` : `<label class="hint" style="margin:0">Buffer pips <input type="number" min="0" step="0.5" data-lc="stop.buffer" value="${c.stop.buffer}" style="width:70px"></label>`}
      <label class="hint" style="margin:0">Target <input type="number" min="0.1" step="0.1" data-lc="exit.r" value="${c.exit.r}" style="width:60px"> R</label>
      <label class="hint" style="margin:0">Break-even at <input type="number" min="0" step="0.1" data-lc="exit.be" value="${c.exit.be ?? ""}" placeholder="off" style="width:60px"> R</label>
    </div>
    <div class="row" style="gap:8px;align-items:center;margin-top:16px">
      <button type="button" class="btn" id="lcRun" ${labBtBusy || !signed ? "disabled" : ""}>Run test</button>
      <span class="hint" id="lcBusy" style="margin:0">${esc(labBtBusy)}</span>
    </div>
    ${labErr ? `<p class="hint" style="color:#e5484d">${esc(labErr)}</p>` : ""}
    <p class="hint">One position per pair at a time. Results in R, no spreads or partial exits. A stop and a target (or the break-even level) inside the same 1H candle counts as the worse outcome and is flagged. 1H history starts April 2020.</p>
  </div>
  ${labBt ? labBtView(labBt, labBt.key !== labCardKey(c)) : ""}`;
}

function labSet(path, val) {
  const ks = path.split(".");
  let o = labCard;
  ks.slice(0, -1).forEach(k => (o = o[k]));
  o[ks[ks.length - 1]] = val;
}
function labStratBind() {
  const v = $("#view-lab"),
    re = () => labRender();
  v.querySelectorAll("[data-lc]").forEach(el => {
    el.onchange = () => {
      const k = el.dataset.lc;
      let val = el.value;
      if (k === "pairs") val = val.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
      else if (el.type === "number") val = val === "" ? null : +val;
      labSet(k, val);
      re();
    };
  });
  v.querySelectorAll("[data-lcph]").forEach(
    b =>
      (b.onclick = () => {
        const [k, p] = b.dataset.lcph.split(":").map(Number),
          a = labCard.steps[k].phase || [];
        labCard.steps[k].phase = a.includes(p) ? a.filter(x => x !== p) : [...a, p].sort();
        re();
      })
  );
  v.querySelectorAll("[data-lcdel]").forEach(b => (b.onclick = () => (labCard.steps.splice(+b.dataset.lcdel, 1), re())));
  v.querySelector("[data-lcadd]").onclick = () => (labCard.steps.push({ tf: "D1", phase: [], structure: "any", trend: "any" }), re());
  v.querySelectorAll("[data-lcopen]").forEach(
    b =>
      (b.onclick = () => {
        labSel.strat = b.dataset.lcopen;
        labSave();
        labCard = null;
        re();
      })
  );
  v.querySelector("[data-lcnew]").onclick = () => {
    labCard = labNewCard();
    labCardId = null;
    re();
  };
  const save = $("#lcSave");
  if (save)
    save.onclick = async () => {
      const old = labCardId && docs.find(d => d.id === labCardId);
      const d = old ? { ...old, name: labCard.name, card: JSON.parse(JSON.stringify(labCard)), updated: Date.now() } : { id: uid(), kind: "strategy", market: "fx", name: labCard.name, card: JSON.parse(JSON.stringify(labCard)), created: Date.now() };
      labCardId = d.id;
      labSel.strat = d.id;
      labSave();
      await saveDoc(d);
    };
  const del = $("#lcDel");
  if (del)
    del.onclick = () => {
      if (!confirm(`Delete the strategy "${labCard.name}"?`)) return;
      const id = labCardId;
      labCard = null;
      labCardId = null;
      deleteDocs([id]);
    };
  const cp = $("#lcCopy");
  if (cp)
    cp.onclick = () => {
      labCard = { ...JSON.parse(JSON.stringify(labCard)), name: labCard.name + " (copy)" };
      labCardId = null;
      re();
    };
  $("#lcRun").onclick = labStratRun;
  const sh = $("#lcAll");
  if (sh) sh.onclick = () => ((labBt.all = true), re());
}

async function labStratRun() {
  if (labBtBusy) return;
  const card = JSON.parse(JSON.stringify(labCard));
  labErr = "";
  const all = [],
    perPair = [],
    skipped = {};
  try {
    for (const pair of card.pairs) {
      const say = m => {
        labBtBusy = m;
        const s = $("#lcBusy");
        if (s) s.textContent = m;
      };
      say(`${pair}: weekly candles…`);
      labRender();
      const w1 = await labBars(pair, "W1");
      say(`${pair}: 1H candles…`);
      const h1 = await labBars(pair, "H1", p => say(`${pair}: 1H candles… ${Math.round(p * 100)}%`));
      say(`${pair}: testing…`);
      await new Promise(r => setTimeout(r, 0));
      const r = Backtest.run(card, { h1, w1 }, { engine: labEngOpts() });
      r.trades.forEach(t => (t.pair = pair));
      all.push(...r.trades);
      perPair.push({ pair, sum: Backtest.summary(r.trades) });
      for (const [k, n] of Object.entries(r.skipped)) skipped[k] = (skipped[k] || 0) + n;
    }
    all.sort((a, b) => a.t - b.t);
    labBt = { key: labCardKey(card), card, trades: all, sum: Backtest.summary(all), perPair, skipped };
  } catch (e) {
    labErr = e.message || String(e);
  }
  labBtBusy = "";
  if (tab === "lab") labRender();
}

function labEquity(curve) {
  if (curve.length < 2) return "";
  const W = 1000,
    H = 200,
    L = 40,
    R = 10,
    T = 10,
    Bm = 20;
  const ys = curve.map(p => p[1]),
    lo = Math.min(0, ...ys),
    hi = Math.max(0, ...ys),
    t0 = curve[0][0],
    t1 = curve[curve.length - 1][0];
  const x = t => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R),
    y = v => T + ((hi - v) / (hi - lo || 1)) * (H - T - Bm);
  const d = "M" + [[t0, 0], ...curve].map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("L");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Total R after each closed trade" style="display:block">
    <line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/>
    <text x="${L - 6}" y="${y(hi) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${fmtR(hi)}</text><text x="${L - 6}" y="${y(lo) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${fmtR(lo)}</text>
    <text x="${L}" y="${H - 4}" font-size="11" fill="var(--muted)">${labDate(t0)}</text><text x="${W - R}" y="${H - 4}" text-anchor="end" font-size="11" fill="var(--muted)">${labDate(t1)}</text>
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2"/></svg>`;
}

function labBtView(b, stale) {
  const s = b.sum,
    cls = v => (v > 0 ? "pos" : v < 0 ? "neg" : "");
  const kpi = (l, v, c = "") => `<div class="kpi"><span class="eyebrow">${l}</span><b class="${c}">${v}</b></div>`;
  const few = s.n < 30 ? `<p class="hint" style="color:#e5a53b">Only ${s.n} closed trades: too few to trust the numbers. Add pairs or a longer period.</p>` : "";
  const sk = b.skipped,
    skTxt = [sk.filtered && `${sk.filtered} triggers outside the context or direction`, sk.open && `${sk.open} while a position was open`, sk.noStop && `${sk.noStop} without a stop level`, sk.badStop && `${sk.badStop} with the stop on the wrong side`].filter(Boolean).join(" · ");
  const rows = (b.all ? b.trades : b.trades.slice(-100)).slice().reverse();
  const d5 = v => labFmt(v, v > 20 ? 3 : 5);
  return `<div class="panel"><span class="eyebrow">Result · ${esc(b.card.name)}${stale ? " · the card changed since this run" : ""}</span>
    <div class="kpis" style="margin-top:8px">${kpi("Trades", s.n)}${kpi("Win rate", fmtP(s.winRate))}${kpi("Avg R", fmtR(s.avgR), cls(s.avgR))}${kpi("Total R", fmtR(s.totalR), cls(s.totalR))}${kpi("Max drawdown", fmtR(-s.maxDD))}${kpi("W / BE / L", `${s.wins} / ${s.be} / ${s.losses}`)}</div>
    ${few}
    <p class="hint">${s.amb ? `${s.amb} trades had the stop and the target (or break-even) inside one 1H candle and were counted as the worse outcome. ` : ""}${s.open ? `${s.open} still open (not counted). ` : ""}${skTxt ? "Skipped: " + skTxt + "." : ""}</p>
    ${labEquity(s.curve)}</div>
  ${b.perPair.length > 1 ? `<div class="panel"><span class="eyebrow">Per pair</span><div class="tbl"><table><thead><tr><th style="text-align:left">Pair</th><th class="r">Trades</th><th class="r">Win rate</th><th class="r">Avg R</th><th class="r">Total R</th></tr></thead><tbody>${b.perPair.map(p => `<tr><td>${esc(p.pair)}</td><td class="r num">${p.sum.n}</td><td class="r num">${fmtP(p.sum.winRate)}</td><td class="r num ${cls(p.sum.avgR)}">${fmtR(p.sum.avgR)}</td><td class="r num ${cls(p.sum.totalR)}">${fmtR(p.sum.totalR)}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
  <div class="panel"><span class="eyebrow">Trades${b.all || b.trades.length <= 100 ? "" : " · last 100"}</span>
    <div class="tbl"><table><thead><tr><th style="text-align:left">Entry (UTC)</th><th style="text-align:left">Pair</th><th style="text-align:left">Side</th>${b.card.steps.map((st, k) => `<th class="r">${LAB_TFN[st.tf]} phase</th>`).join("")}<th class="r">Entry</th><th class="r">Stop</th><th class="r">Target</th><th style="text-align:left">Exit</th><th class="r">R</th></tr></thead><tbody>
    ${rows
      .map(
        t => `<tr><td class="num">${new Date(t.t).toISOString().slice(0, 16).replace("T", " ")}</td><td>${esc(t.pair)}</td><td>${t.dir > 0 ? "Long" : "Short"}</td>${t.ctx.map(c => `<td class="r"><span style="color:${LAB_PH[c.phase]}">●</span> ${c.phase}</td>`).join("")}<td class="r num">${d5(t.entry)}</td><td class="r num">${d5(t.stop)}</td><td class="r num">${d5(t.target)}</td><td>${{ tp: "Target", sl: "Stop", be: "Break-even", open: "Open" }[t.how]}${t.exitT ? ` <small class="hint">${labDate(t.exitT)}</small>` : ""}${t.amb ? ` <small class="hint" title="Stop and target inside one 1H candle: counted as the worse outcome">⚑</small>` : ""}</td><td class="r num ${cls(t.r)}">${t.how === "open" ? `<span class="hint">${fmtR(t.r)}</span>` : fmtR(t.r)}</td></tr>`
      )
      .join("")}</tbody></table></div>
    ${!b.all && b.trades.length > 100 ? `<button type="button" class="btn small ghost" id="lcAll">Show all ${b.trades.length}</button>` : ""}</div>`;
}
