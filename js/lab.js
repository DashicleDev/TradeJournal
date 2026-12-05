/* Lab tab: the Blueprint indicator (weekly phases) on price history, phase statistics and strategy tests (feat "lab").
   Candles come from the Lab's shared data account (ctrader function, action "bars"; never a user's own, possibly prop-firm,
   cTrader link) and are kept in IndexedDB too. */
const LAB_FROM = { W1: Date.parse("2012-01-01"), H1: Date.parse("2020-04-01") }; // broker history starts (see HANDOFF)
const LAB_PH = ["#9aa0b4", "#4a63ff", "#5aad5a", "#f5c242", "#e5484d"]; // phase 0-4, same colours as the Pine indicator
// the indicator's settings (same names and defaults as weekly_phase_detector.pine): keep the two in step
const LAB_IND = { startWeeks: 50, line: "dots", labels: true, bg: false, levels: true, fc: true, fcA: 27, fcB: 68, msLine: true, swings: true, msColor: "#787b86", pcColor: true, avgLen: 10, bodyMult: 1.0, distMult: 0.5, c1: "#4a63ff", c2: "#5aad5a", c3: "#f5c242", c4: "#e5484d" };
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
    return { pair: "EURUSD", span: 104, from: "2012-01-01", to: "", ...JSON.parse(localStorage.getItem("tj-lab") || "{}") };
  } catch {
    return { pair: "EURUSD", span: 104, from: "2012-01-01", to: "" };
  }
})();
let labRes = null, // { pair, bars (all loaded weeks), open, test: { from, to, bars, out } }
  labBusy = "",
  labErr = "";

/* ---------- candle cache (IndexedDB: key "s|PAIR|PERIOD" -> rows [t, o, h, l, c, v]; "bt|id" -> a test run) ---------- */
let labDbP = null;
const labDb = () =>
  (labDbP ||= new Promise((res, rej) => {
    const r = indexedDB.open("tj-lab", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("bars");
    r.onsuccess = () => {
      res(r.result);
      // candles stored before the shared cache (keys "PAIR|PERIOD", from a prop-firm account) are dropped: the shared ones replace them
      const s = r.result.transaction("bars", "readwrite").objectStore("bars");
      s.getAllKeys().onsuccess = e => e.target.result.filter(k => !/^(s|bt)\|/.test(k)).forEach(k => s.delete(k));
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
      ${tog("fc", "Fib completions −27 / −68")}`)}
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

function labRender() {
  labPhCol();
  const v = $("#view-lab");
  const pairs = labPairList();
  const signed = typeof SB !== "undefined" && SB;
  const strat = labSel.view === "strat";
  v.innerHTML = `<div class="row" style="gap:6px;margin-bottom:12px">${[
    ["phases", "Blueprint"],
    ["strat", "Strategies"],
  ]
    .map(([k, l]) => `<button type="button" class="btn small ${(labSel.view || "phases") === k ? "" : "ghost"}" data-labview="${k}">${l}</button>`)
    .join("")}<span class="hint" id="labData" style="margin:0 0 0 auto;align-self:center"></span></div>
  ${strat ? labStratView(signed) : `<div class="panel"><span class="eyebrow">Lab</span><h2>Blueprint on price history</h2>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
      <select id="labPair" aria-label="Pair" ${labBusy || !signed ? "disabled" : ""}>${[...new Set([...pairs, labSel.pair])].map(p => `<option ${p === labSel.pair ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>
      <button type="button" class="btn" id="labGo" ${labBusy || !signed ? "disabled" : ""}>${labRes && labRes.pair === labSel.pair ? "Refresh" : "Load"}</button>
      <span class="hint" id="labBusy" style="margin:0">${esc(labBusy)}</span>
    </div>
    ${labErr ? `<p class="hint" style="color:#e5484d">${esc(labErr)}</p>` : ""}
    ${!signed ? `<p class="hint">Sign in to load candles.</p>` : `<p class="hint">Candles come from the Lab's shared data account, never from your own cTrader accounts, and are kept in this browser, so the next load only fetches what is new.</p>`}</div>
  ${labRes && labRes.pair === labSel.pair ? labView() : ""}`}`;
  v.querySelectorAll("[data-labview]").forEach(
    b =>
      (b.onclick = () => {
        labSel.view = b.dataset.labview;
        labSave();
        labRender();
      })
  );
  if (signed && !labDataP) labDataP = labDataLoad();
  labDataShow();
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
// the strategy's criteria: one entry per indicator (on / off, conditions on its filters and key levels).
// Older cards kept the phase filter in steps[0].phase: it becomes the Blueprint's phase condition.
const labCritOf = (c, dfltPhase) => {
  const ph = c.steps && c.steps[0] && c.steps[0].phase,
    old = Array.isArray(c.crit) ? c.crit : [];
  return Object.keys(Backtest.IND).map(type => {
    const x = old.find(o => o.type === type);
    if (x) return { type, on: x.on !== false, when: { ...(x.when || {}) } };
    const phase = ph && ph.length ? ph : dfltPhase;
    return { type, on: true, when: type === "blueprint" && phase && phase.length ? { phase } : {} };
  });
};
const labSimple = (c = {}) => {
  const X = c.exit || {},
    S = c.stop || {},
    base = { name: c.name || "New strategy", pairs: c.pairs && c.pairs.length ? c.pairs : ["EURUSD"], from: c.from || "2020-06-01", to: c.to || "", ...(c.period ? { period: c.period } : {}), ind: labIndOf(c), crit: labCritOf(c, c.entry && c.entry.trigger === "swing" ? [2] : []) },
    be = X.be !== undefined ? X.be : 1;
  if (c.entry && c.entry.trigger === "swing")
    return { ...base, side: "phase", steps: [{ tf: "W1", phase: [], structure: "any", trend: "any" }], entry: { tf: "H4", trigger: "swing" }, stop: { kind: "structure", buffer: S.buffer != null ? S.buffer : 2 }, exit: { r: X.r || 2, be } };
  // default: the weekly fib model, every part of the trade from the indicator's levels
  return {
    ...base,
    side: "phase",
    steps: [{ tf: "W1", phase: [] }],
    entry: { tf: "W1", trigger: "fib", type: (c.entry && c.entry.type) || "level", side: (c.entry && c.entry.side) || "with", levels: (c.entry && c.entry.levels) || [61.8, 100] },
    stop: { kind: ["rr", "level", "pips"].includes(S.kind) ? S.kind : "rr", level: S.level || "100", buffer: S.buffer != null ? S.buffer : 2, pips: S.pips || 30 },
    exit: { target: X.target || "fc1", rr: X.rr || 3, r: X.r || 3, minR: X.minR > 0 ? X.minR : null, beMode: X.beMode || (X.be === null ? "off" : "r"), be: X.be > 0 ? X.be : 1, beLevel: X.beLevel || "boc" },
  };
};
// level names, with the strategy's own FC values
const labLvName = (k, ind) => ({ boc: "BOC", 61.8: "61.8", 100: "100", ext: "0 (extreme wick)", fc1: `−${ind.fcA} FC`, fc2: `−${ind.fcB} FC` })[k] || k;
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
let labBeWas = null; // break-even level to restore when it is switched back on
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
// clicks outside the open pairs list close it
document.addEventListener("click", e => {
  if ((labPairsOpen || labYearsOpen || labLvOpen) && e.target.isConnected && !e.target.closest(".lcms")) { // a re-rendered list item is no longer in the page
    labPairsOpen = labYearsOpen = false;
    labLvOpen = null;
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
const LAB_MODELS = { fib: "Blueprint fib: 61.8 / 100 to the FC", swing: "4H swing in the Blueprint phase" };
function labStratFront() {
  labRunsLoad();
  const left = labRunLeft();
  const card = d => {
    const c = labSimple(d.card),
      r = labRuns[d.id],
      s = r && r.sum;
    return `<div class="projwrap"><button type="button" class="proj" data-lcopen="${d.id}">
      <div class="row spread"><h3>${esc(d.name || "Untitled")}</h3>${r && r.stale ? `<span class="pill warn" title="The strategy or the phase rules changed since its last run">Changed</span>` : ""}</div>
      <span class="meta">${esc(LAB_MODELS[c.entry.trigger] || "")} · ${c.pairs.length === labPairList().length ? "All pairs" : c.pairs.length <= 3 ? esc(c.pairs.join(", ")) : c.pairs.length + " pairs"} · ${c.period ? esc(labPeriodText(c)) : `${esc(c.from || "…")} → ${esc(c.to || "now")}`}</span>
      <span class="nums">${s ? `<span>${s.n} trades</span><span>${fmtP(s.winRate)}</span><span class="${s.avgR > 0 ? "pos" : s.avgR < 0 ? "neg" : ""}">${fmtR(s.avgR)}</span><span class="${s.totalR > 0 ? "pos" : s.totalR < 0 ? "neg" : ""}">${fmtR(s.totalR)}</span><span class="neg" title="Max drawdown">DD ${fmtR(-s.maxDD)}</span>` : `<span>Not run yet</span>`}</span></button></div>`;
  };
  return `${left ? labLeftBanner(left) : ""}<section class="desk">
    <div class="row spread"><h2><span>Lab</span> strategies</h2><button type="button" class="btn" data-lcnew>New strategy</button></div>
    <p class="hint" style="margin:0">Each strategy is a set of rules tested on candle history. Open one to change its settings, run it on more pairs and go through its trades. Strategies are saved privately with your journal; test results stay in this browser.</p>
    <div class="projects">${labStrats().map(card).join("")}<button type="button" class="proj new" data-lcnew>+ New strategy</button></div></section>`;
}
const labLeftBanner = left => `<div class="panel" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span>The test of <b>${esc(left.card.name)}</b> on ${left.card.pairs.length} pairs stopped before it finished. Candles already downloaded are kept.</span><span class="fhr"><button type="button" class="btn small" id="lcResume">Continue</button><button type="button" class="btn small ghost" id="lcResumeNo">Dismiss</button></span></div>`;

// stop, target and break-even of the fib model, each from the indicator's levels
// the fib model's target and stop-loss fields; every level list is the Blueprint's key levels plus the 0 (extreme wick)
function labFibExit(c, f, fd, num, sel) {
  const S = c.stop,
    X = c.exit,
    nm = k => labLvName(k, c.ind),
    lvls = [...Backtest.IND.blueprint.levels.map(L => L.k), "ext"].map(k => [k, nm(labLvKey(k))]);
  return {
    target: `${f("Take profit", sel("exit.target", [...lvls, ...(S.kind === "rr" ? [] : [["r", "Fixed R"]])], X.target))}
      ${X.target === "r" && S.kind !== "rr" ? f("Take profit (R)", num("exit.r", X.r, 0.1, 0.1)) : ""}
      ${S.kind !== "rr" ? f("Skip if reward below (R)", num("exit.minR", X.minR, 0, 0.1, "off")) : ""}`,
    stop: `${f("Stop", sel("stop.kind", [["rr", "From the take profit"], ["level", "Beyond a level"], ["pips", "Fixed pips"]], S.kind))}
      ${S.kind === "rr" ? f("Take profit is (R)", num("exit.rr", X.rr, 0.5, 0.5)) : S.kind === "level" ? `${f("Stop level", sel("stop.level", lvls, S.level))}${f("Buffer (pips)", num("stop.buffer", S.buffer, 0, 0.5))}` : f("Stop (pips)", num("stop.pips", S.pips, 1, 1))}
      ${f("Break-even", sel("exit.beMode", [["off", "Off"], ["r", "At R"], ["level", "At a level"]], X.beMode))}
      ${X.beMode === "r" ? f("Break-even at (R)", num("exit.be", X.be, 0.1, 0.1)) : X.beMode === "level" ? f("Break-even level", sel("exit.beLevel", lvls, X.beLevel)) : ""}`,
  };
}
// the Trade section: Entry, Target and Stop loss, each a labelled group
function labTradeForm(c, f, fd, num, sel, seg, isFib, lv) {
  // auto-fill (not auto-fit): a group with one field keeps it field-sized
  // grid groups use auto-fill (not auto-fit): a group with one field keeps it field-sized; row groups size to their buttons
  const grp = (t, body, row) => `<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line)"><h4 style="margin:0 0 8px;font-size:14px">${t}</h4><div ${row ? `style="display:flex;flex-wrap:wrap;gap:16px 28px"` : `class="fields" style="grid-template-columns:repeat(auto-fill,minmax(min(100%,180px),1fr))"`}>${body}</div></div>`,
    radios = (k, opts) => `<div class="segs">${opts.map(([v, l]) => `<label class="seg"><input type="radio" name="lc-${k}" data-lcent="${k}" value="${v}" ${c.entry[k] === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>`;
  if (!isFib)
    return (
      grp("Entry", fd("Trigger", `<p class="hint" style="margin:6px 0 0">4H swing (new HH / LL) in the weekly direction, entry at the next 1H open.</p>`)) +
      grp("Take profit", f("Take profit (R)", num("exit.r", c.exit.r, 0.1, 0.1))) +
      grp(
        "Stop loss",
        `${f("Stop buffer (pips)", num("stop.buffer", c.stop.buffer, 0, 0.5))}
        ${fd("Break-even", `<div class="row" style="gap:8px;align-items:center;flex-wrap:nowrap"><div class="segs">${[[true, "On"], [false, "Off"]].map(([v, l]) => `<label class="seg"><input type="radio" name="lcbe" data-lcbe="${v}" ${(c.exit.be != null) === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>${c.exit.be != null ? `${num("exit.be", c.exit.be, 0.1, 0.1)}<span class="hint" style="margin:0">R</span>` : ""}</div>`)}`
      )
    );
  const X = labFibExit(c, f, fd, num, sel);
  return (
    grp(
      "Entry",
      `${fd("Order", radios("type", [["level", "Limit at a level"], ["market", "Market"]]))}
      ${c.exit.target === "r" ? fd("Direction", radios("side", [["with", "With the cycle"], ["against", "Against the cycle"]])) : ""}
      ${c.entry.type === "market" ? "" : fd("Entry level", `<div class="segs">${Backtest.IND.blueprint.levels.map(L => labLvKey(L.k)).map(k => seg("data-lclv", k, lv.includes(k), labLvName(k, c.ind))).join("")}</div>`)}
      ${labEntryClash(c)}`,
      true
    ) +
    grp("Take profit", X.target) +
    grp("Stop loss", X.stop)
  );
}

// A limit fills on the first touch of its level, and the criteria are read just before that touch: an entry level that
// must also be "active" in the key levels can never be, so every trade at it is blocked. Say so next to the entry.
function labEntryClash(c) {
  if (c.entry.type === "market") return "";
  const bp = c.crit.find(x => x.type === "blueprint");
  if (!bp || !bp.on) return "";
  const bad = (c.entry.levels || []).filter(k => bp.when[String(k)] === "active");
  if (!bad.length) return "";
  const names = bad.map(k => labLvName(k, c.ind)).join(" and the "),
    all = bad.length === c.entry.levels.length;
  return `<p class="hint" role="alert" style="color:#e5a53b;margin:0;flex-basis:100%">⚠ The ${names} can't be active at ${bad.length > 1 ? "their" : "its"} own first touch, so ${all ? "this blocks every trade" : `no trade at the ${names} will happen`}. Remove “${bad.length > 1 ? "active" : names + " active"}” from Key levels: the entry level already means price reached it.</p>`;
}

// a level key as strategies store it: 61.8 and 100 as numbers, the rest as names
const labLvKey = k => (isNaN(+k) ? k : +k);
function labEntrySummary(c) {
  const E = c.entry,
    side = c.exit.target === "r" ? (E.side === "against" ? "against the cycle" : "with the cycle") : `towards the take profit (long when it's above the entry, short when below)`,
    lv = (E.levels || []).map(k => labLvName(k, c.ind));
  if (E.type === "market") return `Market order ${side} once the criteria hold; one trade per fib.`;
  return `Limit at the ${lv.length ? lv.join(" or ") : "(no level picked)"}, ${side}, whichever level price reaches first; one trade per fib.`;
}
function labFibSummary(c) {
  const S = c.stop,
    X = c.exit,
    nm = k => labLvName(k, c.ind);
  const tgt = X.target === "r" ? `${X.r}R` : `the ${nm(X.target)}`,
    stop = S.kind === "rr" ? `placed so the take profit is ${X.rr}R` : S.kind === "level" ? `beyond the ${nm(S.level)}${S.buffer ? ` + ${S.buffer} pips` : ""}` : `${S.pips} pips`,
    be = X.beMode === "r" ? `, break-even at ${X.be}R` : X.beMode === "level" ? `, break-even when price reaches the ${nm(X.beLevel)}` : "";
  return `Take profit on ${tgt}; stop ${stop}${be}.`;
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
    dirty = !saved || labCardKey(saved.card) !== labCardKey(c),
    isFib = c.entry.trigger === "fib",
    lv = c.entry.levels || [];
  // same building blocks as the trade form: fieldsets, labelled fields, segment buttons
  const f = (l, body, wide) => `<label class="f${wide ? " wide" : ""}"><span>${l}</span>${body}</label>`,
    fd = (l, body, wide) => `<div class="f${wide ? " wide" : ""}"><span>${l}</span>${body}</div>`,
    num = (k, v, min, step, hold) => `<input type="number" min="${min}" step="${step}" data-lc="${k}" value="${v ?? ""}" ${hold ? `placeholder="${hold}"` : ""}>`,
    sel = (k, opts, cur, kind = "") => `<select data-lc="${k}" ${kind ? `data-kind="${kind}"` : ""}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`,
    seg = (attr, v, on, l, style = "") => `<label class="seg"><input type="checkbox" ${attr}="${v}" ${on ? "checked" : ""}><span ${on && style ? `style="${style}"` : ""}>${l}</span></label>`;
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
      ${f("Model", `<select data-lcmodel>${Object.entries(LAB_MODELS).map(([v, l]) => `<option value="${v}" ${c.entry.trigger === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
      ${fd("Pairs", labPairsPick(c.pairs), true)}
      ${fd("Period", labPeriodPick(c), true)}
      ${f("From", `<input type="date" data-lc="from" value="${esc(c.from)}" min="2020-04-01">`)}
      ${f("To", `<input type="date" data-lc="to" value="${esc(c.to)}">`)}
    </div></fieldset>
    <fieldset><legend>Criteria</legend>
      ${labCritForm(c, f, fd, seg)}
      <p class="hint" style="margin:10px 0 0">A level is active once price has touched it and hasn't touched the BOC since. Click a level once for active, twice for not active. The phase rules (candle colour, impulsive close) come from the chart's ⚙ Rules.</p>
    </fieldset>
    <fieldset><legend>Trade</legend>
      ${labTradeForm(c, f, fd, num, sel, seg, isFib, lv)}
      ${isFib ? `<p class="hint" style="margin:12px 0 0">${esc(labEntrySummary(c) + " " + labFibSummary(c))}</p>` : ""}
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
function labSetPeriod(years, sub) {
  years = [...years].sort();
  if (!years.length) (labCard.period = null), ([labCard.from, labCard.to] = ["2020-04-01", ""]);
  else (labCard.period = { years, sub }), (labCard.from = labRange(years[0], sub)[0]), (labCard.to = labRange(years.at(-1), sub)[1]);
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
function labPeriodBind(re) {
  const redraw = () => {
    const w = $("#lcPeriod");
    if (!w) return re();
    w.outerHTML = labPeriodPick(labCard);
    const f = document.querySelector('[data-lc="from"]'),
      t = document.querySelector('[data-lc="to"]');
    if (f) f.value = labCard.from;
    if (t) t.value = labCard.to || "";
    labPeriodBind(re);
  };
  const yb = $("#lcYearsBtn");
  if (yb) yb.onclick = () => ((labYearsOpen = !labYearsOpen), labYearsOpen ? redraw() : re());
  document.querySelectorAll("[data-lcyk]").forEach(
    li =>
      (li.onclick = () => {
        const k = li.dataset.lcyk,
          P = labCard.period,
          cur = new Set(P ? P.years : []);
        if (k === "*") cur.clear();
        else cur.has(+k) ? cur.delete(+k) : cur.add(+k);
        labSetPeriod(cur, P ? P.sub : "");
        redraw();
      })
  );
  const mo = document.querySelector("[data-lcmo]");
  if (mo) mo.onchange = () => (labSetPeriod(labCard.period.years, mo.value), (labYearsOpen = false), re());
}

// Criteria: a card per indicator, switched on or off; its settings behind ⚙; a condition per filter (buttons,
// none ticked = any) and per key level (Any / Waiting / Active / Done / Not there). Built from Backtest.IND, so a
// new indicator only declares its filters and key levels there.
let labLvOpen = null; // the indicator whose key-level list is open
// Key levels: one checkbox list; a click cycles a level through ✓ active, ✗ not active and off (any)
function labLvPick(x) {
  const D = Backtest.IND[x.type],
    w = x.when,
    set = D.levels.filter(L => w[L.k] === "active" || w[L.k] === "inactive"),
    sum = set.length ? set.map(L => `${L.label} ${w[L.k] === "active" ? "active" : "not active"}`).join(" · ") : `<span class="ph">Any</span>`;
  return `<div class="lcms" id="lcLv-${x.type}" style="position:relative;max-width:420px">
    <button type="button" class="ms-field" data-lclvbtn="${x.type}" aria-expanded="${labLvOpen === x.type}" aria-haspopup="listbox"><span style="font-size:14px">${sum}</span><span class="caret" style="margin-left:auto;font-size:16px;color:var(--ink)">▾</span></button>
    ${labLvOpen === x.type ? `<ul class="ms-list" role="listbox">${D.levels
      .map(L => {
        const v = w[L.k];
        return `<li role="option" aria-selected="${v === "active" || v === "inactive"}" data-lclv2="${x.type}|${L.k}"><span class="box ${v === "inactive" ? "against" : "for"}">${v === "active" ? "✓" : v === "inactive" ? "✕" : ""}</span>${esc(L.label)}<em>${v === "active" ? "active" : v === "inactive" ? "not active" : "any"}</em></li>`;
      })
      .join("")}</ul>` : ""}
  </div>`;
}
function labCritForm(c, f, fd, seg) {
  return c.crit
    .map(x => {
      const D = Backtest.IND[x.type],
        w = x.when,
        I = c.ind;
      // settings stay visible: they also shape the levels the entry and exit use, also with the conditions off
      const settings =
        x.type === "blueprint"
          ? f("Candle lookback (weeks)", `<input type="number" min="5" step="1" data-lc="ind.lookback" value="${I.lookback ?? ""}" placeholder="All history" title="At every candle the weekly phases start this many weeks back, like the indicator's Start N weeks back. Empty = all history (from 2012).">`)
          : "";
      const filters = D.filters
          .map(F => fd(F.label, `<div class="segs">${F.vals.map(v => seg(`data-lcf="${x.type}|${F.k}" data-v`, v, (w[F.k] || []).includes(v), v, F.k === "phase" ? `background:${LAB_PH[v]};border-color:${LAB_PH[v]};color:#fff` : "")).join("")}</div>`))
          .join(""),
        levels = fd("Key levels", labLvPick(x), true);
      return `<div class="lccrit" style="border:1px solid var(--line);border-radius:10px;padding:12px;margin-top:4px">
        <div class="row" style="gap:10px;align-items:center;flex-wrap:wrap">
          <label class="seg"><input type="checkbox" data-lccon="${x.type}" ${x.on ? "checked" : ""}><span>${esc(D.name)}</span></label>
          <span class="hint" style="margin:0">${esc(D.tf)}${x.on ? "" : " · off: no conditions from it"}</span>
        </div>
        <div class="fields" style="margin-top:10px">${settings}${x.on ? filters + levels : ""}</div>
      </div>`;
    })
    .join("");
}

// while a key-level list is open a click redraws only that list (instant); the page follows when it closes
function labLvBind(re) {
  document.querySelectorAll("[data-lclvbtn]").forEach(el => (el.onclick = () => ((labLvOpen = labLvOpen === el.dataset.lclvbtn ? null : el.dataset.lclvbtn), re())));
  document.querySelectorAll("[data-lclv2]").forEach(
    el =>
      (el.onclick = () => {
        const [t, k] = el.dataset.lclv2.split("|"),
          x = labCard.crit.find(c => c.type === t),
          v = x.when[k];
        if (v === "active") x.when[k] = "inactive";
        else if (v === "inactive") delete x.when[k];
        else x.when[k] = "active";
        const box = $("#lcLv-" + t);
        if (!box) return re();
        box.outerHTML = labLvPick(x);
        labLvBind(re);
      })
  );
}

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
      if (k === "stop.kind" && val === "rr" && labCard.exit.target === "r") labCard.exit.target = "fc1"; // a stop sized from the target needs a level target
      labSet(k, val);
      if (k === "from" || k === "to") labCard.period = null; // a hand-typed range = Custom
      labAfterClick(re);
    };
  });
  v.querySelectorAll("[data-lcbe]").forEach(
    el =>
      (el.onchange = () => {
        if (el.dataset.lcbe === "true") labCard.exit.be = labBeWas || 1;
        else (labBeWas = labCard.exit.be), (labCard.exit.be = null);
        re();
      })
  );
  labPeriodBind(re);
  const md = v.querySelector("[data-lcmodel]");
  if (md) md.onchange = () => ((labCard = labSimple({ ...labCard, entry: { trigger: md.value }, steps: null, stop: null, exit: { be: labCard.exit.be } })), re());
  v.querySelectorAll("[data-lclv]").forEach(
    b =>
      (b.onclick = () => {
        const k = isNaN(+b.dataset.lclv) ? b.dataset.lclv : +b.dataset.lclv,
          a = labCard.entry.levels,
          order = Backtest.IND.blueprint.levels.map(L => labLvKey(L.k));
        labCard.entry.levels = (a.includes(k) ? a.filter(x => x !== k) : [...a, k]).sort((x, y) => order.indexOf(x) - order.indexOf(y));
        re();
      })
  );
  v.querySelectorAll("[data-lcent]").forEach(el => (el.onchange = () => ((labCard.entry[el.dataset.lcent] = el.value), re())));
  const crit = t => labCard.crit.find(x => x.type === t);
  v.querySelectorAll("[data-lccon]").forEach(el => (el.onchange = () => ((crit(el.dataset.lccon).on = el.checked), re())));
  v.querySelectorAll("[data-lcf]").forEach(
    el =>
      (el.onchange = () => {
        const [t, k] = el.dataset.lcf.split("|"),
          w = crit(t).when,
          val = +el.dataset.v,
          a = w[k] || [];
        w[k] = (a.includes(val) ? a.filter(x => x !== val) : [...a, val]).sort();
        if (!w[k].length) delete w[k];
        re();
      })
  );
  labLvBind(re);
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
      const r = Backtest.run(card, { h1, w1 }, { engine: labEngOpts() });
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
  const lv = [t.entry, t.stop, t.target, t.l618, t.l100, t.boc, t.beLvl].filter(Number.isFinite), // every drawn level stays in view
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
    tgtName = b.card.entry.trigger !== "fib" ? "" : b.card.exit.target === "r" ? "" : ` (${labLvName(b.card.exit.target || "fc1", ind)})`,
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
          ${c && c.lv ? ro("Blueprint levels", Backtest.IND.blueprint.levels.map(L => `${L.label} ${c.lv[L.k] === "active" ? "active" : "not active"}`).join(" · ")) : ""}
        </div></fieldset>
        <fieldset><legend>Trade</legend><div class="fields">
          ${t.level ? ro("Entry level", labLvName(t.level, ind)) : ""}${ro("Entry", labFmt(t.entry, d))}${ro("Stop", labFmt(t.stop, d))}${ro("Take profit" + tgtName, labFmt(t.target, d))}
          ${t.reward ? ro("Reward", t.reward.toFixed(2) + "R") : ""}${ro("Break-even", t.beLvl != null ? labFmt(t.beLvl, d) : "Off")}
          ${[["boc", t.boc], ["61.8", t.l618], ["100", t.l100], ["ext", t.ext], ["fc1", t.fc1], ["fc2", t.fc2]].filter(([, v]) => Number.isFinite(v)).map(([k, v]) => ro("Weekly " + labLvName(k, ind), labFmt(v, d))).join("")}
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
          <p class="hint" style="margin:8px 0 0">Shaded: target (green) and stop (red) from entry to exit. Dashed blue: the weekly 61.8 and 100 at entry. ← → step through the trades, Esc closes.</p></fieldset>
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
    fib = b.card.entry.trigger === "fib";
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
    ${rows.length ? `<div class="tbl"><table class="trades"><thead><tr><th>Date</th><th>Pair</th><th>Phase</th>${fib ? "<th>Level</th>" : ""}<th>Exit</th><th>Result</th></tr></thead><tbody>
    ${rows
      .map(([t, i]) => {
        const oc = labRes4(t);
        return `<tr class="clickrow" data-lctr="${i}" tabindex="0" title="Open trade"><td class="num c-date">${labDate(t.t)}</td><td class="c-pair">${esc(t.pair)} ${labDirAr(t.dir)}</td><td class="num c-phase">${t.ctx && t.ctx[0] ? t.ctx[0].phase : "—"}</td>${fib ? `<td class="num">${t.level ?? "—"}</td>` : ""}<td>${LAB_HOW[t.how]}${t.exitT ? ` <small class="hint">${labDate(t.exitT)}</small>` : ""}</td><td class="c-res"><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}${oc === "open" ? "" : `<b class="num">${fmtR(t.r)}</b>`}</span>${t.amb ? ` <span class="hint" title="Stop and target inside one 1H candle: counted as the worse outcome">⚑</span>` : ""}</td></tr>`;
      })
      .join("")}</tbody></table></div>` : `<p class="hint">No trades with these filters.</p>`}
    ${!b.all && list.length > 100 ? `<button type="button" class="btn small ghost" id="lcAll">Show all ${list.length}</button>` : ""}</div>
  ${labTradeCard(b)}`;
}
