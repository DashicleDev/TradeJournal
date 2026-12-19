/*
 * forms.js — Trade forms: forex trade form (weekly → daily → 4H flow), invest trade form with multiple exits,
 * and chart screenshots/links.
 */
/* ---------- trade form ---------- */
const formMode = () => (tab === "backtest" ? "backtest" : "live");
$("#fab").onclick = () => {
  if (tab === "backtest" && !(btOpen && activeProject)) {
    openProjForm(null);
    return;
  }
  if (market === "stocks") {
    openStock();
    return;
  }
  openSheet2();
};
/* ---------- stocks trade form ---------- */
let sEditing = null,
  sMode = "live";
const SLINKS = ["m12", "m6", "m3", "mo", "wk"];
const EXITS = {
  A: [
    ["6M BOC", 40],
    ["3M BOC", 30],
    ["6M −27 FC", 15],
    ["Weekly TS", 15],
  ],
  B: [
    ["3M FS", 60],
    ["6M BOC", 40],
  ],
};
const EXOTHER = ["3M FS", "Weekly TS", "BE", "Stop loss", "Manual"];
const exHows = x => (Array.isArray(x.hows) ? x.hows : x.how ? [x.how] : []);
const exPct = (ph, hows) => {
  const ps = hows.map(h => ((EXITS[ph] || []).find(x => x[0] === h) || [])[1]).filter(v => v != null);
  return ps.length ? ps.reduce((a, b) => a + b, 0) : null;
};
let sExits = [];
let exOpen = -1;
function exChips(i, hows) {
  const ph = radio("sphase"),
    plan = (EXITS[ph] || []).map(x => x[0]),
    all = [...new Set([...plan, ...EXOTHER, ...hows])],
    pc = o => ((EXITS[ph] || []).find(x => x[0] === o) || [])[1];
  return `<div class="ms exms ${exOpen === i ? "open" : ""}"><button type="button" class="ms-field" data-exfield="${i}" aria-haspopup="listbox" aria-expanded="${exOpen === i}">${hows.length ? hows.map(h => `<span class="chip-sel exc">${esc(h)}<span class="x" data-exx="${esc(h)}" data-exi2="${i}" aria-label="Remove ${esc(h)}">×</span></span>`).join("") : '<span class="ph">Choose strategy…</span>'}<span class="caret">▾</span></button>
  <ul class="ms-list" role="listbox" aria-multiselectable="true" ${exOpen === i ? "" : "hidden"}>${all
    .map(o => {
      const on = hows.includes(o);
      return `<li role="option" aria-selected="${on}" data-exhow="${esc(o)}" data-exi2="${i}"><span class="box exb">${on ? "✓" : ""}</span>${esc(o)}</li>`;
    })
    .join("")}</ul></div>`;
}
const sBt = () => sMode === "backtest";
const exPosPct = (x, sh) => (x.shares == null || !sh ? "" : +((x.shares / sh) * 100).toFixed(2));
function exRender() {
  const sh = Number($("#sShares").value) || 0;
  $("#sExits").innerHTML = sExits.length
    ? sExits
        .map(
          (x, i) => `<div class="exrow" data-exi="${i}">
    ${sBt() ? `<label><span>% of position</span><input type="number" min="0" max="100" step="any" inputmode="decimal" data-exk="pct" value="${exPosPct(x, sh)}"></label>` : `<label><span>Shares</span><input type="number" min="0" step="any" inputmode="decimal" data-exk="shares" value="${x.shares ?? ""}"></label>`}
    <label><span>Price</span><input type="number" min="0" step="any" inputmode="decimal" data-exk="price" value="${x.price ?? ""}"></label>
    <label><span>Date</span><input type="date" data-exk="date" value="${esc(x.date || "")}"></label>
    <button type="button" class="acx" data-exdel="${i}" aria-label="Remove exit" title="Remove">✕</button>
    <div class="exhow"><span>Exit strategy</span>${exChips(i, exHows(x))}</div><div class="exfx" data-exfx="${i}"></div></div>`
        )
        .join("")
    : "";
  const ph = radio("sphase");
  $("#sPlanHint").textContent = EXITS[ph]
    ? "Plan: " +
      (() => {
        const E = EXITS[ph],
          raw = E.map(([n, p]) => (sh * p) / 100),
          q = raw.map(Math.floor);
        let left = sh - q.reduce((a, b) => a + b, 0);
        raw
          .map((v, i) => [v - q[i], i])
          .sort((a, b) => b[0] - a[0] || a[1] - b[1])
          .forEach(([, i]) => {
            if (left > 0) {
              q[i]++;
              left--;
            }
          });
        return E.map(([n, p], i) => `${p}% ${n}` + (sh && !sBt() ? ` (${q[i]})` : "")).join(" · ");
      })()
    : "";
  exCalc();
  if (!sBt()) exFx();
}
async function exFx() {
  const cur = $("#sCur").value || "USD",
    en = Number($("#sEntry").value) || 0,
    d0 = $("#sDate").value,
    line = $("#sFxLine");
  const st = sEditing && docs.find(d => d.id === sEditing),
    same = st && st.date === d0 && stCur(st) === cur && st.fxTo === "EUR";
  const rin = cur === "EUR" ? 1 : same && st.fxIn ? st.fxIn : d0 ? await fxGet(d0, cur, "EUR") : null;
  if (line) {
    line.hidden = cur === "EUR" || !d0;
    line.textContent =
      cur === "EUR" || !d0
        ? ""
        : rin
          ? `Rate on ${fmtD(d0)}: 1 ${cur} = ${fmtRate(rin)} EUR`
          : `Rate on ${fmtD(d0)}: not available yet`;
  }
  for (let i = 0; i < sExits.length; i++) {
    const x = sExits[i],
      el = document.querySelector(`[data-exfx="${i}"]`);
    if (!el) continue;
    const sh = Number(x.shares) || 0,
      pr = Number(x.price) || 0;
    if (!x.date || !sh || !pr) {
      el.textContent = "";
      continue;
    }
    const ro = cur === "EUR" ? 1 : x.fx && (!st || st.fxTo === "EUR") ? x.fx : await fxGet(x.date, cur, "EUR");
    const g = ro && rin && en ? sh * (pr * ro - en * rin) : null;
    el.innerHTML = `${cur === "EUR" ? "" : ro ? `1 ${cur} = ${fmtRate(ro)} EUR · ` : "Rate not available yet · "}${g != null ? `Taxable gain <b class="num ${g > 0 ? "pos" : g < 0 ? "neg" : ""}">${g > 0 ? "+" : ""}${fmtEur(g)}</b>` : ""}`;
  }
}
const exFxTried = new Set(); // rates the summary already asked for, so a failed lookup isn't retried on every change
function exCalc() {
  const sh = Number($("#sShares").value) || 0,
    en = Number($("#sEntry").value) || 0,
    sl = Number($("#sStop").value),
    xs = sExits.filter(x => Number(x.shares) > 0 && Number(x.price) > 0);
  const sold = xs.reduce((a, x) => a + Number(x.shares), 0),
    pnl = xs.reduce((a, x) => a + Number(x.shares) * (Number(x.price) - en), 0),
    left0 = sh - sold,
    left = Math.abs(left0) < 1e-9 ? 0 : left0;
  const risk = sh && en && sl && en > sl ? sh * (en - sl) : 0,
    cost = sh * en;
  const cur = $("#sCur").value || "USD",
    money = v => fmtMoney(v, cur);
  if (!sh || !en) {
    $("#sExSum").innerHTML = sExits.length
      ? `<span class="hint" style="margin:0">${sBt() ? "Fill in the entry to see the result." : "Fill in shares bought and entry to see the result."}</span>`
      : "";
    return null;
  }
  const r = risk ? pnl / risk : null,
    ret = cost ? (pnl / cost) * 100 : null;
  if (sBt()) {
    const pc = v => +((v / sh) * 100).toFixed(1) + "%";
    $("#sExSum").innerHTML =
      `<div><span>Closed</span><b class="num">${pc(sold)}</b></div><div><span>Still open</span><b class="num ${left < 0 ? "neg" : ""}">${pc(left)}${left < 0 ? " (over 100%)" : ""}</b></div>
    <div><span>Result</span><b class="num ${pnl > 0 ? "pos" : pnl < 0 ? "neg" : ""}">${xs.length && r != null ? (r > 0 ? "+" : "") + r.toFixed(2) + "R" : xs.length && !risk ? "set a stop" : "—"}</b></div><div><span>Return</span><b class="num ${pnl > 0 ? "pos" : pnl < 0 ? "neg" : ""}">${xs.length && ret != null ? (ret > 0 ? "+" : "") + ret.toFixed(2) + "%" : "—"}</b></div>`;
    {
      const sim = simOf(
        { market: "stocks", sCur: $("#sCur").value },
        {
          mode: "backtest",
          project: $("#sProject").value,
          shares: 1,
          cur: $("#sCur").value,
          entry: en,
          date: $("#sDate").value,
          exits: xs,
        }
      );
      if (sim && !sim.wait)
        $("#sExSum").innerHTML +=
          `<div><span>Sim: ${sim.shares} shares</span><b class="num ${sim.pnl > 0 ? "pos" : sim.pnl < 0 ? "neg" : ""}">${xs.length ? fmtMoney(sim.pnl, sim.cur) : "—"}</b></div>` +
          (sim.ac !== sim.cur
            ? `<div><span>In ${sim.ac}</span><b class="num ${sim.pnlAcc > 0 ? "pos" : sim.pnlAcc < 0 ? "neg" : ""}">${xs.length ? fmtMoney(sim.pnlAcc, sim.ac) : "—"}</b></div>`
            : "");
    }
    return { sold, left, pnl, r, ret };
  }
  const ac0 = 0,
    ac = acOf($("#sAccount").value),
    diff = !!(ac && ac.currency && ac.currency !== cur);
  $("#sFxF").hidden = true;
  if (diff) {
    $("#sFxL").textContent = `1 ${cur} in ${ac.currency} (optional)`;
    $("#sFx").placeholder = "auto from history";
  }
  // the P&L in the account's currency, when that differs from the stock's: your own rate, or the day rates of the buy and each sale
  let av = null;
  if (diff && xs.length) {
    if ($("#sFx").value) av = pnl * Number($("#sFx").value);
    else {
      const to = ac.currency,
        old = sEditing ? docs.find(d => d.id === sEditing) : null,
        // a rate saved on the trade, else one already looked up; a missing one is fetched once and the summary redone
        pk = (d, saved) => {
          if (!d) return null;
          const v = saved || fxCache[d + cur + to];
          if (!v && !exFxTried.has(d + cur + to)) {
            exFxTried.add(d + cur + to);
            fxGet(d, cur, to).then(r => r && exCalc());
          }
          return v || null;
        },
        same = old && old.sCur === cur && old.fxTo === to,
        oldFx = d => (same && (old.sExits || []).find(o => o.date === d && o.fx) || {}).fx, // a saved rate only counts for its own date
        tt = {
          account: ac.name,
          sCur: cur,
          sEntry: en,
          fxIn: pk($("#sDate").value, same && old.date === $("#sDate").value ? old.fxIn : null),
          fxTo: to,
          sExits: xs.map(x => ({ ...x, fx: pk(x.date, oldFx(x.date)) })),
        };
      av = tt.fxIn && tt.sExits.every(x => x.fx) ? capAcct(tt) : null;
    }
  }
  $("#sExSum").innerHTML =
    `<div><span>Sold</span><b class="num">${sold} / ${sh}</b></div><div><span>Still open</span><b class="num ${left < 0 ? "neg" : ""}">${left}${left < 0 ? " (oversold)" : ""}</b></div>
    <div><span>P&amp;L</span><b class="num ${pnl > 0 ? "pos" : pnl < 0 ? "neg" : ""}">${xs.length ? money(pnl) : "—"}</b></div><div><span>ROI</span><b class="num ${pnl > 0 ? "pos" : pnl < 0 ? "neg" : ""}">${xs.length && ret != null ? (ret > 0 ? "+" : "") + ret.toFixed(2) + "%" : "—"}</b></div>
    ${diff ? `<div><span>In ${esc(ac.currency)}</span><b class="num ${av > 0 ? "pos" : av < 0 ? "neg" : ""}">${av != null ? fmtMoney(av, ac.currency) : "—"}</b></div>` : ""}`;
  return { sold, left, pnl, r, ret };
}
$("#sAddExit").onclick = () => {
  const sh = Number($("#sShares").value) || 0,
    ph = radio("sphase"),
    plan = EXITS[ph] || [],
    used = sExits.flatMap(exHows),
    nx = plan.find(([n]) => !used.includes(n));
  const soldNow = sExits.reduce((a, x) => a + (Number(x.shares) || 0), 0);
  sExits.push({
    shares: sBt()
      ? (nx ? (sh * nx[1]) / 100 : Math.max(0, sh - soldNow)) || null
      : nx && sh
        ? Math.floor((sh * nx[1]) / 100)
        : null,
    price: null,
    date: new Date().toISOString().slice(0, 10),
    hows: nx ? [nx[0]] : [],
  });
  exRender();
  const last = $("#sExits").lastElementChild;
  if (last) last.querySelector('[data-exk="price"]').focus();
};
$("#sExits").addEventListener("input", e => {
  const r = e.target.closest("[data-exi]"),
    k = e.target.dataset.exk;
  if (!r || !k || k === "how") return;
  const x = sExits[+r.dataset.exi];
  if (k === "pct") {
    const sh = Number($("#sShares").value) || 1;
    x.shares = e.target.value === "" ? null : (Number(e.target.value) / 100) * sh;
  } else x[k] = e.target.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value;
  if (k === "date") delete x.fx;
  exCalc();
  clearTimeout(exFx.h);
  exFx.h = setTimeout(exFx, 300);
});

$("#sExits").addEventListener("click", e => {
  const d = e.target.closest("[data-exdel]");
  if (d) {
    sExits.splice(+d.dataset.exdel, 1);
    exRender();
    return;
  }
  const f = e.target.closest("[data-exfield]");
  const xx = e.target.closest("[data-exx]");
  if (f && !xx) {
    e.preventDefault();
    exOpen = exOpen === +f.dataset.exfield ? -1 : +f.dataset.exfield;
    exRender();
    return;
  }
  const c = xx || e.target.closest("[data-exhow]");
  if (!c) return;
  e.preventDefault();
  const x = sExits[+c.dataset.exi2],
    ph = radio("sphase"),
    sh = Number($("#sShares").value) || 0,
    prev = exHows(x),
    h = c.dataset.exhow || c.dataset.exx;
  const next = prev.includes(h) ? prev.filter(v => v !== h) : [...prev, h];
  x.hows = next;
  delete x.how;
  const pp = exPct(ph, prev),
    np = exPct(ph, next);
  if (sh && np && (x.shares == null || (pp && x.shares === Math.floor((sh * pp) / 100))))
    x.shares = Math.floor((sh * np) / 100);
  exRender();
});
["#sShares", "#sEntry", "#sStop", "#sCur"].forEach(id =>
  $(id).addEventListener("input", () => {
    exRender();
  })
);
$("#sAccount").addEventListener("change", exCalc);
$("#sFx").addEventListener("input", exCalc);
$("#sCur").addEventListener("change", exCalc);
document.addEventListener("click", e => {
  if (exOpen >= 0 && !e.target.closest(".exms")) {
    exOpen = -1;
    exRender();
  }
});
document.addEventListener(
  "keydown",
  e => {
    if (e.key === "Escape" && exOpen >= 0) {
      e.stopImmediatePropagation();
      exOpen = -1;
      exRender();
    }
  },
  true
);
function sLinkShow(k) {
  const v = $("#sl-" + k).value.trim(),
    o = $("#slo-" + k),
    pv = $("#slp-" + k),
    tv = tvImg(v);
  o.hidden = !v;
  if (v) o.href = v;
  pv.hidden = !tv;
  if (tv) {
    pv.href = v;
    const im = pv.querySelector("img");
    if (im.getAttribute("src") !== tv) im.src = tv;
  }
}
SLINKS.forEach(k => {
  const i = $("#sl-" + k);
  i.addEventListener("change", () => {
    sLinkShow(k);
    sSum();
  });
  i.addEventListener("paste", () =>
    setTimeout(() => {
      sLinkShow(k);
      sSum();
    }, 0)
  );
});
seg("seg-sphase", "sphase", [
  ["A", "Phase A"],
  ["B", "Phase B"],
]);
seg("seg-s6bm", "s6bm", [
  ["FS", "FS"],
  ["100", "100"],
  ["PinP", "PinP"],
]);
seg("seg-s6ret", "s6ret", [
  ["FS", "FS"],
  ["100", "100"],
]);
seg("seg-swpat", "swpat", [
  ["BM", "BM"],
  ["IHS", "IHS"],
  ["PinP", "PinP"],
]);
seg("seg-s1pat", "s1pat", [
  ["BM", "BM"],
  ["IHS", "IHS"],
  ["PinP", "PinP"],
]);
// Invest pros: stored as booleans "s" + timeframe + key (s1cc, s3bm, s1ihs, ...)
// (FC, SD zone and IC were dropped: old trades keep their s..fc / s..sd / s..ic fields, nothing shows or writes them)
const SPROS = [
  ["cc", "Bullish CC"],
  ["bm", "BM"],
];
// which timeframes each pro is on. The 6M has its BM type (s6bm: FS / 100 / PinP) and no pros; on 12M the BM pro is
// s12bmp, as s12bm holds the old 12M pattern. The Monthly and Weekly have a pattern (s1Pat, swPat) instead of a BM pro.
const SPRO_TF = { cc: ["1"], bm: ["12", "3"] };
const sProsOf = tf => SPROS.filter(([k]) => SPRO_TF[k].includes(tf));
// the Monthly pattern; a trade from before it had the Monthly BM pro (s1bm), which counts as pattern BM
const s1PatOf = t => t.s1Pat || (t.s1bm ? "BM" : "");
const sKey = (tf, k) => "s" + tf + k + (tf === "12" && k === "bm" ? "p" : "");
// a pro is on when its field is set; an old 12M pattern (s12bm: FS / 100 / PinP) counts as the 12M BM
const sHas = (t, tf, k) => !!(t[sKey(tf, k)] || (tf === "12" && k === "bm" && t.s12bm));
// in the form, Phase B takes the Monthly Bullish CC out of the pros: it is a required yes / no there (s1ccM)
const sProsForm = tf => sProsOf(tf).filter(([k]) => !(tf === "1" && k === "cc" && radio("sphase") === "B"));
const STF = [
  ["12", "m12"],
  ["6", "m6"],
  ["3", "m3"],
  ["1", "mo"],
  ["w", "wk"],
];
const sSel = { 12: {}, 6: {}, 3: {}, 1: {}, w: {} };
function sPhase() {
  const ph = radio("sphase");
  document.querySelectorAll("#stockForm .sA").forEach(e => (e.hidden = ph !== "A"));
  document.querySelectorAll("#stockForm .sB").forEach(e => (e.hidden = ph !== "B"));
  document.querySelectorAll("#stockForm .sAB").forEach(e => (e.hidden = !ph));
  const p = radio("swpat");
  $("#sEntryL").textContent = p === "IHS" ? "Entry (S1)" : p === "BM" ? "Entry (FS)" : "Entry";
  $("#sStopL").textContent = p === "IHS" ? "Initial stop (head)" : p === "BM" ? "Initial stop (BOC)" : "Initial stop";
  $("#sWHint").textContent = "";
  $("#sWHint").hidden = true;
  msRender();
  sSum();
}
function sSum() {
  const ph = radio("sphase"),
    L = k => ($("#sl-" + k).value.trim() ? " · chart ✓" : ""),
    j = a => a.filter(Boolean).join(" · ");
  const M = n => (radio(n) ? (radio(n) === "for" ? "MS ✓" : "MS ✗") : "");
  const pl = tf => sProsForm(tf).filter(([k]) => sSel[tf][k]).map(([, l]) => l);
  const lead = {
    6: ph === "B" ? (radio("s6ret") ? "Returned to " + radio("s6ret") : "") : ph === "A" && radio("s6bm") ? "BM " + radio("s6bm") : "",
    1: j([radio("s1pat"), ph === "B" && radio("s1ccm") ? "Bullish CC " + (radio("s1ccm") === "for" ? "✓" : "✗") : ""]),
    w: radio("swpat"),
  };
  const ids = { 12: "#sSum12", 6: "#sSum6", 3: "#sSum3", 1: "#sSumM", w: "#sSumW" };
  const ms = { 12: "s12mss", 6: "s6mss", 3: "s3mss", 1: "s1mss", w: "swmss" };
  STF.forEach(([tf, k]) => {
    const t = j([M(ms[tf]), lead[tf], ...pl(tf)]);
    $(ids[tf]).textContent = (t + L(k)).replace(/^ · /, "");
  });
}
$("#stockForm").addEventListener("change", e => {
  if (["sphase", "swpat"].includes(e.target.name)) {
    sPhase();
    exRender();
  } else {
    if (["sCur", "sDate", "sEntry", "sAccount"].includes(e.target.id)) exFx();
    sSum();
  }
});
$("#stockForm").addEventListener("input", e => {
  if (e.target.matches("#sEntry,#sStop")) sSum();
});
function openStock(t, dup) {
  const f = $("#stockForm");
  f.reset();
  sEditing = t && !dup ? t.id : null;
  sMode = t ? t.mode : tab === "backtest" ? "backtest" : "live";
  const live = sMode === "live";
  $("#sChip").textContent = live ? "Live" : "Backtest";
  $("#sChip").classList.toggle("bt", !live);
  $("#sChip").classList.toggle("live", live);
  f.classList.toggle("mode-live", live);
  $("#sTitle").textContent =
    (t && !dup ? "Edit " : "New ") + (live ? "invest trade" : "backtest invest trade") + (dup ? " (copy)" : "");
  $("#sSave").textContent = t && !dup ? "Save changes" : "Save trade";
  $("#sSave").className = "btn " + (live ? "liveb" : "btb");
  $("#sProjField").hidden = live;
  $("#sBtField").hidden = true;
  $("#sBtDate").value = btDefault(t, dup);
  if (!live) {
    $("#sProject").innerHTML =
      projects()
        .map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
        .join("") + '<option value="none">No project</option>';
    $("#sProject").value = t ? (projName(t.project) ? t.project : "none") : activeProject || "none";
  }
  const st = docs.filter(d => !d.kind && mktOf(d) === "stocks");
  $("#sTickers").innerHTML = [...new Set(st.map(d => d.ticker).filter(Boolean))]
    .sort()
    .map(x => `<option>${esc(x)}</option>`)
    .join("");
  $("#sTicker").value = t ? t.ticker || "" : "";
  $("#sDate").value = t ? t.date || "" : new Date().toISOString().slice(0, 10);
  $("#sClose").value = t ? t.closeDate || "" : "";
  $("#sStatus").value = t && ["missed", "pending", "expired"].includes(t.status) ? t.status : "taken";
  acFill("#sAccount", "stocks", t ? t.account || "" : null);
  const A = t || {};
  setRadio("sphase", A.sPhase || "");
  setRadio("s6bm", A.s6bm || "");
  setRadio("s6ret", A.s6ret || "");
  setRadio("swpat", A.swPat || "");
  setRadio("s1pat", s1PatOf(A));
  STF.forEach(([tf]) => {
    sSel[tf] = Object.fromEntries(sProsOf(tf).filter(([k]) => sHas(A, tf, k)).map(([k]) => [k, "for"]));
  });
  document.querySelectorAll("#stockForm .ms.open").forEach(b => b.classList.remove("open"));
  msRender();
  setRadio("s1ccm", A.s1ccM || (A.sPhase === "B" && A.s1cc ? "for" : ""));
  setRadio("s12mss", A.s12Ms || "");
  setRadio("s6mss", A.s6Ms || (A.s6ms ? "for" : ""));
  setRadio("s3mss", A.s3Ms || (A.s3ms ? "for" : ""));
  setRadio("s1mss", A.s1Ms || "");
  setRadio("swmss", A.swMs || "");
  $("#sEntry").value = A.sEntry ?? "";
  $("#sStop").value = A.sStop ?? "";
  $("#sShares").value = A.sShares ?? (live ? "" : 1);
  $("#sFx").value = A.sFx ?? "";
  $("#sNotes").value = (t && t.notes) || "";
  $("#sCur").value =
    A.sCur ||
    (t && !dup
      ? stCur(t)
      : (
          docs
            .filter(d => !d.kind && mktOf(d) === "stocks" && d.sCur)
            .sort((a, b) => (b.created || 0) - (a.created || 0))[0] || {}
        ).sCur || "USD");
  sExits = (A.sExits || []).map(x => ({ ...x }));
  SLINKS.forEach(k => {
    $("#sl-" + k).value = (A.shotLinks || {})[k] || "";
    sLinkShow(k);
  });
  document.querySelectorAll("#stockForm details.subsec").forEach(d => (d.open = false));
  sPhase();
  sSimOn();
  exRender();
  $("#sDup").hidden = $("#sDel").hidden = !t || !!dup;
  $("#sShare").hidden = $("#sCopyAn").hidden = !t || !!dup || !feat("share");
  f2ShareShow(t && !dup && feat("share") ? t.id : null, undefined, "s");
  {
    const b = $("#sDel");
    delete b.dataset.armed;
    b.textContent = "Delete";
  }
  $("#sheetS").hidden = false;
  document.body.style.overflow = "hidden";
  $("#sheetS .sheet-inner").scrollTop = 0;
  if (!t && matchMedia("(hover:hover) and (pointer:fine)").matches) setTimeout(() => $("#sTicker").focus(), 30);
}
function sSimOn() {
  const p = sMode === "backtest" && docs.find(d => d.id === $("#sProject").value && d.kind === "project");
  $("#stockForm").classList.toggle("sim-on", !!(p && p.simAccount && p.simMax > 0));
}
$("#sProject").addEventListener("change", () => {
  sSimOn();
  exCalc();
});
$("#sCur").addEventListener("change", () => exCalc());
function closeStock() {
  $("#sheetS").hidden = true;
  document.body.style.overflow = "";
  sEditing = null;
}
document.querySelectorAll("[data-closesheets]").forEach(b => (b.onclick = closeStock));
$("#sTicker").addEventListener("input", e => {
  const i = e.target,
    p = i.selectionStart;
  i.value = i.value.toUpperCase().replace(/\s+/g, "");
  i.setSelectionRange(p, p);
});
$("#stockForm").onsubmit = e => {
  e.preventDefault();
  const old = sEditing ? docs.find(d => d.id === sEditing) : null;
  const t = {
    ...(old || {}),
    id: old ? old.id : uid(),
    market: "stocks",
    mode: old ? old.mode : sMode,
    dir: "long",
    project: (old ? old.mode : sMode) === "backtest" && $("#sProject").value !== "none" ? $("#sProject").value : null,
    ticker: $("#sTicker").value.trim().toUpperCase(),
    pair: $("#sTicker").value.trim().toUpperCase(),
    date: $("#sDate").value,
    closeDate: $("#sClose").value,
    status: (old ? old.mode : sMode) === "live" ? $("#sStatus").value : "taken", // only live trades can be missed, pending or expired
    account: $("#sAccount").value,
    btDate: (old ? old.mode : sMode) === "backtest" ? $("#sBtDate").value || todayISO() : null,
    sPhase: radio("sphase"),
    s6bm: radio("s6bm"),
    s6ret: radio("s6ret"),
    swPat: radio("swpat"),
    s1Pat: radio("s1pat"),
    s1bm: radio("s1pat") === "BM", // the old Monthly BM pro, kept in step with the pattern
    ...Object.fromEntries(STF.flatMap(([tf]) => sProsOf(tf).map(([k]) => [sKey(tf, k), !!sSel[tf][k]]))),
    s1cc: radio("sphase") === "B" ? radio("s1ccm") === "for" : !!sSel["1"].cc,
    s1ccM: radio("sphase") === "B" ? radio("s1ccm") : "",
    s12Ms: radio("s12mss"),
    s6Ms: radio("s6mss"),
    s3Ms: radio("s3mss"),
    s1Ms: radio("s1mss"),
    swMs: radio("swmss"),
    sEntry: $("#sEntry").value === "" ? null : Number($("#sEntry").value),
    sStop: $("#sStop").value === "" ? null : Number($("#sStop").value),
    notes: $("#sNotes").value.trim(),
    sCur: $("#sCur").value,
    sFx: $("#sFx").value === "" ? null : Number($("#sFx").value),
    sShares: $("#sShares").value === "" ? null : Number($("#sShares").value),
    sExits: sExits
      .filter(x => x.shares || x.price || exHows(x).length)
      .map(x => ({
        shares: x.shares ?? null,
        price: x.price ?? null,
        date: x.date || "",
        hows: exHows(x),
        how: exHows(x).join(" + "),
      })),
    shotLinks: httpsLinks(Object.fromEntries(SLINKS.map(k => [k, $("#sl-" + k).value.trim()]))),
    created: old ? old.created || Date.now() : Date.now(),
  };
  {
    const c = exCalc(),
      xs = t.sExits.filter(x => Number(x.shares) > 0 && Number(x.price) > 0);
    if (c && xs.length && c.left <= (t.mode === "backtest" ? 0.0005 : 0)) {
      t.r = c.r != null ? +c.r.toFixed(2) : null;
      t.pnl = +c.pnl.toFixed(2);
      t.retPct = c.ret != null ? +c.ret.toFixed(2) : null;
      t.outcome = c.pnl > 0 ? "win" : c.pnl < 0 ? "loss" : "be";
      if (!t.closeDate)
        t.closeDate =
          xs
            .map(x => x.date)
            .filter(Boolean)
            .sort()
            .pop() || "";
    } else {
      t.r = null;
      t.pnl = c && xs.length ? +c.pnl.toFixed(2) : null;
      t.retPct = null;
      t.outcome = "";
    }
    if (t.mode === "backtest") t.pnl = null;
  }
  saveDoc(t);
  fxFill(t).then(nt => {
    if (nt) saveDoc(nt);
  });
  acRemember("stocks", t.account);
  if (t.date && !old) {
    calMonth = t.date.slice(0, 7);
    calTouched = true;
  }
  toast(old ? "Changes saved" : "Trade saved");
  closeStock();
};
$("#sDup").onclick = () => {
  const id = sEditing;
  if (!id) return;
  closeStock();
  dupTrade(id);
};
$("#sDel").onclick = e => {
  const b = e.currentTarget,
    id = sEditing;
  if (!id) return;
  if (!b.dataset.armed) {
    b.dataset.armed = "1";
    b.textContent = "Click again to delete";
    setTimeout(() => {
      if (b.dataset.armed) {
        delete b.dataset.armed;
        b.textContent = "Delete";
      }
    }, 3000);
    return;
  }
  closeStock();
  binTrades([id]);
  toast("Trade moved to the bin");
};
document.querySelectorAll('input[name="mkt"]').forEach(i => {
  i.checked = i.value === market;
  i.addEventListener("change", () => {
    market = i.value;
    try {
      localStorage.setItem("tj-market", market);
    } catch {}
    {
      const st = getSet();
      jPeriod = (market === "stocks" ? st.periodSt : st.period) || "month";
      jFrom = "";
      jTo = "";
    }
    activeProject = null;
    btOpen = false;
    selDay = null;
    calTouched = false;
    calMonth = new Date().toISOString().slice(0, 7);
    document.documentElement.dataset.market = market;
    useMarketDefs();
    sets = [newSet({ mode: "all" })];
    render();
    window.scrollTo(0, 0);
  });
});
document.documentElement.dataset.market = market;
useMarketDefs();
/* ---------- new trade form (rebuild) ---------- */
seg("seg-f2dir", "f2dir", [
  ["long", "Long"],
  ["short", "Short"],
]);
function wpFill(keep) {
  const v = $("#f2WPat").value,
    opts = v === "Reversal" ? [] : (PLAN.concepts[v] || []).filter(x => x !== "—"),
    sel = $("#f2WPatSub"),
    cur = keep ?? sel.value;
  $("#f2WPatSubF").hidden = !opts.length;
  sel.innerHTML =
    `<option value="">Not set</option>` +
    opts.map(o => `<option ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("");
}
function f2FillVariant() {
  const c = $("#f2Concept").value,
    v = PLAN.concepts[c],
    sel = $("#f2Variant");
  const none = !c || c === "Weekly - 4H" || !v || (v.length === 1 && v[0] === "—");
  $("#f2VarField").hidden = none;
  if (none) {
    sel.innerHTML = '<option value=""></option>';
    return;
  }
  sel.innerHTML = '<option value="">None</option>' + v.map(x => `<option>${esc(x)}</option>`).join("");
}
$("#f2Concept").addEventListener("change", f2FillVariant);
/* Setup: Weekly - Daily - 4H (with a daily pattern), Weekly - 4H, or Weekly - Daily (the entry is on the daily).
   The first two write the stored concept field (#f2Concept): the daily pattern's name, or "Weekly - 4H".
   Weekly - Daily keeps the daily pattern in concept too and is saved as entryTf "d". */
seg("seg-f2setup", "f2setup", [
  ["wd4", "Weekly - Daily - 4H"],
  ["w4", "Weekly - 4H"],
  ["wd", "Weekly - Daily"],
]);
const f2DailyEntry = () => radio("f2setup") === "wd";
function f2SetupLabels() {
  const s = radio("f2setup");
  $("#f2DPatField").hidden = s !== "wd4" && s !== "wd";
  // a daily entry has no 4H entry type: the 4H section keeps its market structure, pros and chart
  $("#f2EntryF").hidden = s === "wd";
  if (s === "wd" && $("#f2Entry").value) {
    f2EntrySet("");
    $("#f2Entry").dispatchEvent(new Event("change", { bubbles: true }));
  }
}
function f2SetupShow(tf) {
  const c = $("#f2Concept").value;
  setRadio("f2setup", tf === "d" ? "wd" : !c ? "" : c === "Weekly - 4H" ? "w4" : "wd4");
  $("#f2DPat").value = c && c !== "Weekly - 4H" ? c : "";
  f2SetupLabels();
}
function f2SetConcept(v) {
  const c = $("#f2Concept");
  c.value = v;
  c.dispatchEvent(new Event("change", { bubbles: true }));
}
$("#seg-f2setup").addEventListener("change", () => {
  const s = radio("f2setup");
  f2SetupLabels();
  if (s === "w4") f2SetConcept("Weekly - 4H");
  else {
    // wd4 ↔ wd keeps the same daily pattern: no change event, so the picked variant stays
    if ($("#f2Concept").value !== $("#f2DPat").value) f2SetConcept($("#f2DPat").value);
    const d = $("#f2DPat").closest("details");
    if (d && !d.open) d.open = true;
  }
});
$("#f2DPat").addEventListener("change", () => f2SetConcept($("#f2DPat").value));
$("#f2WPat").addEventListener("change", () => {
  const v = $("#f2WPat").value;
  if (v && v !== "?") wcSel.pattern = "for";
  else if (!v) delete wcSel.pattern;
  wpFill();
  msRender();
  f2Summaries();
});
$("#f2WPatSub").addEventListener("change", () => f2Summaries());
seg("seg-f2eval", "f2eval", [
  ["plan", "Yes"],
  ["off", "No"],
]);
seg("seg-f2out", "f2out", [
  ["win", "Win"],
  ["be", "BE"],
  ["loss", "Loss"],
  ["open", "Open"],
]);
$("#f2Exit").innerHTML += PLAN.exits
  .filter(x => x !== "Invalid, cancelled")
  .map(x => `<option value="${x}">${x === "Break-even" ? "Out on BE" : x}</option>`)
  .join("");
// Risk (user, 2026-12-13: 1.5× trades closed in full at the BE level): the result stays in % of the account (1R = 1%).
// Ran on to: only for a trade closed early (before its target), how far price went after the close
const EARLY_EXITS = ["Closed at BE level", "Closed manually", "Closed for news", "Break-even", "Trailing stop"], // out before the target
  f2RanOnSync = () => ($("#f2RanOnF").hidden = !EARLY_EXITS.includes($("#f2Exit").value));
// Result fills itself where the outcome says what it is: loss = −1, BE = 0, closed at BE level = +1.
// A value typed by hand stays (only its sign follows the outcome).
const f2Risk = () => (num("f2Risk") > 0 ? num("f2Risk") : 1),
  f2RFill = () => {
  const o = radio("f2out"),
    r = $("#f2R");
  if (o === "open") return (r.value = "");
  if (r.value === "" || r.dataset.auto) {
    const v = o === "loss" ? -1 : o === "be" ? 0 : o === "win" && $("#f2Exit").value === "Closed at BE level" ? 1 : "";
    r.value = v;
    r.dataset.auto = v === "" ? "" : "1";
  } else if ((o === "loss" && +r.value > 0) || (o === "win" && +r.value < 0)) r.value = -r.value;
};
$("#f2R").addEventListener("input", () => ($("#f2R").dataset.auto = ""));
$("#seg-f2out").addEventListener("change", f2RFill);
$("#f2Exit").addEventListener("change", () => {
  if ($("#f2Exit").value === "Closed at BE level" && radio("f2out") !== "win") setRadio("f2out", "win");
  f2RanOnSync();
  f2RFill();
});
const WCRIT = [
  ["trend", "Market trend"],
  ["fibc", "FC"],
  ["fiba", "Fib active"],
  ["ic", "IC"],
  ["pattern", "Pattern"],
  ["whl", "High / Low"],
  ["sd", "S&D zone"],
  ["pz", "Proven zone"],
  ["lcc", "Last CC"],
  ["ec", "Engulfing candle"],
];
let wcSel = {}; /* key -> "for"|"against" */
// the forex trade form's accounts: a trade can sit on several, picked in the same kind of list as the pros
const acSel = {}; // name -> "for"
const acList = () => {
  const have = accounts("fx")
    .filter(a => acStat(a) === "active" || acSel[a.name])
    .map(a => [a.name, esc(a.name)]);
  Object.keys(acSel)
    .filter(n => !have.some(h => h[0] === n))
    .forEach(n => have.push([n, esc(n)])); // a removed account the trade still names
  return have;
};
function acFillMulti(cur) {
  // cur: the trade's account text; null for a new trade (the account used last)
  let v = cur;
  if (v === null) {
    try {
      v = localStorage.getItem("tj-lastacct-fx") || "";
    } catch {
      v = "";
    }
  }
  const offered = new Set(accounts("fx").filter(a => acStat(a) === "active").map(a => a.name));
  Object.keys(acSel).forEach(k => delete acSel[k]);
  acNames(v).forEach(n => {
    if (cur !== null || offered.has(n)) acSel[n] = "for";
  });
  msRender();
}
function msRender() {
  setRadio("f2wms", wcSel.ms || "");
  [
    ["#f2Pros", WCRIT.filter(([k]) => k !== "pattern" && k !== "trend"), wcSel],
    // cons: only criteria that can be against, plus any an older trade already has, so it can still be removed
    ["#f2Cons", WCRIT.filter(([k]) => k !== "trend" && (GR_CAN_AGAINST.has(k) || wcSel[k] === "against")), wcSel],
    ["#f2DPros", DCRIT, dSel],
    ["#f2HPros", HPROS, hSel, k => engImplied(k, f2En())],
    ["#f2Acc", acList(), acSel],
  ].forEach(([id, CR, SEL, IMP]) => {
    const box = $(id);
    if (!box) return;
    const kind = box.dataset.kind,
      open = box.classList.contains("open");
    const mine = CR.filter(([k]) => SEL[k] === kind || (IMP && IMP(k)));
    box.innerHTML = `<button type="button" class="ms-field" aria-haspopup="listbox" aria-expanded="${open}" aria-labelledby="${id.slice(1)}Lbl">${mine.length ? mine.map(([k, l]) => `<span class="chip-sel ${kind}">${l}${IMP && IMP(k) ? "" : `<span class="x" data-msx="${esc(k)}" aria-label="Remove ${l}">×</span>`}</span>`).join("") : `<span class="ph">${esc(box.dataset.ph || "Choose criteria…")}</span>`}<span class="caret">▾</span></button>
  <ul class="ms-list" role="listbox" aria-multiselectable="true" ${open ? "" : "hidden"}>${CR.map(([k, l]) => {
    const imp = IMP && IMP(k),
      other = imp || (SEL[k] && SEL[k] !== kind),
      on = imp || SEL[k] === kind;
    return `<li role="option" aria-selected="${on}" aria-disabled="${!!other}" data-msk="${esc(k)}" class="${other ? "dis" : ""}"><span class="box ${kind}">${on ? "✓" : ""}</span>${l}${imp ? "<em>from the entry</em>" : other ? `<em>in ${kind === "for" ? "cons" : "pros"}</em>` : ""}</li>`;
  }).join("")}</ul>`;
  });
  // the Invest pros are a toggle button each (only one or two per timeframe)
  STF.forEach(([tf]) => {
    const box = $("#sPros" + tf),
      list = sProsForm(tf);
    if (!box) return;
    box.parentElement.hidden = !list.length; // the Monthly in Phase B has none left
    box.innerHTML = list
      .map(([k, l]) => `<label class="seg"><input type="checkbox" data-spro="${tf}:${k}" ${sSel[tf][k] ? "checked" : ""} /><span>${l}</span></label>`)
      .join("");
  });
}
// capture phase, so sSel is up to date before the form's own change handlers run
document.addEventListener(
  "change",
  e => {
    const i = e.target.closest && e.target.closest("[data-spro]");
    if (!i) return;
    const [tf, k] = i.dataset.spro.split(":");
    if (i.checked) sSel[tf][k] = "for";
    else delete sSel[tf][k];
  },
  true
);
document.addEventListener("click", e => {
  const box = e.target.closest(".ms:not(.exms):not(.rvms):not(.grms)");
  document.querySelectorAll(".ms.open:not(.exms):not(.rvms):not(.grms)").forEach(b => {
    if (b !== box) {
      b.classList.remove("open");
      msRender();
    }
  });
  if (!box) return;
  const kind = box.dataset.kind,
    SEL = { f2DPros: dSel, f2HPros: hSel, f2Acc: acSel }[box.id] || wcSel,
    FORM = $("#tradeForm2");
  const x = e.target.closest("[data-msx]");
  if (x) {
    delete SEL[x.dataset.msx];
    msRender();
    FORM.dispatchEvent(new Event("change"));
    return;
  }
  const li = e.target.closest("[data-msk]");
  if (li) {
    if (li.classList.contains("dis")) return;
    const k = li.dataset.msk;
    if (SEL[k] === kind) delete SEL[k];
    else SEL[k] = kind;
    msRender();
    FORM.dispatchEvent(new Event("change"));
    return;
  }
  if (e.target.closest(".ms-field")) {
    box.classList.toggle("open");
    msRender();
  }
});
document.addEventListener(
  "keydown",
  e => {
    if (e.key === "Escape" && document.querySelector(".ms.open:not(.grms)")) {
      e.stopImmediatePropagation();
      document.querySelectorAll(".ms.open").forEach(b => b.classList.remove("open"));
      msRender();
    }
  },
  true
);
// weekly pros/cons, with the trend as with/against from Bullish/Bearish + direction (no direction yet: keep what was saved)
const wcVals = () => {
  const w = { ...wcSel },
    a = radio("f2trend"),
    d = radio("f2dir");
  if (!a || a === "range") delete w.trend;
  else if (d) w.trend = trendRel(a, d);
  return w;
};
const wcScore = w =>
  w ? Object.values(w).reduce((a, v) => a + (v === "for" ? 1 : v === "against" ? -1 : 0), 0) : null;
/* market structure row: click a checked option again to clear; W is linked to the weekly pros/cons */
document.querySelectorAll(".mstf input").forEach(i => {
  i.closest("label").addEventListener("pointerdown", () => {
    i.dataset.was = i.checked ? "1" : "";
  });
  i.addEventListener("click", () => {
    if (i.dataset.was) {
      i.checked = false;
      i.dataset.was = "";
    }
    if (i.name === "f2wms") {
      const v = radio("f2wms");
      if (v) wcSel.ms = v;
      else delete wcSel.ms;
      msRender();
    }
    (i.form || $("#tradeForm2")).dispatchEvent(new Event("change"));
  });
});
// the dropdown value is "Reversal|bos" and the like: f2En is the entry, f2St the structure
const f2En = () => entrySplit($("#f2Entry").value).entry4h,
  f2St = () => entrySplit($("#f2Entry").value).struct;
const f2EntrySet = k => {
  $("#f2Entry").innerHTML = entryOptHtml(k);
};
f2EntrySet("");
seg("seg-f2ectf", "f2ectf", [
  ["1h", "1 hour"],
  ["2h", "2 hour"],
]);
$("#f2Entry").addEventListener("change", () => {
  const ec = f2En() === "Engulfing Candle";
  $("#f2EcBlock").hidden = !ec;
  if (!ec) {
    delete f2Shots.ltf;
    setRadio("f2ectf", "");
    if (f2Active === "ltf") f2Active = null;
  }
  renderF2Shots();
});
$("#seg-f2ectf").addEventListener("change", renderF2Shots);
function f2CheckVals() {
  const en = f2En(),
    rev = en === "Reversal";
  if (!hasStruct(en))
    return { struct: "", bos: "", dfs: "", som: "" };
  const st = f2St(),
    bos = st === "bos",
    som = st === "som";
  return {
    struct: st,
    bos: bos ? "ja" : som ? "nee" : "",
    dfs: "",
    som: som && rev ? "ja" : "",
  };
}
function f2Check() {
  // an Engulfing entry carries the Engulfing candle pro itself: it shows locked, and nothing is stored for it
  const imp = engImplied("engulf", f2En());
  if (imp) delete hSel.engulf;
  if (imp !== f2Check.imp) {
    f2Check.imp = imp;
    msRender();
  }
}
function f2Summaries() {
  f2Check();
  const n = k => ((f2Shots[k] && f2Shots[k] !== "uploading") || f2Links[k] ? " · chart ✓" : "");
  const f = radio("f2fase"),
    w = wcVals();
  delete w.ms;
  delete w.trend;
  delete w.pattern;
  const fo = Object.values(w).filter(v => v === "for").length,
    ag = Object.values(w).filter(v => v === "against").length;
  $("#f2SumW").textContent =
    [
      f ? "Phase " + f : "",
      radio("f2wstruct") ? (radio("f2wstruct") === "inner" ? "Inner" : "Outer") + " structure" : "",
      TREND_LAB[radio("f2trend")] || "",
      radio("f2wms") ? (radio("f2wms") === "for" ? "MS ✓" : "MS ✗") : "",
      $("#f2WPat").value && $("#f2WPat").value !== "?"
        ? $("#f2WPat").value + ($("#f2WPatSub").value ? " · " + $("#f2WPatSub").value : "")
        : "",
      Object.keys(w).length ? `${fo} pro${fo === 1 ? "" : "s"} · ${ag} con${ag === 1 ? "" : "s"}` : "",
    ]
      .filter(Boolean)
      .join(" · ") + n("weekly");
  const msl = n => (radio(n) ? (radio(n) === "for" ? "MS ✓" : "MS ✗") : "");
  $("#f2SumD").textContent =
    [
      radio("f2setup") === "wd4" || f2DailyEntry() ? [$("#f2DPat").value, $("#f2Variant").value].filter(Boolean).join(" · ") : "",
      msl("f2dms"),
      ...DCRIT.filter(([k]) => dSel[k]).map(([, l]) => l),
    ]
      .filter(Boolean)
      .join(" · ") + n("daily");
  const e = f2En(),
    lab = $("#f2Entry").selectedOptions[0]?.text || "",
    tf = radio("f2ectf");
  $("#f2SumH").textContent =
    [
      lab && e ? lab + (e ==="Engulfing Candle" && tf ? " · " + tf.toUpperCase() : "") : "",
      radio("f2hms") ? msl("f2hms") : "",
      ...HPROS.filter(([k]) => hSel[k]).map(([, l]) => l),
      ...[
        ["#f2Scale", "Scale-in"],
      ]
        .filter(([id]) => $(id).checked && !$(id).closest("[hidden]"))
        .map(([, l]) => l),
    ]
      .filter(Boolean)
      .join(" · ") +
    n("h4") +
    (e === "Engulfing Candle" ? n("ltf").replace("chart", "LTF chart") : "");
}
{
  const _f2s = f2Summaries;
  f2Summaries = function () {
    _f2s();
    {
      const tt = {
          weekly: wcVals(),
          wRange: radio("f2trend") === "range",
          dMs: radio("f2dms") || "",
          hMs: radio("f2hms") || "",
          dPros: Object.keys(dSel),
          wStruct: radio("f2wstruct") || "",
          fase: radio("f2fase") || "",
          concept: $("#f2Concept").value,
          entry4h: f2En(),
          channel: !!hSel.channel,
        },
        g = gradeOf(tt);
      $("#f2Score").innerHTML = g
        ? `Setup grade <span class="grade g${g.g}">${g.g}</span> <span class="hint" style="margin:0">${esc(g.why)}</span>`
        : "Setup grade: pick the weekly phase and fill in the analysis";
    }
    ["#f2SumW", "#f2SumD", "#f2SumH"].forEach(id => {
      const e = $(id);
      if (e) e.textContent = e.textContent.replace(/^ · /, "");
    });
  };
}
$("#tradeForm2").addEventListener("change", f2Summaries);
const f2Subs = () => [...document.querySelectorAll("#f2Analysis details.subsec")];
function f2SyncChev() {
  const open = f2Subs().some(d => d.open);
  $("#f2Analysis").classList.toggle("subs-closed", !open);
  $("#f2Analysis .legend-toggle").setAttribute("aria-expanded", String(open));
}
$("#f2Analysis .legend-toggle").addEventListener("click", () => {
  const open = f2Subs().some(d => d.open);
  f2Subs().forEach(d => (d.open = !open));
  f2SyncChev();
});
f2Subs().forEach(d => d.addEventListener("toggle", f2SyncChev));
function f2RR() {
  const sl = num("f2SlPips"),
    tp = num("f2TpPips");
  $("#f2RR").textContent = sl > 0 && tp != null ? "1 : " + (tp / sl).toFixed(2) : "—";
}
["#f2SlPips", "#f2TpPips"].forEach(id => $(id).addEventListener("input", f2RR));
const PAIRS = [...document.querySelectorAll("#pairs option")].map(o => o.value);
const pIn = $("#f2Pair"),
  pList = $("#f2PairList");
let pIdx = -1,
  pItems = [];
function pairRender() {
  const v = pIn.value;
  pItems = v ? PAIRS.filter(x => x.includes(v)).sort((a, b) => b.startsWith(v) - a.startsWith(v)) : PAIRS.slice();
  if (pIdx >= pItems.length) pIdx = pItems.length - 1;
  pList.innerHTML = pItems.length
    ? pItems
        .map(
          (x, i) =>
            `<li role="option" id="pOpt${i}" data-pair="${x}" aria-selected="${i === pIdx}">${x.slice(0, 3)}<span>${x.slice(3)}</span></li>`
        )
        .join("")
    : '<li class="none">No match</li>';
  pIn.setAttribute("aria-activedescendant", pIdx >= 0 ? "pOpt" + pIdx : "");
  if (pIdx >= 0) pList.children[pIdx]?.scrollIntoView({ block: "nearest" });
}
function pairOpen() {
  pList.hidden = false;
  pIn.setAttribute("aria-expanded", "true");
  pIdx = pItems.indexOf ? PAIRS.indexOf(pIn.value) : -1;
  pairRender();
  if (pIdx < 0 && pIn.value) pIdx = -1;
}
function pairClose() {
  pList.hidden = true;
  pIn.setAttribute("aria-expanded", "false");
  pIdx = -1;
}
function pairPick(x) {
  pIn.value = x;
  pIn.setCustomValidity("");
  pairClose();
}
pIn.addEventListener("focus", pairOpen);
pIn.addEventListener("click", () => {
  if (pList.hidden) pairOpen();
});
pIn.addEventListener("blur", () =>
  setTimeout(() => {
    pairClose();
    if (pIn.value && !PAIRS.includes(pIn.value)) {
      const h = PAIRS.filter(x => x.includes(pIn.value));
      if (h.length === 1) pIn.value = h[0];
    }
    pIn.setCustomValidity(pIn.value && !PAIRS.includes(pIn.value) ? "Pick a pair from the list." : "");
  }, 120)
);
pIn.addEventListener("input", e => {
  const v = pIn.value.toUpperCase().replace(/[^A-Z]/g, "");
  if (pIn.value !== v) pIn.value = v;
  const hits = PAIRS.filter(x => x.startsWith(v));
  if (v.length >= 4 && hits.length === 1 && e.inputType && e.inputType.startsWith("insert")) {
    pairPick(hits[0]);
    return;
  }
  pIn.setCustomValidity(v && !PAIRS.includes(v) ? "Pick a pair from the list." : "");
  pList.hidden = false;
  pIn.setAttribute("aria-expanded", "true");
  pIdx = v ? 0 : -1;
  pairRender();
});
pIn.addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (pList.hidden) {
      pairOpen();
      return;
    }
    if (!pItems.length) return;
    pIdx = e.key === "ArrowDown" ? Math.min(pItems.length - 1, pIdx + 1) : Math.max(0, pIdx - 1);
    pairRender();
  } else if (e.key === "Enter" && !pList.hidden) {
    e.preventDefault();
    if (pItems[pIdx] ?? pItems[0]) pairPick(pItems[pIdx] ?? pItems[0]);
  } else if (e.key === "Escape" && !pList.hidden) {
    e.stopPropagation();
    pairClose();
  } else if (e.key === "Tab" && !pList.hidden && pIdx >= 0) pairPick(pItems[pIdx]);
});
pList.addEventListener("mousedown", e => {
  e.preventDefault();
  const li = e.target.closest("[data-pair]");
  if (li) pairPick(li.dataset.pair);
});
$("#f2PairBtn").addEventListener("mousedown", e => {
  e.preventDefault();
  if (pList.hidden) {
    pIn.focus();
    pairOpen();
  } else pairClose();
});

seg("seg-f2fase", "f2fase", [
  ["1", "1"],
  ["2", "2"],
  ["3", "3"],
  ["4", "4"],
]);
seg("seg-f2wstruct", "f2wstruct", [
  ["inner", "Inner"],
  ["outer", "Outer"],
]);

let f2Mode = null,
  f2Market = "fx";
/* date the backtest was done: today for new trades, else saved value, else when it was logged */
const todayISO = () => {
  const d = new Date();
  return isoD(d);
};
const btDefault = (t, dup) => (!t || dup ? todayISO() : t.btDate || todayISO());
function openSheet2(t, dup) {
  const live = (t ? t.mode : formMode()) === "live",
    f = $("#tradeForm2");
  f.reset();
  $("#f2RevNote").hidden = true;
  editingId = t ? t.id : null;
  f2Mode = t ? t.mode : null;
  f2Market = t ? mktOf(t) : market;
  f.classList.toggle("mode-live", live);
  $("#f2ProjField").hidden = live;
  $("#f2BtField").hidden = true;
  $("#f2BtDate").value = btDefault(t, dup);
  $("#f2Chip").className = "chip " + (live ? "live" : "bt");
  $("#f2Chip").textContent = live ? "Live" : "Backtest";
  $("#f2Title").textContent = (t ? "Edit " : "New ") + (live ? "live trade" : "backtest trade");
  $("#f2Save").textContent = t ? "Save changes" : "Save trade";
  $("#f2Save").className = "btn " + (live ? "liveb" : "btb");
  if (!live) {
    $("#f2Project").innerHTML =
      projects()
        .map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
        .join("") + '<option value="none">No project</option>';
    $("#f2Project").value = activeProject || "none";
  }
  $("#f2Date").value = new Date().toISOString().slice(0, 10);
  $("#f2Status").value = "taken";
  acFillMulti(null);
  f2Shots = {};
  f2Active = null;
  f2Links = {};
  wcSel = {};
  dSel = {};
  hSel = {};
  document.querySelectorAll(".ms.open").forEach(b => b.classList.remove("open"));
  msRender();
  $("#f2EcBlock").hidden = true;
  document.querySelectorAll("#tradeForm2 details.subsec").forEach(d => (d.open = false));
  $("#f2Analysis").classList.add("subs-closed");
  $("#f2Analysis .legend-toggle").setAttribute("aria-expanded", "false");
  setTimeout(f2Check);
  setTimeout(f2RR);
  renderF2Shots();
  f2FillVariant();
  f2SetupShow();
  f2EntrySet(""); // the list is rebuilt with the last trade's entry preselected, which a form reset would bring back
  if (t) f2Fill(t);
  f2Dirty = false;
  $("#f2Stale").hidden = true;
  $("#f2Walk").hidden = !(walk && t && !dup);
  if (walk && t && !dup) {
    $("#f2WNum").textContent = `${walk.i + 1} of ${walk.ids.length}`;
    $("#f2WPrev").disabled = walk.i === 0;
    $("#f2Save").textContent = "Save & next";
  }
  $("#f2Dup").hidden = $("#f2Del").hidden = !t || !!dup;
  $("#f2Share").hidden = $("#f2CopyAn").hidden = !t || !!dup || !feat("share");
  const rpUrl = t && !dup ? tvReplayUrl(t) : "";
  $("#f2Replay").hidden = !rpUrl;
  $("#f2Load").hidden = !rpUrl;
  if (rpUrl) {
    $("#f2Replay").href = rpUrl;
    $("#f2Replay").textContent = tvReplayLabel(t);
  }
  f2ShareShow(t && !dup && feat("share") ? t.id : null);
  {
    const b = $("#f2Del");
    delete b.dataset.armed;
    b.textContent = "Delete";
  }
  if (dup) {
    editingId = null;
    $("#f2Title").textContent = (live ? "New live trade" : "New backtest trade") + " (copy)";
    $("#f2Save").textContent = "Save trade";
  }
  $("#sheet2").hidden = false;
  document.body.style.overflow = "hidden";
  $("#sheet2").scrollTop = 0;
  if (!t && matchMedia("(hover:hover) and (pointer:fine)").matches) setTimeout(() => $("#f2Pair").focus(), 30);
}
function f2Fill(t) {
  const ch = el => el.dispatchEvent(new Event("change", { bubbles: true }));
  if (t.mode === "backtest") $("#f2Project").value = projName(t.project) ? t.project : "none";
  $("#f2Pair").value = t.pair || "";
  $("#f2Date").value = t.date || "";
  $("#f2Close").value = t.closeDate || "";
  $("#f2Status").value = ["missed", "pending", "expired"].includes(t.status) ? t.status : "taken";
  acFillMulti(t.account || "");
  setRadio("f2dir", t.dir || "");
  $("#f2Concept").value = t.concept || "";
  f2SetupShow(t.entryTf);
  f2FillVariant();
  $("#f2Variant").value = t.sub && t.sub !== "—" ? t.sub : "";
  setRadio("f2fase", t.fase || "");
  setRadio("f2wstruct", t.wStruct || "");
  {
    $("#f2WPat").value = t.wPat || "";
    wpFill(t.wPatSub || "");
  }
  setRadio("f2dms", t.dMs || "");
  setRadio("f2hms", t.hMs || "");
  wcSel = { ...(t.weekly || {}) };
  msRender();
  dSel = Object.fromEntries(dProsOf(t).map(k => [k, "for"]));
  msRender();
  f2EntrySet(entryKey(t.entry4h, t.struct || (t.bos === "ja" ? "bos" : t.bos === "nee" ? "som" : "")));
  ch($("#f2Entry"));
  setRadio("f2ectf", t.ecTf || "");
  hSel = Object.fromEntries(HPROS.filter(([k]) => t[k]).map(([k]) => [k, "for"]));
  msRender();
  $("#f2Scale").checked = !!t.scaleIn;
  $("#f2PlanEntry").value = t.planEntry ?? "";
  $("#f2SlPips").value = t.slPips ?? "";
  $("#f2TpPips").value = t.tpPips ?? "";
  setRadio("f2out", t.outcome || (t.r > 0 ? "win" : t.r < 0 ? "loss" : t.r === 0 ? "be" : ""));
  // stored r is in % of the account; the field shows the trade's own R
  $("#f2R").value = t.r == null ? "" : +(t.r / (t.risk || 1)).toFixed(4);
  $("#f2R").dataset.auto = "";
  $("#f2MaxR").value = t.maxR ?? "";
  setRadio("f2trend", trendAbs(t));
  $("#f2Notes").value = t.notes || "";
  $("#f2Exit").value = t.exitReason || "";
  $("#f2Risk").value = t.risk || 1;
  $("#f2RanOn").value = t.ranOn ?? "";
  f2RanOnSync();
  acCtTrade(editingId ? t : {});
  setRadio("f2eval", t.evaluation === "plan" ? "plan" : t.evaluation ? "off" : "");
  {
    const rv = editingId ? t.reviews || [] : [],
      n = $("#f2RevNote");
    n.hidden = !rv.length;
    if (rv.length) n.textContent = `Re-evaluated ${rv.length}× · last ${fmtD(rv[rv.length - 1].at.slice(0, 10))}`;
  }
  f2Shots = { ...(t.shots || {}) };
  f2Links = { ...(t.shotLinks || {}) };
  renderF2Shots();
  f2Check();
  f2RR();
  f2Summaries();
}
function dupTrade(id) {
  const t = docs.find(x => x.id === id);
  if (!t) return;
  if (mktOf(t) === "stocks") {
    if (tab !== "analyze") show(t.mode === "live" ? "live" : "backtest");
    openStock(t, true);
    return;
  }
  if (t.mode === "backtest") {
    activeProject = projName(t.project) ? t.project : "none";
    btOpen = true;
  }
  if (tab !== "analyze") show(t.mode === "live" ? "live" : "backtest");
  openSheet2(t, true);
}
/* a link like …#trade=<id> (e.g. from the TradingView extension) opens that trade */
function openFromHash() {
  const m = /^#trade=([\w-]+)/.exec(location.hash || "");
  if (!m) return;
  const id = m[1];
  const go = () => {
    if (!docs.some(d => d.id === id && !d.kind)) return false;
    history.replaceState(null, "", location.pathname + location.search);
    editTrade(id);
    return true;
  };
  if (go()) return;
  let n = 0;
  const iv = setInterval(() => {
    if (go() || ++n > 60) clearInterval(iv);
  }, 500);
}
addEventListener("hashchange", openFromHash);
setTimeout(openFromHash, 0);
function editTrade(id) {
  const t = docs.find(x => x.id === id);
  if (!t) return;
  if (mktOf(t) === "stocks") {
    if (t.mode === "backtest") {
      activeProject = projName(t.project) ? t.project : "none";
      btOpen = true;
    }
    if (tab !== "analyze") show(t.mode === "live" ? "live" : "backtest");
    openStock(t);
    return;
  }
  if (t.mode === "backtest") {
    activeProject = projName(t.project) ? t.project : "none";
    btOpen = true;
  }
  if (tab !== "analyze" && tab !== "grading" && tab !== "review") show(t.mode === "live" ? "live" : "backtest");
  openSheet2(t);
}
$("#f2Dup").onclick = () => {
  const id = editingId;
  if (!id) return;
  closeSheet2();
  dupTrade(id);
};
$("#f2Del").onclick = e => {
  const b = e.currentTarget,
    id = editingId;
  if (!id) return;
  if (!b.dataset.armed) {
    b.dataset.armed = "1";
    b.textContent = "Click again to delete";
    setTimeout(() => {
      if (b.dataset.armed) {
        delete b.dataset.armed;
        b.textContent = "Delete";
      }
    }, 3000);
    return;
  }
  closeSheet2();
  binTrades([id]);
  toast("Trade moved to the bin");
};
// the trade open in the form was saved elsewhere (the extension): an untouched form shows the saved values, an edited one asks first
let f2Dirty = false;
$("#tradeForm2").addEventListener("input", e => e.isTrusted && (f2Dirty = true));
$("#tradeForm2").addEventListener("change", e => e.isTrusted && (f2Dirty = true));
$("#tradeForm2").addEventListener("click", e => e.isTrusted && (f2Dirty = true));
function f2Remote(t) {
  if (t.id !== editingId || $("#sheet2").hidden) return;
  if (f2Dirty) return void ($("#f2Stale").hidden = false);
  const y = $("#sheet2").scrollTop;
  openSheet2(t);
  $("#sheet2").scrollTop = y;
}
$("#f2Reload").onclick = () => {
  const t = docs.find(x => x.id === editingId);
  if (t) openSheet2(t);
};
let walk = null; // going through trades from the Review tab: { ids, i }
function closeSheet2() {
  $("#sheet2").hidden = true;
  document.body.style.overflow = "";
  editingId = null;
  walk = null;
}
// open trade w.ids[w.i] in the form (skipping deleted ones in direction d); the session is saved with where you are,
// and removed when you get past the last trade
function walkAt(w, d) {
  let i = w.i;
  while (i >= 0 && i < w.ids.length && !docs.some(x => x.id === w.ids[i])) i += d;
  closeSheet2();
  if (i >= w.ids.length) {
    if (docs.some(x => x.id === w.sid)) deleteDoc(w.sid);
    return toast("That was the last trade");
  }
  if (i < 0) return;
  walk = { ...w, i };
  const s = docs.find(x => x.id === w.sid);
  if (s) saveDoc({ ...s, i, touched: Date.now() });
  editTrade(w.ids[i]);
}
const walkGo = d => walkAt({ ...walk, i: walk.i + d }, d);
$("#f2WPrev").onclick = () => walkGo(-1);
$("#f2WNext").onclick = () => walkGo(1);
// stay: save without closing the form (Replay saves first); returns the save
function f2Submit(stay) {
  const old = editingId ? docs.find(d => d.id === editingId) : null,
    mode = old ? old.mode : f2Mode || formMode();
  const t = {
    id: old ? old.id : uid(),
    mode,
    market: old ? mktOf(old) : f2Market,
    project: mode === "backtest" && $("#f2Project").value !== "none" ? $("#f2Project").value : null,
    status: mode === "live" ? $("#f2Status").value : "taken", // only live trades can be missed, pending or expired
    account: acList()
      .map(([n]) => n)
      .filter(n => acSel[n])
      .join(", "),
    btDate: mode === "backtest" ? $("#f2BtDate").value || todayISO() : null,
    date: $("#f2Date").value,
    closeDate: $("#f2Close").value,
    concept: $("#f2Concept").value,
    fase: radio("f2fase") ? Number(radio("f2fase")) : null,
    wStruct: radio("f2wstruct") || "",
    wPat: $("#f2WPat").value === "?" ? "" : $("#f2WPat").value,
    wPatSub: $("#f2WPat").value && $("#f2WPat").value !== "?" ? $("#f2WPatSub").value : "",
    scaleIn: $("#f2Scale").checked,
    channel: !!hSel.channel,
    engulf: !!hSel.engulf,
    dMs: radio("f2dms") || "",
    hMs: radio("f2hms") || "",
    weekly: wcVals(),
    sub: $("#f2Variant").value,
    dPros: DCRIT.map(([k]) => k).filter(k => dSel[k]),
    dailyFib: dSel.fc ? "ja" : "nee",
    outcome: radio("f2out"),
    r: radio("f2out") === "open" || num("f2R") === null ? null : f2Risk() === 1 ? num("f2R") : +(num("f2R") * f2Risk()).toFixed(3),
    maxR: num("f2MaxR"),
    wRange: radio("f2trend") === "range",
    notes: $("#f2Notes").value.trim(),
    evaluation: radio("f2eval"),
    onPlan: radio("f2eval") ? radio("f2eval") === "plan" : null,
    exitReason: $("#f2Exit").value,
    risk: f2Risk() === 1 ? null : f2Risk(),
    ranOn: EARLY_EXITS.includes($("#f2Exit").value) ? num("f2RanOn") : null,
    entry4h: f2En(),
    entryTf: f2DailyEntry() ? "d" : "",
    planEntry: num("f2PlanEntry"),
    slPips: num("f2SlPips"),
    tpPips: num("f2TpPips"),
    ...f2CheckVals(),
    ecTf: f2En() === "Engulfing Candle" ? radio("f2ectf") : "",
    shots: Object.fromEntries(Object.entries(f2Shots).filter(([, v]) => v && v !== "uploading")),
    shotLinks: httpsLinks(f2Links),
    pair: $("#f2Pair").value.trim().toUpperCase(),
    dir: radio("f2dir"),
    created: Date.now(),
  };
  if (old) t.created = old.created || t.created;
  const w = walk,
    saved = saveDoc(old ? { ...old, ...t } : t);
  acRemember("fx", t.account);
  if (t.date && !old) {
    calMonth = t.date.slice(0, 7);
    calTouched = true;
  }
  toast(old ? "Changes saved" : "Trade saved");
  if (stay) {
    f2Dirty = false;
    editingId = t.id; // a new trade saved while the form stays open is now this trade: a later save edits it, no copy
    return saved;
  }
  closeSheet2();
  if (w) {
    walk = w;
    walkGo(1);
  }
}
$("#tradeForm2").onsubmit = e => {
  e.preventDefault();
  f2Submit();
};
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (!$("#sheetS").hidden) {
    closeStock();
    return;
  }
  if (!$("#setSheet").hidden) {
    $("#setSheet").hidden = true;
    return;
  }
  if (!$("#admSheet").hidden) {
    $("#admSheet").hidden = true;
    return;
  }
  if (!$("#newProj").hidden) {
    closeNewProj();
    return;
  }
  if (!$("#projSheet").hidden) {
    closeProjSheet();
    return;
  }
  if (!$("#viewer").hidden) {
    $("#viewer").hidden = true;
    if ($("#sheet2").hidden) document.body.style.overflow = "";
    return;
  }
  if (!$("#sheet2").hidden) closeSheet2();
});

/* ---------- share links: a read-only page per trade (share.html) ---------- */
// With a share worker set in config.js (worker/share-worker.js) links get a trade preview in chat apps.
const shareUrl = tok =>
  window.TJ_CONFIG && TJ_CONFIG.shareBase
    ? TJ_CONFIG.shareBase.replace(/\/$/, "") + "/t/" + tok
    : new URL("share.html?t=" + tok, location.href).href;
// p = which form: "f2" (forex) or "s" (invest); each has its own share bar
async function f2ShareShow(id, tok, p = "f2") {
  const bar = $("#" + p + "ShareBar");
  bar.hidden = true;
  bar.dataset.id = id || "";
  if (!id || !ME) return;
  const { data } = await SB.from("shares").select("token,views,last_view").eq("doc_id", id).maybeSingle();
  tok = tok || (data && data.token);
  if (bar.dataset.id !== id || !tok) return;
  $("#" + p + "ShareUrl").value = shareUrl(tok);
  // views: once per browser per link, the owner's own opens don't count
  const v = (data && data.views) || 0;
  $("#" + p + "ShareViews").innerHTML = v
    ? `<b>${v}</b><span class="shrlast"> · last ${esc(fmtD(isoD(new Date(data.last_view))))}</span>`
    : "<b>0</b>";
  bar.hidden = false;
}
// the trade's share token, made on first use
async function shareToken(id, p = "f2") {
  if (!ME) return toast("Sign in to share trades."), null;
  let { data, error } = await SB.from("shares").select("token").eq("doc_id", id).maybeSingle();
  if (!error && !data) ({ data, error } = await SB.from("shares").insert({ doc_id: id }).select("token").single());
  if (error || !data) return toast("Couldn't make a share link. Try again."), null;
  await f2ShareShow(id, data.token, p);
  return data.token;
}
$("#f2Share").onclick = async () => {
  const id = editingId,
    tok = id && (await shareToken(id));
  if (!tok) return;
  try {
    await navigator.clipboard.writeText(shareUrl(tok));
    toast("Share link copied");
  } catch {
    $("#f2ShareUrl").select();
  }
};
/* copy analysis: the trade as text with its TradingView links and the share link, ready to paste in Discord, WhatsApp or anywhere else (plain text, no markdown) */
function analysisText(t, link) {
  const w = t.weekly || {},
    L = t.shotLinks || {},
    ok = (l, v) => (v === "for" ? "✓ " : v === "against" ? "✗ " : "") + l;
  const WK = [
    ["ms", "MS"],
    ["fibc", "FC"],
    ["fiba", "Fib active"],
    ["ic", "IC"],
    ["whl", "High / Low"],
    ["sd", "S&D zone"],
    ["pz", "Proven zone"],
    ["lcc", "Last CC"],
    ["ec", "Engulfing candle"],
  ];
  const DK = { fc: "FC", dcc: "Last CC", sd: "S&D zone" };
  const block = (title, link, items) => {
    items = items.filter(Boolean);
    if (!link && !items.length) return "";
    return [title + ":", link || "", ...items.map(i => "- " + i)].filter(Boolean).join("\n");
  };
  const head = [
    `${t.pair || "Trade"}${t.dir ? " - " + (t.dir === "long" ? "Long" : "Short") : ""}`,
    t.fase ? "Phase " + t.fase : "",
    t.mode === "backtest" ? "Backtest" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const parts = [
    // a concept other than Weekly - 4H is a pattern on the daily: the setup is Weekly - Daily - 4H
    // the share link first (WhatsApp only previews the first link in a message), right under the header
    head +
      (setupLab(t) ? "\nConcept: " + setupLab(t) : "") +
      (link ? "\n" + link : ""),
    block("Weekly", L.weekly, [
      t.wStruct ? (t.wStruct === "inner" ? "Inner" : "Outer") + " structure" : "",
      t.wPat ? t.wPat + " pattern" + (t.wPatSub ? " (" + t.wPatSub + ")" : "") : "",
      trendAbs(t) ? "Trend " + TREND_LAB[trendAbs(t)].slice(2) : "",
      ...WK.filter(([k]) => w[k]).map(([k, l]) => ok(l, w[k])),
    ]),
    block("Daily", L.daily, [
      t.concept && t.concept !== "Weekly - 4H"
        ? t.concept + " pattern" + (t.sub && t.sub !== "—" ? " (" + t.sub + ")" : "")
        : "",
      t.dMs ? ok("MS", t.dMs) : "",
      ...(Array.isArray(t.dPros) ? t.dPros : []).map(k => "✓ " + (DK[k] || k)),
    ]),
    block("4h", L.h4, [
      t.entry4h ? t.entry4h + (t.ecTf ? " " + t.ecTf.toUpperCase() : "") : "",
      { bos: "Break of structure", som: "Switch of momentum" }[t.struct] || "",
      t.engulf ? "Engulfing candle" : "",
      t.channel ? "Channel" : "",
      t.hMs ? ok("MS", t.hMs) : "",
    ]),
    block(t.ecTf ? t.ecTf : "1h/2h", L.ltf, []),
    t.notes || "",
  ];
  return parts.filter(Boolean).join("\n\n");
}
$("#f2CopyAn").onclick = async () => {
  const t = docs.find(d => d.id === editingId),
    tok = t && (await shareToken(t.id));
  if (!tok) return;
  try {
    await navigator.clipboard.writeText(analysisText(t, shareUrl(tok)));
    toast("Analysis copied");
  } catch {
    toast("Couldn't copy to the clipboard.");
  }
};
["f2", "s"].forEach(p => {
  $("#" + p + "ShareCopy").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("#" + p + "ShareUrl").value);
      toast("Share link copied");
    } catch {
      $("#" + p + "ShareUrl").select();
    }
  };
  $("#" + p + "ShareOff").onclick = async () => {
    const id = $("#" + p + "ShareBar").dataset.id;
    const { error } = await SB.from("shares").delete().eq("doc_id", id);
    if (error) return toast("Couldn't turn the link off. Try again.");
    $("#" + p + "ShareBar").hidden = true;
    toast("Link turned off");
  };
});
/* invest: the same Share and Copy analysis buttons */
function investText(t, link) {
  const L = t.shotLinks || {},
    ph = t.sPhase,
    ms = v => (v === "for" ? "✓ MS" : v === "against" ? "✗ MS" : ""),
    pros = tf => sProsOf(tf).filter(([k]) => sHas(t, tf, k)).map(([, l]) => l),
    block = (title, link, items) => {
      items = items.filter(Boolean);
      if (!link && !items.length) return "";
      return [title + ":", link || "", ...items.map(i => "- " + i)].filter(Boolean).join("\n");
    };
  const head = [t.ticker || t.pair || "Trade", ph ? "Phase " + ph : "", t.mode === "backtest" ? "Backtest" : ""]
    .filter(Boolean)
    .join(" · ");
  return [
    // the share link first (WhatsApp only previews the first link in a message), right under the header
    head + (link ? "\n" + link : ""),
    block("12M", L.m12, [ms(t.s12Ms), ...pros("12")]),
    block("6M", L.m6, [
      ms(t.s6Ms),
      ph === "A" && t.s6bm ? "BM " + t.s6bm : "",
      ph === "B" && t.s6ret ? "Returned to " + t.s6ret : "",
      ...pros("6"),
    ]),
    block("3M", L.m3, [ms(t.s3Ms), ...pros("3")]),
    block("Monthly", L.mo, [
      ms(t.s1Ms),
      s1PatOf(t),
      ph === "B" && t.s1ccM === "against" ? "✗ Bullish CC" : "",
      ...pros("1"),
    ]),
    block("Weekly", L.wk, [ms(t.swMs), t.swPat || ""]),
    t.notes || "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
$("#sShare").onclick = async () => {
  const tok = sEditing && (await shareToken(sEditing, "s"));
  if (!tok) return;
  try {
    await navigator.clipboard.writeText(shareUrl(tok));
    toast("Share link copied");
  } catch {
    $("#sShareUrl").select();
  }
};
$("#sCopyAn").onclick = async () => {
  const t = docs.find(d => d.id === sEditing),
    tok = t && (await shareToken(t.id, "s"));
  if (!tok) return;
  try {
    await navigator.clipboard.writeText(investText(t, shareUrl(tok)));
    toast("Analysis copied");
  } catch {
    toast("Couldn't copy to the clipboard.");
  }
};
/* ---------- chart screenshots ---------- */
const SLOTS = [
  ["weekly", "Weekly"],
  ["daily", "Daily"],
  ["h4", "4H"],
  ["ltf", "1H/2H"],
];
const PKEY = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘V" : "Ctrl+V";
let viewTrade = null;
const shotUrl = {},
  BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const shotKey = id => ME + "/" + id;
const shotSrc = id => shotUrl[id] || BLANK;
const shotIds = list => [
  ...new Set(list.flatMap(d => Object.values(d.shots || {})).filter(v => v && v !== "uploading")),
];
async function ensureShotUrls(list) {
  if (!ME) return;
  const ids = shotIds(list).filter(id => !shotUrl[id]);
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    const { data, error } = await SB.storage.from("shots").createSignedUrls(part.map(shotKey), 7 * 864e2);
    if (error) {
      console.warn(error);
      continue;
    }
    (data || []).forEach((r, j) => {
      if (r && r.signedUrl) shotUrl[part[j]] = r.signedUrl;
    });
  }
}
async function refreshShotUrls() {
  Object.keys(shotUrl).forEach(k => delete shotUrl[k]);
  await ensureShotUrls(docs);
}
setInterval(() => {
  if (ME) refreshShotUrls().then(render);
}, 864e5);
const LSLOTS = [
  ["m12", "12M"],
  ["m6", "6M"],
  ["m3", "3M"],
  ["mo", "Monthly"],
  ["wk", "Weekly"],
  ["monthly", "Monthly"],
  ["weekly", "Weekly"],
  ["daily", "Daily"],
  ["h4", "4H"],
  ["ltf", "1H/2H"],
];
// the lower-timeframe chart is named after its timeframe (1H or 2H) when the trade says which
const slotLab = (t, k, l) => (k === "ltf" && t && t.ecTf ? t.ecTf.toUpperCase() : l);
const hasShot = (t, k) => !!((t.shots && t.shots[k]) || (t.shotLinks && t.shotLinks[k]));
const shotCount = t => LSLOTS.filter(([k]) => hasShot(t, k)).length;
async function uploadShot(k, file, store, rerender) {
  if (!file || !file.type.startsWith("image/")) {
    toast("That is not an image.");
    return;
  }
  if (!ME) {
    toast("Sign in to save screenshots.");
    return;
  }
  const prev = store[k];
  store[k] = "uploading";
  rerender();
  const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "");
  const id = uid() + "." + ext;
  try {
    const { error } = await SB.storage
      .from("shots")
      .upload(shotKey(id), file, { contentType: file.type, upsert: false });
    if (error) throw error;
    const { data } = await SB.storage.from("shots").createSignedUrl(shotKey(id), 7 * 864e2);
    if (data && data.signedUrl) shotUrl[id] = data.signedUrl;
    store[k] = id;
  } catch (e) {
    console.warn(e);
    if (prev) store[k] = prev;
    else delete store[k];
    toast("Upload failed. Try again.");
  }
  rerender();
}
/* new form: chart screenshots */
let f2Shots = {},
  f2Active = null,
  f2Links = {};
const F2SLOTS = [
  ["weekly", "#f2ShotW", "Weekly chart"],
  ["daily", "#f2ShotD", "Daily chart"],
  ["h4", "#f2ShotH", "4H chart"],
  ["ltf", "#f2ShotL", "1H / 2H chart"],
];
function renderF2Shots() {
  if (typeof f2Summaries === "function") setTimeout(f2Summaries);
  {
    // all of this trade's charts in the zoom, ‹ › to click through them
    const n = vGallery({ shots: f2Shots, shotLinks: f2Links, ecTf: radio("f2ectf") }).length,
      b = $("#f2ViewCharts");
    b.hidden = !n;
    b.textContent = `View charts (${n}) ›`;
  }
  F2SLOTS.forEach(([k, sel, l]) => {
    if (k === "ltf" && radio("f2ectf")) l = radio("f2ectf").toUpperCase() + " chart";
    const id = f2Shots[k],
      ln = f2Links[k],
      tv = tvImg(ln);
    $(sel).innerHTML = `<div class="shot" data-f2slot="${k}"><span class="eyebrow">${l}</span>
  <div class="linkrow"><input type="url" class="shotlink" data-f2link="${k}" value="${esc(ln || "")}" placeholder="Paste a TradingView link" aria-label="${l} link" autocomplete="off" spellcheck="false">${ln ? `<a class="btn small" href="${esc(ln)}" target="_blank" rel="noopener">Open ↗</a>` : ""}</div>
  ${tv ? `<a class="shotprev" href="${esc(ln)}" target="_blank" rel="noopener" title="Click to zoom"><img src="${tv}" alt="${l} (TradingView)" loading="lazy" onerror="this.closest('.shotprev').hidden=true"></a>` : ""}
  ${id && id !== "uploading" ? `<div class="shotprev old"><img src="${shotSrc(id)}" alt="${l}" data-zoom="${id}" data-zlabel="${l}"><button type="button" class="btn small ghost danger" data-f2del="${k}">Remove old screenshot</button></div>` : ""}</div>`;
  });
}
F2SLOTS.forEach(([, sel]) => {
  const c = $(sel);
  c.addEventListener("click", e => {
    const d = e.target.closest("[data-f2del]");
    if (d) {
      delete f2Shots[d.dataset.f2del];
      renderF2Shots();
    }
  });
  c.addEventListener("input", e => {
    const k = e.target.dataset.f2link;
    if (k) {
      const v = e.target.value.trim();
      if (v) f2Links[k] = v;
      else delete f2Links[k];
    }
  });
  c.addEventListener("change", e => {
    if (e.target.dataset.f2link) renderF2Shots();
  });
  c.addEventListener("paste", e => {
    const i = e.target.closest("[data-f2link]");
    if (i)
      setTimeout(() => {
        i.dispatchEvent(new Event("input", { bubbles: true }));
        renderF2Shots();
      }, 0);
  });
});
function openViewer(id) {
  const t = docs.find(x => x.id === id);
  if (!t) return;
  viewTrade = t;
  $("#viewerTitle").textContent = `${t.pair || "Trade"} · ${t.date || ""}`;
  $("#viewerTabs").innerHTML = LSLOTS.filter(([k]) => hasShot(t, k))
    .map(
      ([k, l]) =>
        `<label class="seg"><input type="radio" name="vtab" value="${k}" data-vtab="${k}"><span>${slotLab(t, k, l)}</span></label>`
    )
    .join("");
  {
    const vn = $("#viewerNotes");
    vn.hidden = !t.notes;
    vn.innerHTML = t.notes ? `<span class="eyebrow">Notes</span><p>${esc(t.notes)}</p>` : "";
  }
  $("#viewer").hidden = false;
  document.body.style.overflow = "hidden";
  showVTab((LSLOTS.find(([k]) => hasShot(t, k)) || [])[0]);
}
function openImage(id, label) {
  viewTrade = null;
  $("#viewerNotes").hidden = true;
  $("#viewerTitle").textContent = label || "Chart";
  $("#viewerTabs").innerHTML = "";
  $("#viewerImg").innerHTML =
    `<a href="${shotSrc(id)}" target="_blank" rel="noopener" title="Open full size in a new tab"><img src="${shotSrc(id)}" alt="${esc(label || "Chart")}"></a>`;
  $("#viewer").hidden = false;
  document.body.style.overflow = "hidden";
}
function showVTab(k) {
  if (!viewTrade || !k) return;
  document.querySelectorAll('input[name="vtab"]').forEach(i => (i.checked = i.value === k));
  const l = slotLab(viewTrade, k, LSLOTS.find(s => s[0] === k)[1]),
    id = viewTrade.shots && viewTrade.shots[k],
    ln = httpsOnly(viewTrade.shotLinks && viewTrade.shotLinks[k]);
  $("#viewerImg").innerHTML = id
    ? `<a class="vzoom" href="${shotSrc(id)}" target="_blank" rel="noopener" title="Click to zoom"><img src="${shotSrc(id)}" alt="${l} chart for ${esc(viewTrade.pair || "trade")}"></a>`
    : (tvImg(ln)
        ? `<a class="tvwrap" href="${esc(ln)}" target="_blank" rel="noopener" title="Open in TradingView"><img src="${tvImg(ln)}" alt="${l} chart for ${esc(viewTrade.pair || "trade")}" onerror="this.closest('.tvwrap').hidden=true;this.closest('.tvwrap').nextElementSibling.hidden=false"></a><div hidden>`
        : "<div>") +
      `<div class="linkcard"><span class="eyebrow">${l} chart</span><p class="hint" style="margin:0">This chart is a TradingView snapshot link.</p><a class="btn" href="${esc(ln)}" target="_blank" rel="noopener">Open in TradingView ↗</a><code>${esc(ln)}</code></div></div>`;
}
// the trade's charts as a zoom gallery: [{k, label, src}]
function vGallery(t) {
  return LSLOTS.filter(([k]) => hasShot(t, k))
    .map(([k, l]) => ({
      k,
      label: slotLab(t, k, l),
      src: t.shots && t.shots[k] ? shotSrc(t.shots[k]) : tvImg(t.shotLinks && t.shotLinks[k]),
    }))
    .filter(g => g.src && g.src !== BLANK);
}
// Load in extension: show this trade in the extension on a chart you already have open (your layout), no new window and no replay
$("#f2Load").onclick = async () => {
  if (!$("#tradeForm2").reportValidity()) return;
  await f2Submit(true).catch(() => {}); // the extension starts from what is in the form
  const t = docs.find(x => x.id === editingId);
  if (!t) return;
  toast(
    (await tvLoad(t))
      ? "Loaded in the extension"
      : "No TradingView chart with the extension is open to take it. Open one, or use Edit / Replay."
  );
};
$("#f2ViewCharts").onclick = () => {
  const gal = vGallery({ shots: f2Shots, shotLinks: f2Links, ecTf: radio("f2ectf") });
  if (gal.length) zOpen(gal[0].src, false, gal, 0);
};
function tvImg(u) {
  const m = /tradingview\.com\/x\/([A-Za-z0-9]+)/.exec(u || "");
  return m ? `https://s3.tradingview.com/snapshots/${m[1][0].toLowerCase()}/${m[1]}.png` : "";
}
