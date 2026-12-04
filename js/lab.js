/* Lab tab: weekly phases from price history, phase statistics and strategy tests (feat "lab").
   Candles come from the user's cTrader link (ctrader function, action "bars") and are cached in IndexedDB. */
const LAB_FROM = { W1: Date.parse("2012-01-01"), H1: Date.parse("2020-04-01") }; // broker history starts (see HANDOFF)
const LAB_PH = ["#9aa0b4", "#4a63ff", "#5aad5a", "#f5c242", "#e5484d"]; // phase 0-4, same colours as the Pine indicator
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
  labRes.test = { from: labSel.from, to: labSel.to, bars, out: PhaseEngine.run(bars, { lastOpen: open }) };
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

function labChart(bars, out, n) {
  const i0 = Math.max(0, bars.length - n),
    B = bars.slice(i0),
    O = out.slice(i0);
  const W = 1000,
    H = 340,
    L = 8,
    R = 64,
    T = 10,
    Bm = 22,
    lv = O.flatMap(o => [o.lvl, o.boc]).filter(v => !Number.isNaN(v));
  const lo = Math.min(...B.map(b => b.l), ...lv),
    hi = Math.max(...B.map(b => b.h), ...lv),
    pad = (hi - lo) * 0.04 || 1e-4;
  const y = v => T + ((hi + pad - v) / (hi - lo + 2 * pad)) * (H - T - Bm),
    dx = (W - L - R) / B.length,
    x = i => L + dx * (i + 0.5),
    bw = Math.max(1, dx * 0.6);
  const d = digitsOf(B);
  const step = k => {
    let s = "",
      on = false;
    O.forEach((o, i) => {
      const v = o[k];
      if (Number.isNaN(v)) return (on = false);
      s += `${on ? "L" : "M"}${(x(i) - dx / 2).toFixed(1)},${y(v).toFixed(1)}H${(x(i) + dx / 2).toFixed(1)}`;
      on = true;
    });
    return s;
  };
  const candles = B.map((b, i) => {
    const pc = i + i0 > 0 ? bars[i + i0 - 1].c : b.o,
      up = b.c >= pc,
      c = up ? "var(--ink)" : "var(--muted)",
      top = y(Math.max(b.o, b.c)),
      h = Math.max(1, y(Math.min(b.o, b.c)) - top);
    return `<line x1="${x(i)}" x2="${x(i)}" y1="${y(b.h)}" y2="${y(b.l)}" stroke="${c}"/><rect x="${x(i) - bw / 2}" y="${top}" width="${bw}" height="${h}" fill="${up ? "none" : c}" stroke="${c}"><title>${labDate(b.t)}  O ${labFmt(b.o, d)} H ${labFmt(b.h, d)} L ${labFmt(b.l, d)} C ${labFmt(b.c, d)}  phase ${O[i].phase}${O[i].closed ? "" : " (open week)"}</title></rect>`;
  }).join("");
  const dots = O.map(
    (o, i) => `<circle cx="${x(i)}" cy="${y(B[i].c)}" r="${Math.min(4, Math.max(2, dx / 3))}" fill="${LAB_PH[o.phase]}" stroke="#000" stroke-width=".8"/>${o.dot3 ? `<circle cx="${x(i)}" cy="${y(o.boc)}" r="2.5" fill="${LAB_PH[3]}" stroke="#000" stroke-width=".8"/>` : ""}`
  ).join("");
  const yt = [0, 0.25, 0.5, 0.75, 1].map(f => lo + (hi - lo) * f);
  const years = B.map((b, i) => [i, new Date(b.t).getUTCFullYear()]).filter(([i, yr], k, a) => k && yr !== a[k - 1][1]);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Weekly candles of ${esc(labRes.pair)} with the phase of each week" style="display:block">
  ${yt.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${W - R + 6}" y="${y(v) + 4}" font-size="11" fill="var(--muted)">${labFmt(v, d)}</text>`).join("")}
  ${years.map(([i, yr]) => `<line x1="${x(i) - dx / 2}" x2="${x(i) - dx / 2}" y1="${T}" y2="${H - Bm}" stroke="var(--line)" stroke-dasharray="2 3"/><text x="${x(i) - dx / 2 + 3}" y="${H - 6}" font-size="11" fill="var(--muted)">${yr}</text>`).join("")}
  ${candles}
  <path d="${step("lvl")}" fill="none" stroke="#4a63ff" stroke-opacity=".55" stroke-width="1.5"/>
  <path d="${step("boc")}" fill="none" stroke="#8e44ad" stroke-opacity=".8" stroke-width="2"/>
  ${dots}</svg>`;
}
const digitsOf = B => (B.some(b => b.c > 20) ? 3 : 5);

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
      <span class="hint" style="margin:0">61.8 ${labFmt(cur.lvl, d)} · BOC ${labFmt(cur.boc, d)}</span>
    </div>
    <p class="hint">Week of ${labDate(cur.t)}${cur.closed ? "" : " (still open: phase 4 only counts at the weekly close)"} · ${closedN} closed weeks from ${labIso(r.bars[0].t)} · engine rules ${esc(PhaseEngine.RULES)}</p></div>
  <div class="panel"><div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><span class="eyebrow">Weekly chart</span>
    <div class="row" style="gap:6px">${[
      [52, "1Y"],
      [104, "2Y"],
      [260, "5Y"],
      [1e9, "All"],
    ]
      .map(([n, l]) => `<button type="button" class="btn small ${labSel.span === n ? "" : "ghost"}" data-labspan="${n}">${l}</button>`)
      .join("")}</div></div>
    ${labChart(r.bars, o, labSel.span)}
    <p class="hint">Dots: phase at the weekly close (${[1, 2, 3, 4].map(p => `<span style="color:${LAB_PH[p]}">●</span> ${p}`).join(" ")}). Blue step line: 61.8 level, purple: BOC, small yellow dot: BOC touched on the way to phase 4.</p></div>
  <div class="panel"><span class="eyebrow">Phase changes · ${closedN} closed weeks</span>
    <div class="tbl"><table><thead><tr><th style="text-align:left">From \\ to</th><th class="r">1</th><th class="r">2</th><th class="r">3</th><th class="r">4</th><th class="r">Total</th></tr></thead><tbody>${[1, 2, 3, 4].map(row).join("")}</tbody></table></div>
    <p class="hint">Every change counts, also several inside one week (2 → 3 → 4). Percentages are of all changes out of that phase. A new swing that restarts phase 1 while already in phase 1 is not a change.</p></div>`;
}

function labRender() {
  const v = $("#view-lab");
  const pairs = [...new Set([...trades().map(t => (t.pair || "").toUpperCase()).filter(p => /^[A-Z]{6}$/.test(p)), ...LAB_MAJORS])].sort();
  const signed = typeof SB !== "undefined" && SB;
  v.innerHTML = `<div class="panel"><span class="eyebrow">Lab</span><h2>Weekly phases from price history</h2>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
      <input id="labPair" list="labPairs" value="${esc(labSel.pair)}" maxlength="12" style="width:120px;text-transform:uppercase" aria-label="Pair"><datalist id="labPairs">${pairs.map(p => `<option value="${p}">`).join("")}</datalist>
      <button type="button" class="btn" id="labGo" ${labBusy || !signed ? "disabled" : ""}>${labRes && labRes.pair === labSel.pair ? "Refresh" : "Load"}</button>
      <span class="hint" id="labBusy" style="margin:0">${esc(labBusy)}</span>
    </div>
    ${labErr ? `<p class="hint" style="color:#e5484d">${esc(labErr)}</p>` : ""}
    ${!signed ? `<p class="hint">Sign in to load candles: they come from your linked cTrader account.</p>` : `<p class="hint">Candles come from your linked cTrader account and are kept in this browser, so the next load only fetches what is new.</p>`}</div>
  ${labRes && labRes.pair === labSel.pair ? labView() : ""}`;
  const inp = $("#labPair");
  inp.onchange = () => {
    labSel.pair = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    localStorage.setItem("tj-lab", JSON.stringify(labSel));
    labRender();
  };
  inp.onkeydown = e => {
    if (e.key === "Enter") {
      inp.onchange();
      labLoad();
    }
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
  v.querySelectorAll("[data-labspan]").forEach(
    b =>
      (b.onclick = () => {
        labSel.span = +b.dataset.labspan;
        localStorage.setItem("tj-lab", JSON.stringify(labSel));
        labRender();
      })
  );
}
