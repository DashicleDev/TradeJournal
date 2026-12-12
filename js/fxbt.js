/* Forex Lab: Backtest and Screener (user, 2026-12-12: "now make the forex equivalent" of the Invest Lab's). Same
   idea as js/invfx.js, with the differences a pair has: a pair is read on its own candles (W, D, 4H, the monthly ones
   from the daily), a trade is measured in R (its stop is the risk), in pips and in money at a fixed risk per trade
   (the trading plan: 1% of the account's initial size, not compounded), and either side can be traded.
   Backtest: every valid period of every ticked pair, its trade as the setups give it (the Lab's own fill, stop, exits
   and management). Screener: the pairs with a period valid now. Both read what is on screen (the open strategy).
   Choices: labSel.fxBt (period, capital, risk), labSel.fxBtPairs; the last figures of a strategy: labSel.fxBts /
   labSel.fxScans, for its card. The trades are kept while the page is open (fxBtJob). */
const FX_BT_SPAN = [["all", "All time"], ["10", "10Y"], ["5", "5Y"], ["3", "3Y"], ["1", "1Y"], ["custom", "Custom"]];
const FX_BT_READERS = 3;
let fxBtJob = null, // { key, pairs, n, total, rows, failed, run (while running), at, name, shown }
  fxBtScanJob = null,
  fxBtSort = { k: "t", d: -1 },
  fxBtCurveLast = null;
const fxBtSet = () => (labSel.fxBt ||= { span: "all", cap: 10000, risk: 1, from: "", to: "" }),
  fxBtPairs = () => (l => (l.length ? l : FX_PAIRS))((Array.isArray(labSel.fxBtPairs) ? labSel.fxBtPairs : []).filter(p => fxPairList().includes(p))),
  fxBtDay = t => new Date(t).toISOString().slice(0, 10),
  fxBtWait = ms => new Promise(r => setTimeout(r, ms)),
  fxBtHere = () => typeof tab !== "undefined" && tab === "lab" && fxM.key === "fx" && !fxStHome(),
  fxBtR = v => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2).replace(/\.?0+$/, "") || "0"}R`),
  fxBtMoney = v => `${v >= 0 ? "+" : "−"}${invMoney(Math.abs(v))}`,
  fxBtPips = v => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v) >= 100 ? Math.round(Math.abs(v)) : Math.abs(v).toFixed(1)}`),
  fxBtSaid = j => `Testing ${j.n} / ${j.total || "…"} pairs · ${j.rows.length} trades`,
  fxBtScanSaid = j => `Scanning ${j.n} / ${j.total || "…"} pairs · ${j.rows.length} valid now`,
  fxBtIsBe = r => Math.abs(r) < 0.03; // a trade out at its entry is break even, not a win or a loss
// the pairs to read: a dropdown of ticks, shared by the Screener and the Backtest
function fxBtPairCtl(id, off) {
  const on = fxBtPairs(),
    all = fxPairList(),
    sum = on.length === FX_PAIRS.length && FX_PAIRS.every(p => on.includes(p)) ? `All ${on.length} pairs` : on.length <= 4 ? on.join(", ") : `${on.length} pairs`;
  return `<div class="f"><span>Pairs</span><details class="invdd" id="${id}" ${document.querySelector(`#${id}`)?.open ? "open" : ""}><summary>${sum}</summary><div class="invddp fpopts"><div style="display:flex;gap:6px;margin-bottom:6px"><button type="button" class="btn small ghost" data-fxbtall="1"${off ? " disabled" : ""}>The 28 and gold</button><button type="button" class="btn small ghost" data-fxbtall="0"${off ? " disabled" : ""}>Only the first</button></div>${all.map(p => `<button type="button" class="fpi ${on.includes(p) ? "on" : ""}" data-fxbtpair="${p}" aria-pressed="${on.includes(p)}"${off ? " disabled" : ""}><span class="fpck">${on.includes(p) ? "✓" : ""}</span><b>${p}</b></button>`).join("")}</div></details></div>`;
}
function fxBtPairBind(v, id) {
  const keep = () => {
    const y = scrollY;
    labSave(), labRender(), scrollTo(0, y);
    if (v.querySelector(`#${id}`)) v.querySelector(`#${id}`).open = true; // still picking
  };
  v.querySelectorAll("[data-fxbtpair]").forEach(x => (x.onclick = () => {
    const p = x.dataset.fxbtpair,
      on = fxBtPairs();
    if (on.includes(p) && on.length === 1) return; // the last pair stays ticked
    labSel.fxBtPairs = fxPairList().filter(q => (q === p ? !on.includes(q) : on.includes(q)));
    keep();
  }));
  v.querySelectorAll("[data-fxbtall]").forEach(x => (x.onclick = () => ((labSel.fxBtPairs = x.dataset.fxbtall === "1" ? [...FX_PAIRS] : [fxBtPairs()[0]]), keep())));
}
// one pair's candles: the ones History holds, else loaded now (and kept for History)
async function fxBtData(pair, job) {
  const M = FX_MARKETS.fx;
  let d = M.data[pair];
  while (d && d.loading) (await fxBtWait(200)), (d = M.data[pair]); // History is loading it
  if (d && d.bars) return d;
  if (!(typeof SB !== "undefined" && SB)) throw new Error("Sign in to load candles.");
  const bars = await fxBarsOf(pair, (short, p) => {
    job.say = `${pair} ${short} ${Math.round(p * 100)}%`;
    const el = document.getElementById(job.sayId);
    if (el) el.textContent = `${job.said(job)} · loading ${job.say}`;
  });
  return (M.data[pair] = { bars });
}
// the periods of a pair read with the strategy on screen (null: the run was stopped)
async function fxBtRead(d, live) {
  for (;;) {
    while (live() && !fxBtHere()) await fxBtWait(300); // the Lab is not on screen: wait for it
    if (!live()) return null;
    const ps = fxValid(d);
    if (ps) return ps;
    await fxBtWait(30); // a lookback is being read
  }
}
// what a run wants of one pair once its periods are known: "bt" its trades, "scan" its row valid now (else null)
function fxBtCalc(mode, pair, d, ps) {
  if (mode === "scan") return fxBtScanOne(pair, d, ps);
  const rows = fxBtOne(pair, d, ps);
  return { rows, nostop: rows.nostop, busy: rows.busy };
}
// the same in a reader (js/labworker.js): the pair's candles come in, nothing is drawn
async function fxBtWorker(mode, pair, bars) {
  const d = { bars, open: {} };
  for (;;) {
    const ps = fxValid(d);
    if (ps) return fxBtCalc(mode, pair, d, ps);
    await fxBtWait(30); // a lookback is being read
  }
}
// every ticked pair read: the candles are loaded a few pairs ahead and read by the pool's workers side by side (on the
// page itself when there are none). sink(pair, result). -> true when it ran to the end
async function fxBtWalk(job, live, mode, sink) {
  const name = labSel.cur || "",
    pool = invFxPoolGet(),
    busy = new Set(),
    ahead = new Map(),
    get = p => ahead.get(p) || (ahead.set(p, fxBtData(p, job)), ahead.get(p)),
    tell = () => ((el => el && (el.textContent = job.said(job)))(document.getElementById(job.sayId)), job === fxBtJob && fxBtLive());
  let err = null;
  job.total = job.pairs.length;
  if (pool) pool.fxjob(JSON.parse(JSON.stringify({ ...labSel, scans: undefined, bts: undefined, fxScans: undefined, fxBts: undefined })));
  for (let i = 0; i < job.pairs.length; i++) {
    const pair = job.pairs[i];
    while (live() && !fxBtHere()) await fxBtWait(300);
    if (!live()) return false;
    if (err) throw err;
    if (fxCanon(fxStWork()) !== job.key || (labSel.cur || "") !== name) return false; // the strategy changed under it
    for (let k = 1; k <= 3; k++) if (job.pairs[i + k]) get(job.pairs[i + k]).catch(() => {});
    try {
      const d = await get(pair);
      if (pool && invFxPool) {
        while (busy.size >= Math.min(FX_BT_READERS, pool.n)) await Promise.race(busy); // only a few cores at once: all of them runs the fans up (user, 2026-12-12)
        const p = pool.fxrun(mode, pair, d.bars).then(
          r => (busy.delete(p), live() && sink(pair, r), job.n++, tell()),
          e => (busy.delete(p), (err = e))
        );
        busy.add(p);
        continue;
      }
      const ps = await fxBtRead(d, live);
      if (!ps) return false;
      sink(pair, fxBtCalc(mode, pair, d, ps));
    } catch (e) {
      if (/Sign in/.test(e.message)) throw e;
      job.failed.push(pair);
    }
    job.n++;
    tell();
    await fxBtWait(0);
  }
  await Promise.all(busy);
  if (err) throw err;
  return live();
}
// a pair's trades for the Backtest: every valid period's, as the setups give them
function fxBtOne(pair, d, ps) {
  const L = d.bars[fxM.fine],
    pip = fxM.digits(L) >= 4 ? 1e-4 : 1e-2,
    now = L[L.length - 1].c,
    out = [];
  out.nostop = 0;
  for (const w of ps) {
    const dir = w.dir || fxA().dir || 1,
      add = (e, res, kind, scale, sl, tps) => {
        if (!e || e.t == null || !(e.px > 0) || !res) return;
        const risk = sl != null ? (e.px - sl) * dir : 0;
        if (!(risk > 0)) return void out.nostop++; // no stop, no R
        const open = res.out === "open",
          parts = res.sold.map(q => ({ t: q.t, px: q.px, f: q.f })),
          full = res.out === "target",
          shut = res.out === "stop" || res.out === "part",
          last = parts[parts.length - 1],
          pc = open ? res.run : res.pct,
          row = { tk: pair, key: w.key, t: e.t, px: e.px, dir, kind, scale, now, sl, tps, rem: full ? 0 : Math.max(0, 1 - parts.reduce((m, q) => m + q.f, 0)), xt: full ? last.t : shut ? res.t : null, xp: full ? last.px : shut ? res.px : null, why: full ? "tp" : shut ? res.why || "stop" : "", r: open ? res.runR : res.r, pips: ((pc / 100) * e.px) / pip, sp: risk / pip, pip, dg: fxM.digits(L) };
        if (parts.length) row.parts = parts;
        if (row.r == null) return;
        if (out.some(q => q.t === row.t && q.px === row.px && q.kind === row.kind && q.scale === row.scale && q.sl === row.sl)) return; // one pattern read twice
        out.push(row);
      };
    try {
      add(fxEntry(d, w), fxOutcome(d, w), fxSetupName(fxPick(d, w)), false, fxStop(d, w), (fxTargets(d, w) || []).filter(x => x.px != null).map(x => ({ px: x.px, f: x.f })));
      for (const a of fxAdds(d, w)) add(a.e, a.res, fxSetupName(a.j), true, null, []);
    } catch {}
  }
  // one trade at a time on a pair: a period that fills while an earlier trade is still open is the same move taken
  // again, and is left out (counted in busy). A trade may start on the candle the one before went out
  const kept = [];
  let free = -Infinity; // when the trade before went out (Infinity: still open)
  for (const e of out.sort((a, b) => a.t - b.t)) {
    if (e.t < free) continue;
    kept.push(e);
    free = e.xt == null ? Infinity : e.xt;
  }
  kept.nostop = out.nostop;
  kept.busy = out.length - kept.length;
  return kept;
}
const fxBtSum = rows => {
  const cl = rows.filter(e => e.xt != null);
  return { n: rows.length, win: cl.length ? cl.filter(e => e.r > 0 && !fxBtIsBe(e.r)).length / cl.length : null, avg: rows.length ? rows.reduce((m, e) => m + e.r, 0) / rows.length : null, tot: rows.reduce((m, e) => m + e.r, 0) };
};
async function fxBtRun() {
  const name = labSel.cur || "",
    run = {},
    job = (fxBtJob = { key: fxCanon(fxStWork()), pairs: fxBtPairs(), n: 0, total: 0, rows: [], failed: [], nostop: 0, busy: 0, run, name, said: fxBtSaid, sayId: "fxBtN" }),
    live = () => fxBtJob === job;
  labRender();
  try {
    const done = await fxBtWalk(job, live, "bt", (pair, r) => (job.rows.push(...r.rows), (job.nostop += r.nostop), (job.busy += r.busy || 0)));
    if (!live()) return;
    if (!done) fxBtJob = null;
    else {
      delete job.run;
      job.at = Date.now();
      (labSel.fxBts ||= {})[name] = { at: job.at, key: job.key, total: job.total, ...fxBtSum(job.rows) };
      labSave();
    }
  } catch (e) {
    fxBtJob = { key: job.key, pairs: job.pairs, err: String(e.message || e), name };
  }
  labRender();
}
// the trades of a run inside the period, with money at the risk per trade: { es, unit (money per R, 0: none), curve, ... }
function fxBtView(job) {
  const b = fxBtSet(),
    [t0, t1] = invBtPeriod(b),
    es = job.rows.filter(e => e.t >= t0 && e.t < t1),
    cap = +b.cap > 0 ? +b.cap : 0,
    unit = cap ? (cap * (+b.risk > 0 ? +b.risk : 1)) / 100 : 0,
    now = Date.now(),
    closed = es.filter(e => e.xt != null).sort((x, y) => x.xt - y.xt),
    open = es.filter(e => e.xt == null),
    base = cap || 0,
    f = r => (unit ? base + r * unit : r),
    pts = [];
  let cum = 0,
    peak = 0,
    dd = 0;
  const track = r => ((peak = Math.max(peak, r)), (dd = Math.max(dd, peak - r)));
  if (es.length) pts.push({ v: f(0), x: fxBtDay(Math.min(...es.map(e => e.t))), tip: `Start${unit ? ` · ${invMoney(base)}` : ""}` });
  for (const e of closed) (cum += e.r), track(cum), pts.push({ v: f(cum), x: fxBtDay(e.xt), tip: `${fxBtDay(e.xt)} · ${e.tk} ${fxBtR(e.r)}${unit ? ` · ${fxBtMoney(e.r * unit)}` : ""} · total ${fxBtR(cum)}` });
  const live = open.reduce((m, e) => m + e.r, 0);
  if (open.length) (cum += live), track(cum), pts.push({ v: f(cum), x: fxBtDay(now), tip: `Now · ${open.length} open at their last close ${fxBtR(live)}` });
  return { es, unit, cap, curve: pts, tot: cum, dd, peak, closed, open };
}
function fxBtCurveSvg(curve, cap, h, w) {
  fxBtCurveLast = { curve, cap };
  return lineChart(curve, { label: cap ? "Account value over time" : "Result in R over time", fmt: cap ? invMoneyShort : v => `${v > 0 ? "+" : ""}${+v.toFixed(1)}R`, zero: !cap, h, w });
}
function fxBtFit() {
  const box = document.querySelector("#fxBtRes .invcurve");
  if (!box || !fxBtCurveLast || !box.clientWidth) return;
  const w = box.clientWidth < 600 ? Math.max(320, box.clientWidth) : 640;
  box.innerHTML = fxBtCurveSvg(fxBtCurveLast.curve, fxBtCurveLast.cap, Math.max(200, Math.round((w * box.clientHeight) / box.clientWidth)), w);
}
addEventListener("resize", () => (clearTimeout(fxBtFit.h), (fxBtFit.h = setTimeout(fxBtFit, 120))));
FX_MARKETS.fx.bt = {
  renamed(a, b) {
    const L = labSel.fxBts;
    if (L && L[a]) (L[b] = L[a]), delete L[a];
  },
  card(q) {
    const r = (labSel.fxBts || {})[q.name];
    return `<dt>Backtest</dt><dd>${r ? `${r.n} trades · ${r.win == null ? "none closed yet" : `${Math.round(r.win * 100)}% won`} · ${r.avg == null ? "–" : fxBtR(r.avg)} on average <span class="when">${fxBtDay(r.at)}${r.key !== fxCanon({ a: q.a, setups: q.setups }) ? " · before the last changes" : ""}</span>` : `<span class="meta">Not run yet</span>`}</dd>`;
  },
  html(v) {
    const b = fxBtSet(),
      mine = fxBtJob && fxBtJob.name === (labSel.cur || "") ? fxBtJob : null,
      run = mine && mine.run ? mine : null,
      r = mine && mine.rows ? mine : null, // while it runs too: the trades so far
      old = r && !run && (r.key !== fxCanon(fxStWork()) || r.pairs.join() !== fxBtPairs().join()),
      num = (k, ph, w, al, ti) => `<input type="number" name="fxBtIn" data-k="${k}" min="0" step="any" inputmode="decimal" placeholder="${ph}" value="${esc(String(b[k] ?? ""))}" style="width:${w}" aria-label="${al}" title="${ti}"/>`,
      bar = `<div class="panel"><div class="invrunbar">${fxBtPairCtl("fxBtPairs", !!run)}
      <div class="f"><span>Period</span><div class="segs" role="radiogroup" aria-label="Period">${FX_BT_SPAN.map(([k, l]) => `<label class="seg"><input type="radio" name="fxBtSpan" value="${k}" ${b.span === k ? "checked" : ""}/><span>${l}</span></label>`).join("")}</div></div>
      ${b.span === "custom" ? `<div class="f"><span>From</span><input type="date" name="fxBtFrom" value="${esc(b.from || "")}" aria-label="Period from"/></div><div class="f"><span>Until</span><input type="date" name="fxBtTo" value="${esc(b.to || "")}" aria-label="Period until"/></div>` : ""}
      <span class="brk"></span>
      <div class="f"><span>Account size</span>${num("cap", "10000", "8em", "Account size", "The account the trades are taken on, in its own currency. Empty: results in R only")}</div>
      <div class="f"><span>Risk per trade (%)</span>${num("risk", "1", "6em", "Risk per trade in %", "What a trade that hits its stop loses, in % of the account size. Not compounded: it is always of this size, as the trading plan says")}</div></div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:14px">${run ? `<button type="button" class="btn small ghost" id="fxBtStop">Stop</button><span class="hint" style="margin:0" id="fxBtN">${fxBtSaid(run)}</span>` : `<button type="button" class="btn small" id="fxBtGo" title="Every valid period of every ticked pair, traded as the setups say. A pair not opened before is downloaded first">${r ? "Run again" : "Run backtest"}</button>${old ? `<span class="hint" style="margin:0">The strategy or the pairs changed since this run</span>` : !r ? `<span class="hint" style="margin:0">Not run yet in this session</span>` : ""}`}${mine && mine.err ? `<span class="hint" style="margin:0;color:var(--bad)">${esc(mine.err)}</span>` : ""}</div></div>`;
    if (!r) return `<div id="fxBtRes" style="display:grid;gap:20px;min-width:0">${bar}</div>`;
    return `<div id="fxBtRes" style="display:grid;gap:20px;min-width:0">${bar}<div id="fxBtBody" style="display:grid;gap:20px;min-width:0">${fxBtBody(r)}</div></div>`;
  },
  // the figures and the trades of a run (also while it still runs: redrawn by fxBtLive)
  body: r => fxBtBody(r),
  bind(v) {
    const b = fxBtSet(),
      keep = () => {
        const y = scrollY;
        labSave(), labRender(), scrollTo(0, y);
      };
    if (!v.querySelector("#fxBtRes")) return;
    fxBtPairBind(v, "fxBtPairs");
    if (v.querySelector("#fxBtGo")) v.querySelector("#fxBtGo").onclick = () => fxBtRun();
    if (v.querySelector("#fxBtStop")) v.querySelector("#fxBtStop").onclick = () => ((fxBtJob = null), labRender());
    v.querySelectorAll('input[name="fxBtIn"]').forEach(i => (i.onchange = () => ((b[i.dataset.k] = i.value), keep())));
    v.querySelectorAll('input[name="fxBtSpan"]').forEach(i => (i.onchange = () => ((b.span = i.value), keep())));
    for (const [n, k] of [["From", "from"], ["To", "to"]]) {
      const i = v.querySelector(`[name="fxBt${n}"]`);
      if (i) i.onchange = () => ((b[k] = i.value), keep());
    }
    fxBtBodyBind(v);
  },
};
function fxBtBodyBind(v) {
  if (v.querySelector(".invcurve")) requestAnimationFrame(fxBtFit);
  v.querySelectorAll("[data-fxbtsort]").forEach(h => {
    const k = h.dataset.fxbtsort,
      go = () => ((fxBtSort = { k, d: fxBtSort.k === k ? -fxBtSort.d : k === "tk" || k === "kind" ? 1 : -1 }), labSave(), labRender());
    h.onclick = go;
    h.onkeydown = ev => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), go());
  });
  v.querySelectorAll("[data-fxbt]").forEach(tr => {
    tr.onclick = () => fxBtPop(fxBtJob.shown.slice(0, 400), +tr.dataset.fxbt);
    tr.onkeydown = e => void (e.key === "Enter" && tr.onclick());
  });
}
// the trades found so far, shown while the run goes on (at most about once a second)
let fxBtLiveAt = 0;
function fxBtLive() {
  const el = document.getElementById("fxBtBody"),
    j = fxBtJob;
  if (!el || !j || !j.rows || Date.now() - fxBtLiveAt < 900) return;
  fxBtLiveAt = Date.now();
  el.innerHTML = fxBtBody(j);
  fxBtBodyBind(el);
}
function fxBtBody(r) {
  {
    const b = fxBtSet(),
      V = fxBtView(r),
      { es, unit, cap, curve } = V,
      run = !!r.run,
      note = `${r.failed.length ? `${r.failed.length} pair${r.failed.length > 1 ? "s" : ""} could not be read (${esc(r.failed.join(", "))}). ` : ""}${r.nostop ? `${r.nostop} trade${r.nostop > 1 ? "s" : ""} left out: no stop, so no R. ` : ""}${r.busy ? `${r.busy} trade${r.busy > 1 ? "s" : ""} left out: the pair already had a trade open.` : ""}`,
      dash = !es.length ? (run ? "" : `<div class="panel"><p class="hint" style="margin:0">No trade in this period.${note ? " " + note : ""}</p></div>`) : fxBtDash(V, r, note),
      so = fxBtSort,
      SORT = { t: e => e.t, tk: e => e.tk, kind: e => e.kind, res: e => e.r, pnl: e => e.r, pips: e => e.pips, px: e => e.px, sp: e => e.sp, held: e => (e.xt ?? Date.now()) - e.t },
      sv = SORT[so.k] || SORT.t,
      th = (k, l, rt) => `<th${rt ? ` class="r"` : ""} data-fxbtsort="${k}" tabindex="0" role="button" style="cursor:pointer" aria-sort="${so.k === k ? (so.d < 0 ? "descending" : "ascending") : "none"}">${l}${so.k === k ? (so.d < 0 ? " ▾" : " ▴") : ""}</th>`,
      MAX = 400,
      list = (r.shown = es
        .map(e => [e, sv(e)])
        .sort((x, y) => (x[1] == null) - (y[1] == null) || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) * so.d || y[0].t - x[0].t)
        .map(x => x[0]));
    return `${dash}${
      es.length
        ? `<div class="panel"><h2>Trades</h2><p class="hint">${es.length} trades on ${new Set(es.map(e => e.tk)).size} of ${r.total} pairs · ${r.at ? `run ${fxBtDay(r.at)}` : "still running"}</p><style>#fxBtRes .strades th.r,#fxBtRes .strades td.r{padding-left:14px}#fxBtRes .strades td,#fxBtRes .strades th{white-space:nowrap}</style><div style="max-height:60vh;overflow:auto"><table class="trades strades"><thead><tr>${th("t", "Date")}${th("tk", "Pair")}${th("kind", "Setup")}${th("res", "Result")}${unit ? th("pnl", "P&amp;L", 1) : ""}${th("pips", "Pips", 1)}${th("px", "Entry", 1)}${th("sp", "Stop", 1)}<th>Exits</th>${th("held", "Held", 1)}</tr></thead><tbody>${list
            .slice(0, MAX)
            .map((e, i) => {
              const oc = e.xt == null ? "open" : fxBtIsBe(e.r) ? "be" : e.r > 0 ? "win" : "loss",
                exits = [e.parts ? `${e.parts.length} TP` : "", e.why === "stop" ? "stop" : e.why === "trail" ? "trail" : e.why === "be" ? "BE" : e.xt == null && e.parts ? "open" : ""].filter(Boolean).join(" · "),
                days = Math.round(((e.xt ?? Date.now()) - e.t) / 864e5);
              return `<tr class="clickrow" data-fxbt="${i}" tabindex="0" title="Open trade"><td class="num c-date">${fxBtDay(e.t)}</td><td class="c-pair">${esc(e.tk)}</td><td class="c-concept">${esc(e.kind)}${e.dir < 0 ? " · short" : ""}${e.scale ? " · scale in" : ""}</td><td class="c-res"><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}<b class="num">${fxBtR(e.r)}</b></span></td>${unit ? `<td class="r num ${e.r > 0 ? "pos" : e.r < 0 ? "neg" : ""}">${fxBtMoney(e.r * unit)}</td>` : ""}<td class="r num">${fxBtPips(e.pips)}</td><td class="r num">${labFmt(e.px, e.dg)}</td><td class="r num">${e.sp.toFixed(1)}</td><td>${exits || "—"}</td><td class="r num">${days}d</td></tr>`;
            })
            .join("")}</tbody></table></div>${list.length > MAX ? `<p class="hint">The first ${MAX} of ${list.length}.</p>` : ""}</div>`
        : ""
    }`;
  }
}
// the figures: tiles, what the trades ended in, the curve, then by year / setup / pair
function fxBtDash(V, job, note) {
  const { es, unit, cap, curve, dd, peak, tot, closed, open } = V,
    n = es.length,
    cls = x => (x > 0 ? "pos" : x < 0 ? "neg" : ""),
    sum = a => a.reduce((m, x) => m + x, 0),
    wins = es.filter(e => e.r > 0 && !fxBtIsBe(e.r)),
    loss = es.filter(e => e.r < 0 && !fxBtIsBe(e.r)),
    be = n - wins.length - loss.length,
    gw = sum(wins.map(e => e.r)),
    gl = -sum(loss.map(e => e.r)),
    pf = gl > 0 ? gw / gl : null,
    avg = tot / n,
    tile = (l, val, c = "", sub = "") => `<div class="tile"><span class="eyebrow">${l}</span><b class="${c}">${val}</b>${sub ? `<small class="hint" style="margin:0">${sub}</small>` : ""}</div>`,
    seg = (k, c, l) => (k ? `<div class="bseg" style="flex:${k};background:${c}" data-tip="${l} · ${k} trade${k > 1 ? "s" : ""} (${Math.round((k / n) * 100)}%)"></div>` : ""),
    cnt = (l, k) => `<div><dt>${l}</dt><dd class="num">${k} <span class="hint">(${Math.round((k / n) * 100)}%)</span></dd></div>`,
    took = closed.filter(e => e.why === "tp" || (e.parts && e.why !== "stop" && e.why !== "trail" && e.why !== "be")).length,
    stopped = closed.filter(e => e.why === "stop" && !e.parts).length,
    trailed = closed.filter(e => e.why === "trail").length,
    held = closed.length ? sum(closed.map(e => e.xt - e.t)) / closed.length / 864e5 : null,
    yrs = {};
  for (const e of es) (yrs[new Date(e.t).getUTCFullYear()] ||= []).push(e);
  const byYear = Object.keys(yrs).sort().map(y => (v => ({ v: +sum(v.map(e => e.r)).toFixed(1), x: `${y} (${v.length})`, tip: `Opened in ${y} · ${fxBtR(sum(v.map(e => e.r)))}${unit ? ` · ${fxBtMoney(sum(v.map(e => e.r)) * unit)}` : ""} · ${v.length} trade${v.length > 1 ? "s" : ""} · ${Math.round((v.filter(e => e.r > 0 && !fxBtIsBe(e.r)).length / v.length) * 100)}% won` }))(yrs[y])),
    grp = key => Object.entries(es.reduce((m, e) => ((m[key(e)] ||= []).push(e), m), {})).sort((x, y) => sum(y[1].map(e => e.r)) - sum(x[1].map(e => e.r))),
    table = (title, head, g, h) => `<div class="panel"><h2>${title}</h2>${h ? `<div style="max-height:320px;overflow:auto">` : ""}<table class="trades strades"><thead><tr><th>${head}</th><th class="r">Trades</th><th class="r">Win rate</th><th class="r">Average</th><th class="r">Total</th></tr></thead><tbody>${g.map(([k, v]) => (t => `<tr><td>${esc(k)}</td><td class="num r">${v.length}</td><td class="num r">${Math.round((v.filter(e => e.r > 0 && !fxBtIsBe(e.r)).length / v.length) * 100)}%</td><td class="num r ${cls(t)}">${fxBtR(t / v.length)}</td><td class="num r ${cls(t)}">${fxBtR(t)}</td></tr>`)(sum(v.map(e => e.r)))).join("")}</tbody></table>${h ? "</div>" : ""}</div>`,
    ddTxt = unit ? `−${invMoney(dd * unit)}` : fxBtR(-dd);
  fxBtCurveLast = { curve, cap };
  return `<div class="ov">
  <div class="ov-left">
    <div class="tiles">${(unit ? tile("Account now", invMoney(cap + tot * unit), "", `<span class="${cls(tot)}">${fxBtMoney(tot * unit)}</span> on ${invMoney(cap)}`) : "") +
      tile("Total result", fxBtR(tot), cls(tot), `${n} trades${open.length ? ` · ${open.length} open` : ""}`) +
      tile("Win rate", closed.length ? `${Math.round((wins.filter(e => e.xt != null).length / closed.length) * 100)}%` : "–", "", `of ${closed.length} closed · average ${fxBtR(avg)}`) +
      tile("Profit factor", pf == null ? (gw > 0 ? "∞" : "–") : pf.toFixed(2), pf != null && pf < 1 ? "neg" : "", `won ${fxBtR(gw)} · lost ${fxBtR(-gl)}`) +
      tile("Max drawdown", dd ? (unit ? `−${(((dd * unit) / (cap + peak * unit)) * 100).toFixed(1)}%` : fxBtR(-dd)) : "0", dd ? "neg" : "", dd && unit ? `${ddTxt} from the peak` : "from the peak")}</div>
    <small class="hint" style="margin:0">${unit ? `${+fxBtSet().risk || 1}% risk per trade on ${invMoney(cap)}, not compounded. ` : ""}Closed trades count at their exit, open ones at the last close.${note ? " " + note : ""}</small>
    <div class="panel"><span class="eyebrow">Result</span>
      <div class="bstack" role="img" aria-label="${wins.length} won, ${loss.length} lost">${seg(wins.length, "var(--good)", "Won")}${seg(be, "var(--be)", "Break even")}${seg(loss.length, "var(--bad)", "Lost")}</div>
      <div class="blegend"><span><i style="background:var(--good)"></i>Won <b class="num">${wins.length}</b> <em>${Math.round((wins.length / n) * 100)}%</em></span>${be ? `<span><i style="background:var(--be)"></i>Break even <b class="num">${be}</b> <em>${Math.round((be / n) * 100)}%</em></span>` : ""}<span><i style="background:var(--bad)"></i>Lost <b class="num">${loss.length}</b> <em>${Math.round((loss.length / n) * 100)}%</em></span></div>
      <dl class="minis"><div><dt>Average win / loss</dt><dd class="num"><span class="pos">${fxBtR(wins.length ? gw / wins.length : 0)}</span> / <span class="neg">${fxBtR(loss.length ? -gl / loss.length : 0)}</span></dd></div><div><dt>Best / worst</dt><dd class="num">${fxBtR(Math.max(...es.map(e => e.r)))} / ${fxBtR(Math.min(...es.map(e => e.r)))}</dd></div>${took ? cnt("Took profit", took) : ""}${stopped ? cnt("Stopped out", stopped) : ""}${trailed ? cnt("Out on the trailing stop", trailed) : ""}${held != null ? `<div><dt>Avg holding time, closed</dt><dd class="num">${held >= 14 ? `${(held / 7).toFixed(1)} weeks` : `${held.toFixed(1)} days`}</dd></div>` : ""}</dl>
    </div>
  </div>
  <div class="panel ov-right">
    <span class="eyebrow">${unit ? "Account" : "Result"}</span><h2>${unit ? "Account value" : "Result in R"} over time</h2>
    <p class="hint" style="margin:0">${unit ? `${invMoney(cap)} at the start, each trade at ${+fxBtSet().risk || 1}% risk.` : "Each trade at its result in R."} Closed trades at their exit.</p>
    <div class="invcurve" style="flex:1;min-height:240px;position:relative">${fxBtCurveSvg(curve, cap, 340)}</div>
  </div></div>
  <div class="jcharts" style="max-width:820px">
    <div class="panel"><span class="eyebrow">By the year a trade was opened</span><h2>Result per year</h2><p class="hint" style="margin:0">Each trade counts in the year it was opened, with its whole result (the number of trades in brackets).</p>${barChart(byYear, { label: "Result by entry year", fmt: v => `${v > 0 ? "+" : ""}${v}R` })}</div>
    ${grp(e => e.kind).length > 1 ? table("By setup", "Setup", grp(e => e.kind)) : ""}
    ${grp(e => e.tk).length > 1 ? table("By pair", "Pair", grp(e => e.tk), true) : ""}
  </div>`;
}
// one trade of the Backtest in a sheet: History's own chart on the trade's period, the trade and its exits. The Lab's
// pair, period and candles come back when it closes
let fxBtPopAt = null, // { list, i }
  fxBtPopKeep = null;
function fxBtPop(list, i) {
  document.querySelector("#fxBtPop")?.remove();
  document.removeEventListener("keydown", fxBtPopKey);
  const S = labSel,
    e = list && list[i];
  fxHost = null;
  if (!e) {
    if (fxBtPopKeep) (S.fxPair = fxBtPopKeep.pair), (S.fxPer = fxBtPopKeep.per), (S.fxTf = fxBtPopKeep.tf), (fxView = fxBtPopKeep.view), (fxBtPopKeep = null), labSave();
    return void (fxBtPopAt = null);
  }
  fxBtPopKeep ||= { pair: S.fxPair, per: S.fxPer, tf: S.fxTf, view: fxView };
  fxBtPopAt = { list, i };
  const b = fxBtSet(),
    cap = +b.cap > 0 ? +b.cap : 0,
    unit = cap ? (cap * (+b.risk > 0 ? +b.risk : 1)) / 100 : 0,
    f = v => labFmt(v, e.dg),
    pipsOf = px => ((px - e.px) * e.dir) / e.pip,
    oc = e.xt == null ? "open" : fxBtIsBe(e.r) ? "be" : e.r > 0 ? "win" : "loss",
    ro = (l, v) => `<label class="f"><span>${l}</span><input type="text" readonly value="${esc(String(v))}"></label>`,
    rOf = px => ((px - e.px) * e.dir) / (e.sp * e.pip),
    exits = [...(e.parts || []).map(q => [q.f, q.px, q.t, "Target"]), ...(e.why === "stop" || e.why === "be" || e.why === "trail" ? [[e.rem ?? 1, e.xp, e.xt, e.why === "be" ? "Break even" : e.why === "trail" ? "Trailing stop" : "Stop loss"]] : [])],
    left = e.xt == null ? (e.rem ?? 1) : 0,
    plan = left ? (e.tps || []).slice((e.parts || []).length).map(g => [g.f, g.px, null, "Target"]) : [],
    exRow = ([fr, px, t, how]) => `<div class="exrow" style="grid-template-columns:110px 170px 90px 150px minmax(0,1fr);grid-template-areas:'a b c d e'"><label style="grid-area:a"><span>% of position</span><input type="text" readonly value="${+(fr * 100).toFixed(1)}"></label><label style="grid-area:b"><span>Price</span><input type="text" readonly value="${f(px)} (${fxBtPips(pipsOf(px))} pips)"></label><label style="grid-area:c"><span>Result</span><input type="text" readonly value="${fxBtR(rOf(px))}"></label><label style="grid-area:d"><span>Date</span><input type="text" readonly value="${t == null ? "Not yet" : fxWhen(t)}"></label><label style="grid-area:e"><span>Exit</span><input type="text" readonly value="${how}"></label></div>`,
    el = document.createElement("div");
  el.className = "sheet";
  el.id = "fxBtPop";
  el.innerHTML = `<div class="scrim" data-x></div><div class="sheet-inner" role="dialog" aria-modal="true" aria-labelledby="fxBtPopT" tabindex="-1" style="width:min(100%,1040px)">
    <form onsubmit="return false" autocomplete="off">
      <div class="formhead"><span class="chip">Backtest</span><h3 id="fxBtPopT">${esc(e.tk)}</h3><span class="restag ${oc}">${{ win: "Win", loss: "Loss", be: "BE", open: "Open" }[oc]}<b class="num">${fxBtR(e.r)}</b></span>
        <span class="row" style="gap:6px;align-items:center"><button type="button" class="btn small ghost" data-step="-1" ${i <= 0 ? "disabled" : ""}>‹ Prev</button><small class="hint" style="margin:0">${i + 1} / ${list.length}</small><button type="button" class="btn small ghost" data-step="1" ${i >= list.length - 1 ? "disabled" : ""}>Next ›</button></span>
        <span class="fhr"><button type="button" class="btn small ghost" data-hist>Open in History</button> <button type="button" class="btn small ghost closex" data-x>Close</button></span></div>
      <fieldset><legend>Chart</legend>
        <div style="margin-bottom:8px;display:flex;align-items:center;gap:6px"><div class="segs" role="radiogroup" aria-label="Candles" id="fxBtPopTfs"></div><small id="fxInfo" class="hint num" style="margin:0 0 0 10px">Scroll to zoom · drag to move · double-click to reset</small></div>
        <div id="fxChartBox" style="touch-action:none;cursor:crosshair;user-select:none"></div></fieldset>
      <fieldset><legend>Trade</legend><div class="fields">
        ${ro("Entry", fxWhen(e.t))}${ro("Setup", `${e.kind}${e.dir < 0 ? " · short" : " · long"}${e.scale ? " · scale in" : ""}`)}${ro("Entry price", f(e.px))}${ro("Initial stop", `${f(e.sl)} (${e.sp.toFixed(1)} pips)`)}
        ${ro("Result", `${fxBtR(e.r)} · ${fxBtPips(e.pips)} pips${unit ? ` · ${fxBtMoney(e.r * unit)}` : ""}${e.xt == null ? " (open, at the last close)" : ""}`)}${unit ? ro("Risk", `${invMoney(unit)} (${+b.risk || 1}% of ${invMoney(cap)})`) : ""}
      </div></fieldset>
      ${
        exits.length || plan.length
          ? `<fieldset><legend>Exits</legend>${exits.map(exRow).join("")}
        ${left > 0 ? `<p class="hint" style="margin:8px 0 0">${+(left * 100).toFixed(1)}% still open, at ${f(e.now)} now (${fxBtPips(pipsOf(e.now))} pips).${plan.length ? " The plan for it:" : ""}</p>` : ""}
        ${plan.map(exRow).join("")}</fieldset>`
          : ""
      }
      <div style="height:20px"></div>
    </form></div>`;
  document.body.appendChild(el);
  el.querySelectorAll("[data-x]").forEach(x => (x.onclick = () => fxBtPop()));
  el.querySelectorAll("[data-step]").forEach(x => (x.onclick = () => fxBtPop(list, i + +x.dataset.step)));
  el.querySelector("[data-hist]").onclick = () => {
    fxBtPopKeep = null;
    fxBtPop();
    (S.fxPair = e.tk), (S.fxPer = e.key), (S.fxTab = "ticker"), (fxView = null);
    labSave(), labRender(), document.querySelector("#view-lab nav.invnav")?.scrollIntoView();
  };
  const d = fxData[e.tk],
    box = el.querySelector("#fxChartBox");
  if (!(d && d.bars)) box.innerHTML = `<p class="hint">No candles.</p>`;
  else {
    (S.fxPair = e.tk), (S.fxPer = e.key), (S.fxTf = fxM.open), (fxView = null);
    const draw = () => {
      if (fxBtPopAt?.list !== list || fxBtPopAt.i !== i) return;
      if (!fxValid(d)) return void setTimeout(draw, 60); // a lookback is being read
      fxHost = el;
      el.querySelector("#fxBtPopTfs").innerHTML = FX_TF.map(([k, , s]) => `<label class="seg"><input type="radio" name="fxBtPopTf" value="${k}" ${fxTfNow(d) === k ? "checked" : ""}><span>${s}</span></label>`).join("");
      el.querySelectorAll('input[name="fxBtPopTf"]').forEach(x => (x.onchange = () => ((S.fxTf = x.value), (fxView = null), draw())));
      (box.innerHTML = fxPlot(d)), fxPlotBind(d);
    };
    draw();
  }
  document.addEventListener("keydown", fxBtPopKey);
  el.querySelector(".sheet-inner").focus();
}
// Esc closes; the arrows step as Prev / Next do
function fxBtPopKey(ev) {
  const p = fxBtPopAt;
  if (!p) return;
  if (ev.key === "Escape") fxBtPop();
  else if ((ev.key === "ArrowLeft" || ev.key === "ArrowRight") && !/^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) {
    const j = p.i + (ev.key === "ArrowLeft" ? -1 : 1);
    if (j >= 0 && j < p.list.length) fxBtPop(p.list, j);
  }
}
/* Screener: the pairs with a period valid now, read with the strategy on screen. On demand (Scan). The last scan of a
   strategy is kept (labSel.fxScans[name]) so its card shows what was valid then. */
function fxBtScanOne(pair, d, ps) {
  const w = ps.find(p => p.to === Infinity);
  if (!w) return null;
  const L = d.bars[fxM.fine],
    pip = fxM.digits(L) >= 4 ? 1e-4 : 1e-2,
    close = (d.open && d.open[fxM.fine] ? d.open[fxM.fine] : L[L.length - 1]).c,
    out = { t: pair, key: w.key, from: w.from, dir: w.dir || fxA().dir || 1, on: w.pats.map(p => p.name).join(", "), close, dg: fxM.digits(L) };
  try {
    const e = fxEntry(d, w),
      sp = fxStop(d, w);
    if (e) Object.assign(out, { su: fxSetups().length > 1 ? fxSetupName(fxPick(d, w)) : "", lvl: e.lvl, et: e.t, px: e.px, mkt: e.type === "market" });
    const ref = out.px ?? out.lvl;
    if (sp != null && ref != null) out.sp = Math.abs(ref - sp) / pip;
    if (out.lvl != null && out.et == null) out.away = ((out.lvl - close) * out.dir * -1) / pip; // pips the price still has to travel to the limit
  } catch {}
  return out;
}
async function fxBtScanRun() {
  const name = labSel.cur || "",
    job = (fxBtScanJob = { key: fxCanon(fxStWork()), pairs: fxBtPairs(), n: 0, total: 0, rows: [], failed: [], run: {}, said: fxBtScanSaid, sayId: "fxScanN" }),
    live = () => fxBtScanJob === job;
  labRender();
  try {
    const done = await fxBtWalk(job, live, "scan", (pair, hit) => hit && job.rows.push(hit));
    if (!live()) return;
    if (done) ((labSel.fxScans ||= {})[name] = { at: Date.now(), key: job.key, pairs: job.pairs, total: job.total, rows: job.rows.sort((a, b) => b.from - a.from) }), labSave();
    fxBtScanJob = null;
  } catch (e) {
    fxBtScanJob = { key: job.key, pairs: job.pairs, err: String(e.message || e) };
  }
  labRender();
}
FX_MARKETS.fx.scan = {
  last: name => (labSel.fxScans || {})[name || ""] || null,
  renamed(a, b) {
    const L = labSel.fxScans;
    if (L && L[a]) (L[b] = L[a]), delete L[a];
  },
  // on a strategy's card: its pairs valid at the last scan, a chip opens the strategy on that pair
  card(q) {
    const r = this.last(q.name);
    if (!r) return `<dt>Valid now</dt><dd><span class="meta">Not scanned yet</span></dd>`;
    const old = r.key !== fxCanon({ a: q.a, setups: q.setups });
    return `<dt>Valid now</dt><dd><b>${r.rows.length}</b> of ${r.total} pairs <span class="when">${fxBtDay(r.at)}${old ? " · before the last changes" : ""}</span>${r.rows.length ? `<div class="invtks" style="margin-top:6px">${r.rows.map(x => `<button type="button" class="invtk" data-tk="${esc(x.t)}" title="${x.dir < 0 ? "short" : "long"} · valid since ${fxBtDay(x.from)}">${esc(x.t)}</button>`).join("")}</div>` : ""}</dd>`;
  },
  html(v) {
    const S = labSel,
      run = fxBtScanJob && fxBtScanJob.run ? fxBtScanJob : null,
      r = run || this.last(S.cur),
      old = r && !run && r.key !== fxCanon(fxStWork()),
      rows = r ? r.rows : [],
      ent = x => (x.et != null ? `Filled ${fxBtDay(x.et)} at ${labFmt(x.px, x.dg)}` : x.lvl != null ? `Limit at ${labFmt(x.lvl, x.dg)} <span class="hint" style="margin:0">${x.away > 0 ? `${x.away.toFixed(0)} pips away` : "reached"}</span>` : `<span class="hint" style="margin:0">${x.mkt ? "–" : "No level"}</span>`);
    return `<div class="panel">${invFxHead("Screener")}
      <div class="invrunbar" style="margin-bottom:12px">${fxBtPairCtl("fxScanPairs", !!run)}</div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${run ? `<button type="button" class="btn small ghost" id="fxScanStop">Stop</button><span class="hint" style="margin:0" id="fxScanN">${fxBtScanSaid(run)}</span>` : `<button type="button" class="btn small" id="fxScanGo" title="Read every ticked pair with the analysis and setups on screen. A pair not opened before is downloaded first">Scan</button>${r ? `<span class="hint" style="margin:0">${rows.length} of ${r.total} pairs valid now, scanned ${fxBtDay(r.at)}${old ? ". The strategy has changed since: scan again" : ""}</span>` : ""}`}${fxBtScanJob && fxBtScanJob.err ? `<span class="hint" style="margin:0;color:var(--bad)">${esc(fxBtScanJob.err)}</span>` : ""}</div>
      ${r && rows.length ? `<div style="margin-top:12px;max-height:45vh;overflow:auto"><table class="invtab"><thead><tr><th>Pair</th><th>Side</th><th>Valid from</th><th>On</th><th>Entry</th><th>Stop</th><th>Close</th></tr></thead><tbody>${rows.map(x => `<tr class="clickrow${S.scanPick && x.t === S.fxPair ? " sel" : ""}" data-fxscan="${esc(x.t)}" tabindex="0"><td><b>${esc(x.t)}</b></td><td>${x.dir < 0 ? "Short" : "Long"}</td><td class="num">${fxBtDay(x.from)}</td><td>${esc(x.on)}</td><td class="num">${ent(x)}${x.su ? `<br><span class="hint" style="margin:0">${esc(x.su)}</span>` : ""}</td><td class="num">${x.sp != null ? `${x.sp.toFixed(1)} pips` : `<span class="hint" style="margin:0">–</span>`}</td><td class="num">${labFmt(x.close, x.dg)}</td></tr>`).join("")}</tbody></table></div>` : r && !run ? `<p class="hint" style="margin:12px 0 0">No pair valid now.</p>` : ""}</div>`;
  },
  // a pair picked from a scan: it opens on its period valid now
  open(t) {
    const S = labSel;
    (S.fxPair = t), (S.fxPer = null), (S.perNow = true), (S.scanPick = true), (S.fxTab = "scan"), (fxView = null);
  },
  bind(v) {
    const S = labSel;
    fxBtPairBind(v, "fxScanPairs");
    if (v.querySelector("#fxScanGo")) v.querySelector("#fxScanGo").onclick = () => fxBtScanRun();
    if (v.querySelector("#fxScanStop")) v.querySelector("#fxScanStop").onclick = () => ((fxBtScanJob = null), labRender());
    v.querySelectorAll("[data-fxscan]").forEach(tr => {
      // the picked one again: its chart goes
      tr.onclick = () => (S.scanPick && S.fxPair === tr.dataset.fxscan ? (S.scanPick = false) : this.open(tr.dataset.fxscan), labSave(), labRender());
      tr.onkeydown = e => void (e.key === "Enter" && tr.onclick());
    });
  },
};
// a pair opened from a scan: once its candles are there, its period valid now is the picked one
const fxBtRenderBase = labRender;
labRender = function () {
  const S = labSel;
  if (S && S.perNow && fxStHomeOf.fx === false) {
    const d = FX_MARKETS.fx.data[S.fxPair];
    if (d && d.bars) {
      fxUse("fx");
      const ps = fxValid(d);
      if (ps) (S.fxPer = (ps.find(p => p.to === Infinity) || {}).key || null), (fxView = null), delete S.perNow;
    }
  }
  fxBtRenderBase();
};
