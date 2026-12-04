/*
 * settings.js — Settings window: look (theme, accent, fonts), role features (which features this user gets),
 * scoring and grade settings, data tools, news calendar links.
 */
/* ---------- settings (look) ---------- */
const ACCENTS = [
  ["blue", "Blue", "#2230d6", "#8590ff"],
  ["violet", "Violet", "#6b3fd4", "#a98bff"],
  ["teal", "Teal", "#0f7f86", "#45c4c9"],
  ["green", "Green", "#1f7a46", "#5cc98a"],
  ["rose", "Rose", "#b8326a", "#f07aa8"],
  ["slate", "Slate", "#3b4664", "#a3acc6"],
];
const ACCENTS2 = [
  ["orange", "Orange", "#d0601b", "#f08c4c"],
  ["amber", "Amber", "#a96f12", "#e8b04b"],
  ["red", "Red", "#c3342b", "#f06c60"],
  ["pink", "Pink", "#b8326a", "#f07aa8"],
  ["green", "Green", "#1f7a46", "#5cc98a"],
  ["teal", "Teal", "#0f7f86", "#45c4c9"],
];
const SKEY = "tj-look";
const getSet = () => {
  const d = docs.find(x => x.id === "settings");
  let l = {};
  try {
    l = JSON.parse(localStorage.getItem(SKEY) || "{}");
  } catch {}
  return {
    theme: "system",
    accent: "blue",
    accent2: "orange",
    period: "month",
    periodSt: "year",
    cgtOn: true,
    cgtRate: 10,
    cgtEx: 10000,
    cgtWh: true,
    ...l,
    ...(d || {}),
  };
};
let _periodApplied = false;
const FEATS = [
  [
    "ext",
    "TradingView extension",
    "The Extension tab in Settings, with the install guide for the TradingView extension.",
  ],
  [
    "grade",
    "Setup grades (A/B/C)",
    "The A/B/C/X grade on forex trades (from your grade rules per phase), in the trade form, tables and reviews, as Analyze filters and splits, and the grade rules editor in settings.",
  ],
  [
    "share",
    "Share trades",
    "Share and Copy analysis buttons on forex trades: a read-only link to the trade, its analysis and screenshots, and the analysis as text with chart links to paste anywhere.",
  ],
  [
    "cgt",
    "Capital gains",
    "The capital gains overview under Invest → Accounts, the exchange rates and taxable gain per sale in the trade form, and the capital gains tax settings.",
  ],
  [
    "lab",
    "Lab",
    "The Lab tab: weekly phases detected from price history, phase statistics and strategy tests.",
  ],
  [
    "ctrader",
    "cTrader accounts",
    "Link cTrader under Forex → Accounts: link journal accounts to cTrader accounts, add new ones from cTrader, and sync their balance.",
  ],
];
let MYF = (() => {
    try {
      return JSON.parse(localStorage.getItem("tj-myfeat") || "{}");
    } catch {
      return {};
    }
  })(),
  APPADMIN = false,
  MYROLE = "user",
  ROLES = null,
  USERS = null,
  admRole = "admin",
  admTab = "roles",
  roleDel = false;
const roleSort = l => l.sort((a, b) => (a.sort ?? 100) - (b.sort ?? 100) || a.name.localeCompare(b.name));
// a new account waits for an admin's approval: it sees only this screen (the database shows it no data either)
function pendShow() {
  $("#auth").hidden = false;
  $("#authForm").hidden = true;
  $("#pendBox").hidden = false;
  if (!pendShow.t)
    pendShow.t = setInterval(() => TJF.me().then(r => r !== "pending" && location.reload()).catch(() => {}), 30000);
}
$("#pendCheck").onclick = () => location.reload();
$("#pendOut").onclick = () => $("#signOut").click();
async function flagsLoad() {
  try {
    APPADMIN = !!(await TJF.admin());
  } catch {
    APPADMIN = false;
  }
  try {
    MYROLE = APPADMIN ? "admin" : (await TJF.me()) || "user";
  } catch (e) {
    console.warn("role", e);
    MYROLE = APPADMIN ? "admin" : "user";
  }
  try {
    ROLES = roleSort(await TJF.roles());
  } catch (e) {
    console.warn("roles", e);
    ROLES = null;
  }
  if (ROLES) {
    const r = ROLES.find(x => x.key === MYROLE) || ROLES.find(x => x.key === "user");
    MYF = (r && r.features) || {};
    try {
      localStorage.setItem("tj-myfeat", JSON.stringify(MYF));
    } catch {}
  }
  if (MYROLE === "pending") return pendShow();
  if (TJF.seen) TJF.seen().catch(() => {});
  useMarketDefs();
  applySettings();
  admRender();
  render();
}
setTimeout(function w() {
  if (docsReady) flagsLoad();
  else setTimeout(w, 400);
}, 400);
let seenDay = new Date().toDateString(); /* usage: one ping per day the journal is opened */
document.addEventListener("visibilitychange", () => {
  const d = new Date().toDateString();
  if (TJF.seen && document.visibilityState === "visible" && d !== seenDay) {
    seenDay = d;
    TJF.seen().catch(() => {});
  }
});
const feat = k => !FEATS.some(f => f[0] === k) || MYF[k] === true;
function applySettings() {
  const st = getSet(),
    r = document.documentElement;
  document.body.classList.toggle("nf-cgt", !feat("cgt"));
  document.body.classList.toggle("nf-grade", !feat("grade"));
  document.body.classList.toggle("nf-lab", !feat("lab"));
  GR = grNorm(st.gradeRules);
  if (st.theme === "system") delete r.dataset.theme;
  else r.dataset.theme = st.theme;
  const a = ACCENTS.find(x => x[0] === st.accent) || ACCENTS[0];
  const dark =
    st.theme === "dark" ||
    st.theme === "black" ||
    (st.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const c = dark ? a[3] : a[2];
  r.style.setProperty("--accent", c);
  r.style.setProperty("--bt", c);
  const a2 = ACCENTS2.find(x => x[0] === st.accent2) || ACCENTS2[0];
  r.style.setProperty("--live", dark ? a2[3] : a2[2]);
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = st.theme === "black" ? "#000000" : dark ? "#141a2e" : "#f2f3f8";
  if (!_periodApplied) {
    jPeriod = (market === "stocks" ? st.periodSt : st.period) || "month";
    _periodApplied = true;
  }
  try {
    localStorage.setItem(
      SKEY,
      JSON.stringify({
        theme: st.theme,
        accent: st.accent,
        accent2: st.accent2,
        period: st.period,
        periodSt: st.periodSt,
        gradeRules: st.gradeRules,
      })
    );
  } catch {}
}
function saveSetting(k, v) {
  const cur = docs.find(x => x.id === "settings") || { id: "settings", kind: "settings" };
  const nd = { ...cur, [k]: v };
  if ((k === "period" && market === "fx") || (k === "periodSt" && market === "stocks")) jPeriod = v;
  saveDoc(nd);
  applySettings();
}
seg("seg-stheme", "stheme", [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
  ["black", "Black"],
]);
seg("seg-speriod", "speriod", [
  ["week", "Week"],
  ["month", "Month"],
  ["quarter", "Quarter"],
  ["year", "Year"],
  ["all", "All time"],
]);
seg("seg-speriod2", "speriod2", [
  ["week", "Week"],
  ["month", "Month"],
  ["quarter", "Quarter"],
  ["year", "Year"],
  ["all", "All time"],
]);
$("#sAccent").innerHTML = ACCENTS.map(
  ([k, l, c]) =>
    `<label title="${l}"><input type="radio" name="saccent" value="${k}" aria-label="${l}"><span style="background:${c}"></span></label>`
).join("");
$("#sAccent2").innerHTML = ACCENTS2.map(
  ([k, l, c]) =>
    `<label title="${l}"><input type="radio" name="saccent2" value="${k}" aria-label="${l}"><span style="background:${c}"></span></label>`
).join("");
/* ---------- grade rules editor (Grading tab) ---------- */
let grPh = "2",
  grF = { plan: "plan", mode: "", from: "", to: "", ph: "open" }, // preview filters; ph "open" = only the phase being edited
  grPrev = null, // trade id → grade before the last rule change, for the "(+2)" differences
  grOpen = "", // grade whose trades are listed under the preview
  grUndo = []; // earlier gradeRules, newest last (this session only)
function grSave(rules, undo) {
  const cur = docs.find(x => x.id === "settings") || { id: "settings", kind: "settings" };
  grPrev = new Map(docs.filter(t => !t.kind).map(t => [t.id, tGrade(t)]));
  if (!undo) grUndo.push(cur.gradeRules);
  saveDoc({ ...cur, gradeRules: rules });
  applySettings();
  grRender();
  render();
}
const grSel = (name, v, opts) =>
  `<select name="${name}" aria-label="Filter">${opts.map(([k, l]) => `<option value="${k}" ${v === k ? "selected" : ""}>${l}</option>`).join("")}</select>`;
// how the current rules grade your own trades: per grade the count, average R, total R and win rate
// the trades the grade table and the evidence numbers use: the filters above the table
const grTrades = () =>
  docs.filter(
    t =>
      !t.kind &&
      mktOf(t) === "fx" &&
      t.status === "taken" &&
      typeof t.r === "number" &&
      (!grF.plan || (grF.plan === "plan") === (t.evaluation === "plan")) &&
      (!grF.mode || (grF.mode === "backtest") === (t.mode === "backtest")) &&
      (!grF.from || (t.date || "") >= grF.from) &&
      (!grF.to || (t.date || "") <= grF.to) &&
      (!grF.ph || String(t.fase) === grPh)
  );
// does a trade have option k of a rule list: a criterion with you ("for" / "extra") or against you,
// or for the limits its weekly structure, setup type or 4H entry
const grHas = (t, k, kind) =>
  k === "inner"
    ? t.wStruct === "inner"
    : k.startsWith("s:")
      ? GR_SETUP.some(([s, , hit]) => s === k.slice(2) && hit(t))
      : k.startsWith("e:")
        ? t.entry4h === k.slice(2)
        : critV(t, k) === (kind === "against" ? "against" : "for");
const GR_THIN = 5; // fewer trades than this: too few to go on, shown faded
const GR_SUG_N = 8, // a suggestion needs at least this many trades on the side it judges
  GR_SUG_GAP = 0.2; // and, for A and at-most-B, at least this much avg R difference
// when the evidence backs ticking an option in a list (a = trades with it, b = without)
const GR_SUG = {
  without: (a, b) => b.n >= GR_SUG_N && b.avg < 0 && a.avg > 0, // require it: trades without it lose
  loses: a => a.n >= GR_SUG_N && a.avg < 0, // C: trades with it lose
  beats: (a, b) => a.n >= GR_SUG_N && b.n > 0 && a.avg > 0 && a.avg - b.avg >= GR_SUG_GAP, // A extra
  trails: (a, b) => a.n >= GR_SUG_N && b.n > 0 && a.avg - b.avg <= -GR_SUG_GAP, // at most B
};
// evidence for one option: the trades with it against the trades without it.
// avg R is coloured by its sign (making or losing money); "Suggested" marks what the list's rule backs.
function grEvid(T, k, kind, sug) {
  const st = L => ({
    n: L.length,
    wr: L.length ? Math.round((L.filter(t => t.r > 0).length / L.length) * 100) : null,
    avg: L.length ? L.reduce((a, t) => a + t.r, 0) / L.length : null,
  });
  const a = st(T.filter(t => grHas(t, k, kind))),
    b = st(T.filter(t => !grHas(t, k, kind)));
  if (!a.n) return `<span class="grev thin">no trades</span>`;
  const thin = a.n < GR_THIN,
    yes = GR_SUG[sug](a, b),
    sg = v => (v > 0.005 ? "pos" : v < -0.005 ? "neg" : "");
  return `${yes ? `<span class="grsug">Suggested</span>` : ""}<span class="grev${thin ? " thin" : ""}" title="With it: ${a.n} trades, ${a.wr}% win, ${fmtR(a.avg)} avg. Without it: ${b.n} trades${b.n ? `, ${b.wr}% win, ${fmtR(b.avg)} avg` : ""}."><span class="num">${a.n}</span> · <span class="num">${a.wr}%</span> · <b class="num ${thin ? "" : sg(a.avg)}">${fmtR(a.avg)}</b>${b.n ? ` <small class="num">vs ${fmtR(b.avg)}</small>` : ""}</span>`;
}
const grFiltLab = () =>
  [
    { live: "Live", backtest: "Backtest" }[grF.mode] || "Live and backtest",
    { plan: "on plan", off: "off plan" }[grF.plan] || "on and off plan",
    grF.ph ? "phase " + grPh : "all phases",
    grF.from || grF.to ? `${grF.from ? fmtD(grF.from) : "…"} – ${grF.to ? fmtD(grF.to) : "…"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
function grPreview() {
  const T = grTrades();
  const rows = GRADES.map(g => {
    const L = T.filter(t => tGrade(t) === g),
      tot = L.reduce((a, t) => a + t.r, 0),
      w = L.filter(t => (t.outcome || (t.r > 0 ? "win" : "")) === "win").length,
      open = grOpen === g;
    return `<tr class="grgrow${open ? " on" : ""}" data-grlist="${g}" tabindex="0" aria-expanded="${open}"><td><b class="grade g${g}">${g}</b> <span class="caret">${open ? "▾" : "▸"}</span></td><td class="num">${L.length}</td><td class="num ${tot / (L.length || 1) > 0 ? "pos" : tot < 0 ? "neg" : ""}">${L.length ? fmtR(tot / L.length) : "—"}</td><td class="num ${tot > 0 ? "pos" : tot < 0 ? "neg" : ""}">${L.length ? fmtR(tot) : "—"}</td><td class="num">${L.length ? Math.round((w / L.length) * 100) + "%" : "—"}</td></tr>${open ? `<tr class="grlist"><td colspan="5">${grList(L)}</td></tr>` : ""}`;
  }).join("");
  const none = T.filter(t => !tGrade(t)).length;
  return `<div class="grprev"><b class="eyebrow" style="margin:0">How your trades grade</b>
    <div class="grfil">${grSel("grfph", grF.ph, [
      ["open", "Phase " + grPh],
      ["", "All phases"],
    ])}${grSel("grplan", grF.plan, [
      ["plan", "On plan"],
      ["off", "Off plan"],
      ["", "On and off plan"],
    ])}${grSel("grmode", grF.mode, [
      ["", "Live and backtest"],
      ["live", "Live"],
      ["backtest", "Backtest"],
    ])}
    <span class="grdates"><input type="date" id="grFrom" aria-label="From" value="${grF.from}"> – <input type="date" id="grTo" aria-label="To" value="${grF.to}"></span></div>
    <table class="grtab"><thead><tr><th>Grade</th><th class="num">Trades</th><th class="num">Avg R</th><th class="num">Total</th><th class="num">Win</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="hint" style="margin:6px 0 0">${T.length} taken trades${none ? `, ${none} without a phase or analysis (no grade)` : ""}. Changes apply right away. Click a grade to see its trades.</p></div>`;
}
// the trades of one grade, newest first; a trade that changed grade with the last edit shows where it came from
function grList(L) {
  if (!L.length) return `<p class="hint" style="margin:0">No trades.</p>`;
  return `<ul class="grtl">${[...L]
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""))
    .map(t => {
      const was = grPrev && grPrev.get(t.id),
        now = gradeOf(t);
      return `<li><button type="button" class="grtr" data-grtrade="${esc(t.id)}"><span>${esc(t.date || "")}</span><b>${esc(t.pair || "")}</b><span>${t.dir === "short" ? "↓" : "↑"}</span><span class="num ${t.r > 0 ? "pos" : t.r < 0 ? "neg" : ""}">${fmtR(t.r)}</span><span class="grwhy">${was && was !== now.g ? `<b class="grade g${was}">${was}</b> → ` : ""}${esc(now.why || "")}</span></button></li>`;
    })
    .join("")}</ul>`;
}
let grMs = ""; // which list is open: "req" | "flags" | "extras" | "capB" | "capC"
// sug: when an option is marked Suggested (GR_SUG); hint says so in the list's header
const GR_LOSE = `Suggested when its trades lose money (${GR_SUG_N}+ trades)`,
  GR_TRAIL = `Suggested when its trades do ${GR_SUG_GAP}R+ worse than the rest (${GR_SUG_N}+ trades)`;
const GR_LISTS = {
  req: { kind: "for", ph: "Nothing", sug: "without", hint: `Suggested when trades without it lose money (${GR_SUG_N}+ trades)` },
  flags: { kind: "against", ph: "Nothing", sug: "loses", hint: GR_LOSE },
  extras: { kind: "extra", ph: "Nothing, so never A", sug: "beats", hint: `Suggested when its trades do ${GR_SUG_GAP}R+ better than the rest (${GR_SUG_N}+ trades)` },
  capB: { kind: "extra", ph: "Nothing", sug: "trails", hint: GR_TRAIL },
  capC: { kind: "against", ph: "Nothing", sug: "loses", hint: GR_LOSE },
  strB: { kind: "extra", ph: "Nothing", sug: "trails", hint: GR_TRAIL },
  strC: { kind: "against", ph: "Nothing", sug: "loses", hint: GR_LOSE },
};
// the grade limits: "cap…" lists hold 4H entry types ("e:Reversal", …, stored in ent), "str…" the weekly structure and
// setup type ("inner" stored in inner, "s:outer" / "s:wd4h" / "s:w4h" in setup)
const grIsCap = list => /^(cap|str)[BC]$/.test(list);
const grCapGroups = list =>
  list.startsWith("str")
    ? [
        ["Weekly structure", ["inner", "s:outer"]],
        ["Weekly trend", ["s:range"]],
        ["Setup", ["s:wd4h", "s:w4h"]],
      ]
    : [["4H entry", PLAN.entries.map(e => "e:" + e)]];
const GR_STR_LAB = { inner: "Inner", "s:outer": "Outer", "s:wd4h": "Weekly - Daily - 4H", "s:w4h": "Weekly - 4H", "s:range": "Weekly range" };
const grCapLab = k => GR_STR_LAB[k] || k.slice(2);
const grCapSel = (P, list) => {
  const v = list.endsWith("B") ? "b" : "x";
  if (list.startsWith("str"))
    return [...(P.inner === v ? ["inner"] : []), ...GR_SETUP.filter(([k]) => P.setup[k] === v).map(([k]) => "s:" + k)];
  return PLAN.entries.filter(e => P.ent[e] === v).map(e => "e:" + e);
};
// switch one limit on or off in a list (…B = at most B, …C = C)
function grCapSet(list, k, on) {
  const v = on ? (list.endsWith("B") ? "b" : "x") : "";
  if (k === "inner") grUpd({ inner: v, innerB: v === "b" });
  else if (k.startsWith("s:")) grUpd({ setup: { ...GR[grPh].setup, [k.slice(2)]: v } });
  else grUpd({ ent: { ...GR[grPh].ent, [k.slice(2)]: v } });
}
// the multi-select from the trade form, for one rule list of the open phase
function grMsHTML(list) {
  const P = GR[grPh],
    { kind, ph } = GR_LISTS[list],
    cap = grIsCap(list),
    lab = cap ? grCapLab : grLab,
    sel = cap ? grCapSel(P, list) : P[list],
    other = cap
      ? grCapSel(P, list.slice(0, 3) + (list.endsWith("B") ? "C" : "B"))
      : list === "req"
        ? P.extras
        : list === "extras"
          ? P.req
          : [],
    why = {
      req: "is an extra",
      extras: "is required",
      capB: "gives C",
      capC: "is at most B",
      strB: "gives C",
      strC: "is at most B",
    }[list],
    open = grMs === list,
    T = open ? grTrades() : [];
  return `<div class="ms grms${open ? " open" : ""}" data-grms="${list}"><button type="button" class="ms-field" aria-haspopup="listbox" aria-expanded="${open}">${sel.length ? sel.map(k => `<span class="chip-sel ${kind}">${esc(lab(k))}<span class="x" data-grx="${k}" aria-label="Remove ${esc(lab(k))}">×</span></span>`).join("") : `<span class="ph">${ph}</span>`}<span class="caret">▾</span></button>
  <ul class="ms-list" role="listbox" aria-multiselectable="true" ${open ? "" : "hidden"}>${open ? `<li class="grevh" role="presentation"><span>${esc(grFiltLab())}: ${T.length} trades</span><span>${cap ? "Trades with it" : kind === "against" ? "Against you" : "With you"} · win · avg R <small>vs without</small></span><span class="grevhint"><span class="grsug">Suggested</span> ${GR_LISTS[list].hint.replace(/^Suggested /, "")}</span></li>` : ""}${(cap
    ? grCapGroups(list)
    : GR_GROUPS
  )
    .map(
      ([g, keys]) =>
        `<li class="ms-grp" role="presentation">${g}</li>` +
        keys
          .filter(k => list !== "flags" || GR_CAN_AGAINST.has(k))
          .map(k => {
            const l = cap ? lab(k) : lab(k).replace(/^(Weekly|Daily|4H) /, ""),
              on = sel.includes(k),
              dis = other.includes(k);
            return `<li role="option" aria-selected="${on}" aria-disabled="${dis}" data-grk="${k}" class="${dis ? "dis" : ""}"><span class="box ${kind}">${on ? "✓" : ""}</span><span class="grevl">${esc(l[0].toUpperCase() + l.slice(1))}</span>${dis ? `<em>${why}</em>` : ""}${open ? grEvid(T, k, kind, GR_LISTS[list].sug) : ""}</li>`;
          })
          .join("")
    )
    .join("")}</ul></div>`;
}
function grRender() {
  const box = $("#grEd");
  if (!box) return;
  const P = GR[grPh],
    names = (ks, empty) => (ks.length ? ks.map(grLab).join(", ") : empty),
    overview = ["1", "2", "3", "4"]
      .map(ph => {
        const R = GR[ph];
        return `<tr class="${ph === grPh ? "on" : ""}" data-grgo="${ph}"><td><b>${ph}</b></td><td>${esc(
          [
            ...R.req.map(k => "no " + grLab(k)),
            R.inner === "x" ? "inner structure" : "",
            ...GR_SETUP.filter(([k]) => R.setup[k] === "x").map(([, l]) => l.charAt(0).toLowerCase() + l.slice(1)),
            ...PLAN.entries.filter(e => R.ent[e] === "x"),
          ]
            .filter(Boolean)
            .join(", ") || "—"
        )}</td><td>${R.min && R.extras.length ? `${R.min} of ${esc(names(R.extras, ""))}` : "never"}${R.inner === "b" ? " · inner at most B" : ""}${GR_SETUP.filter(
          ([k]) => R.setup[k] === "b"
        )
          .map(([, l]) => ` · ${esc(l)} at most B`)
          .join("")}${PLAN.entries
          .filter(e => R.ent[e] === "b")
          .map(e => ` · ${esc(e)} at most B`)
          .join("")}</td><td class="num">${R.flags.length}</td></tr>`;
      })
      .join("");
  const presets = getSet().gradePresets || [];
  box.innerHTML = `<div class="grpre"><b class="eyebrow" style="margin:0">Presets</b>
      <div class="row grprow">${
        presets.length
          ? `<select id="grPreSel" aria-label="Preset">${presets.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join("")}</select><button type="button" class="btn small" id="grPreLoad">Load</button><button type="button" class="btn small ghost" id="grPreDel">Delete</button>`
          : `<span class="hint" style="margin:0">None saved yet.</span>`
      }</div>
      <div class="row grprow"><input type="text" id="grPreName" maxlength="40" placeholder="Name, e.g. My rules" aria-label="Preset name"><button type="button" class="btn small" id="grPreSave">Save current rules</button></div>
      <p class="hint" style="margin:0">Loading a preset replaces the current rules; Undo brings them back.</p></div>
    ${grPreview()}
    <div class="grph"><b>Phase ${grPh}</b><div class="segs">${["1", "2", "3", "4"].map(p => `<label class="seg"><input type="radio" name="grph" value="${p}" ${p === grPh ? "checked" : ""}><span>${p}</span></label>`).join("")}</div></div>
    <div class="grblk"><p class="grhead"><span class="grade gC">C</span> if</p>
      <div class="grline"><span>any of these not with you</span>${grMsHTML("req")}</div>
      <div class="grline"><span>any of these marked against you</span>${grMsHTML("flags")}</div>
      <div class="grline"><span>the 4H entry is</span>${grMsHTML("capC")}</div>
      <div class="grline"><span>the structure or setup is</span>${grMsHTML("strC")}</div></div>
    <div class="grblk"><p class="grhead"><span class="grade gA">A</span> if at least <select id="grMin" aria-label="Extras needed for A">${[
      1, 2, 3, 4,
    ]
      .map(n => `<option value="${n}" ${P.min === n ? "selected" : ""}>${n}</option>`)
      .join("")}<option value="0" ${P.min === 0 ? "selected" : ""}>no</option></select> of these are with you</p>
      <div class="grline">${grMsHTML("extras")}</div>
      <div class="grline"><span>but only <span class="grade gB">B</span> if the 4H entry is</span>${grMsHTML("capB")}</div>
      <div class="grline"><span>or the structure or setup is</span>${grMsHTML("strB")}</div></div>
    <p class="grhead grelse">Otherwise <span class="grade gB">B</span></p>
    <b class="eyebrow grovh">All phases</b>
    <table class="grov"><thead><tr><th>Phase</th><th>C if</th><th>A with</th><th class="num">Flags</th></tr></thead><tbody>${overview}</tbody></table>
    <div class="row grbtns"><button type="button" class="btn small ghost" id="grUndo" ${grUndo.length ? "" : "disabled"}>Undo last change</button></div>`;
}
document.addEventListener("click", e => {
  const ms = e.target.closest && e.target.closest(".grms");
  if (grMs && !ms) {
    grMs = "";
    grRender();
  }
  const go = e.target.closest && e.target.closest("[data-grgo]");
  if (go) {
    grPh = go.dataset.grgo;
    grMs = "";
    return grRender();
  }
  if (!ms) return;
  const list = ms.dataset.grms,
    P = GR[grPh],
    x = e.target.closest("[data-grx]"),
    li = e.target.closest("[data-grk]");
  const cap = grIsCap(list);
  if (x) {
    if (cap) grCapSet(list, x.dataset.grx, false);
    else grUpd({ [list]: P[list].filter(k => k !== x.dataset.grx) });
    return;
  }
  if (li) {
    if (li.classList.contains("dis")) return;
    const k = li.dataset.grk;
    if (cap) grCapSet(list, k, !grCapSel(P, list).includes(k));
    else grUpd({ [list]: P[list].includes(k) ? P[list].filter(v => v !== k) : [...P[list], k] });
    return;
  }
  if (e.target.closest(".ms-field")) {
    grMs = grMs === list ? "" : list;
    grRender();
  }
});
document.addEventListener(
  "keydown",
  e => {
    if (e.key === "Escape" && grMs) {
      e.stopImmediatePropagation();
      grMs = "";
      grRender();
    }
  },
  true
);
const grUpd = patch => {
  const cur = getSet().gradeRules || {},
    r = grNorm(cur);
  r[grPh] = { ...r[grPh], ...patch };
  grSave(r);
};
// named copies of the grade rules in the settings document (gradePresets: [{ name, rules }]); a same name overwrites
function grPresets(list) {
  const cur = docs.find(x => x.id === "settings") || { id: "settings", kind: "settings" };
  saveDoc({ ...cur, gradePresets: list });
  grRender();
}
document.addEventListener("click", e => {
  if (e.target.id === "grUndo" && grUndo.length) grSave(grUndo.pop(), true);
  const presets = getSet().gradePresets || [],
    sel = $("#grPreSel"),
    i = sel ? +sel.value : -1;
  if (e.target.id === "grPreSave") {
    const name = $("#grPreName").value.trim();
    if (!name) return $("#grPreName").focus();
    grPresets([...presets.filter(x => x.name !== name), { name, rules: grNorm(getSet().gradeRules) }]);
  } else if (e.target.id === "grPreLoad" && presets[i]) grSave(grNorm(presets[i].rules));
  else if (e.target.id === "grPreDel" && presets[i] && confirm(`Delete the preset "${presets[i].name}"?`))
    grPresets(presets.filter((_, j) => j !== i));
  const tr = e.target.closest && e.target.closest("[data-grtrade]");
  if (tr) return editTrade(tr.dataset.grtrade);
  const gl = e.target.closest && e.target.closest("[data-grlist]");
  if (gl) {
    grOpen = grOpen === gl.dataset.grlist ? "" : gl.dataset.grlist;
    grRender();
  }
});
document.addEventListener("keydown", e => {
  const gl = (e.key === "Enter" || e.key === " ") && e.target.closest && e.target.closest("[data-grlist]");
  if (!gl) return;
  e.preventDefault();
  gl.click();
});
document.addEventListener("change", e => {
  const t = e.target;
  if (!t.closest || !t.closest("#grEd")) return;
  if (t.name === "grph") {
    grPh = t.value;
    grRender();
  } else if (t.name === "grplan" || t.name === "grmode" || t.name === "grfph") {
    grF[t.name === "grfph" ? "ph" : t.name.slice(2)] = t.value;
    grRender();
  } else if (t.id === "grFrom" || t.id === "grTo") {
    grF[t.id === "grFrom" ? "from" : "to"] = t.value;
    grRender();
  } else if (t.id === "grMin") grUpd({ min: +t.value });
});
let setTab = "look";
function showSetTab(k) {
  setTab = k;
  document.querySelectorAll("[data-settab]").forEach(b => b.setAttribute("aria-selected", b.dataset.settab === k));
  document.querySelectorAll("[data-setpane]").forEach(p => (p.hidden = p.dataset.setpane !== k));
}
document
  .querySelectorAll("[data-settab]")
  .forEach(b => b.addEventListener("click", () => showSetTab(b.dataset.settab)));

/* ---------- bin: deleted trades wait 7 days, then storage.js removes them for good ---------- */
function binRender() {
  const box = $("#binList");
  if (!box) return;
  const list = bin.slice().sort((a, b) => b.deletedAt - a.deletedAt);
  $("#binBlk").hidden = !list.length;
  box.innerHTML = list
    .map(t => {
      const left = Math.max(0, Math.ceil((t.deletedAt + BIN_DAYS * 864e5 - Date.now()) / 864e5));
      return `<div class="row spread binrow" style="gap:8px;padding:6px 0"><span><b>${esc(t.ticker || t.pair || "Trade")}</b> <span class="hint" style="margin:0">${esc(fmtD(t.date) || "")} · ${left} day${left === 1 ? "" : "s"} left</span></span><span class="row" style="gap:6px"><button type="button" class="btn small" data-binrestore="${t.id}">Restore</button><button type="button" class="btn small ghost danger" data-binpurge="${t.id}">Delete forever</button></span></div>`;
    })
    .join("");
}
document.addEventListener("click", e => {
  const r = e.target.closest("[data-binrestore]"),
    p = e.target.closest("[data-binpurge]");
  if (r) {
    restoreTrade(r.dataset.binrestore);
    toast("Trade restored");
  } else if (p) {
    if (p.dataset.armed) deleteDocs([p.dataset.binpurge]);
    else {
      p.dataset.armed = "1";
      p.textContent = "Click again";
      setTimeout(() => {
        delete p.dataset.armed;
        p.textContent = "Delete forever";
      }, 3000);
    }
  }
});
const wipeSel = () => {
  const w = $("#wipeWhat").value;
  return docs.filter(
    d => d.id !== "settings" && d.kind !== "settings" && (w === "all" || (d.kind !== "account" && mktOf(d) === w))
  );
};
function wipeCheck() {
  const n = wipeSel(),
    t = n.filter(d => !d.kind).length,
    o = n.length - t;
  $("#wipeCount").textContent =
    `This deletes ${t} trade${t === 1 ? "" : "s"}${o ? ` and ${o} other item${o === 1 ? "" : "s"} (projects${$("#wipeWhat").value === "all" ? ", accounts" : ""})` : ""}.`;
  $("#wipeGo").disabled = !($("#wipeTxt").value.trim() === "DELETE" && $("#wipeBk").checked && n.length);
}
$("#wipeOpen").onclick = () => {
  $("#wipeBox").hidden = false;
  $("#wipeOpen").hidden = true;
  $("#wipeTxt").value = "";
  $("#wipeBk").checked = false;
  $("#wipeWhat").value = market;
  wipeCheck();
};
$("#wipeCancel").onclick = () => {
  $("#wipeBox").hidden = true;
  $("#wipeOpen").hidden = false;
};
["#wipeWhat", "#wipeTxt", "#wipeBk"].forEach(id => {
  $(id).addEventListener("input", wipeCheck);
  $(id).addEventListener("change", wipeCheck);
});
$("#wipeGo").onclick = async () => {
  const list = wipeSel();
  if (!list.length || $("#wipeTxt").value.trim() !== "DELETE" || !$("#wipeBk").checked) return;
  $("#wipeGo").disabled = true;
  $("#setIo").textContent = `Deleting ${list.length} items…`;
  holdRender = true;
  try {
    await deleteDocs(list.map(d => d.id));
    await purgeBin(true); // the bin goes too
  } finally {
    holdRender = false;
  }
  activeProject = null;
  render();
  $("#setIo").textContent = `Deleted ${list.length} items.`;
  $("#wipeBox").hidden = true;
  $("#wipeOpen").hidden = false;
  toast("Data deleted");
};

/* ---------- news calendar: subscribe links to the feed built by GitHub Actions ---------- */
const NEWS_BASE = window.TJ_CONFIG
    ? location.host + location.pathname.replace(/[^/]*$/, "") + "news/"
    : "dashicledev.github.io/TradeJournal/news/",
  NSTEPS = [5, 10, 15, 30, 45, 60, 120, 180, 240, 1440];
const nLab = m => (m >= 1440 ? "1 day" : m >= 60 ? m / 60 + " hour" + (m > 60 ? "s" : "") : m + " min");
const nRemsOf = st =>
  Array.isArray(st.newsRems)
    ? st.newsRems
        .map(Number)
        .filter(m => NSTEPS.includes(m))
        .slice(0, 2)
    : [60, 15];
function nSave(patch) {
  const cur = docs.find(x => x.id === "settings") || { id: "settings", kind: "settings" };
  saveDoc({ ...cur, ...patch });
  newsLinks();
}
function newsLinks() {
  const st = getSet(),
    lvl = st.newsLvl || "news",
    rems = nRemsOf(st),
    uniq = [...new Set(rems)].sort((a, b) => b - a),
    suf = "-r" + (uniq.length ? uniq.join("-") : "0");
  const https = "https://" + NEWS_BASE + lvl + suf + ".ics",
    webcal = "webcal://" + NEWS_BASE + lvl + suf + ".ics";
  $("#nLvl").value = lvl;
  $("#nRems").innerHTML =
    rems
      .map(
        (m, i) =>
          `<div class="nrem"><select data-nrv="${i}" aria-label="Reminder ${i + 1}">${NSTEPS.map(v => `<option value="${v}" ${v === m ? "selected" : ""}>${nLab(v)} before</option>`).join("")}</select><button type="button" class="acx" data-nrx="${i}" aria-label="Remove reminder">✕</button></div>`
      )
      .join("") || `<p class="hint" style="margin:0 0 6px">No reminders.</p>`;
  $("#nRemAdd").hidden = rems.length >= 2;
  $("#nGoogle").href = "https://calendar.google.com/calendar/r?cid=" + encodeURIComponent(webcal);
  $("#nApple").href = webcal;
  $("#nOutlook").href =
    `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(https)}&name=${encodeURIComponent("Forex news")}`;
  $("#nCopy").dataset.url = https;
}
$("#nLvl").onchange = () => nSave({ newsLvl: $("#nLvl").value });
/* ---------- Replay / Edit layout: a TradingView layout of your own, so the main layout's drawings are left alone ---------- */
const RP_HINT = $("#rpLayoutMsg").textContent;
const rpLayoutShow = () => {
  const id = getSet().replayLayout || "";
  $("#rpLayout").value = id ? "https://www.tradingview.com/chart/" + id + "/" : "";
  $("#rpLayoutMsg").textContent = RP_HINT;
};
$("#rpLayout").onchange = () => {
  const v = $("#rpLayout").value.trim(),
    id = (v.match(/tradingview\.com\/chart\/([A-Za-z0-9]{6,16})(?:[/?#]|$)/) || [])[1] || "";
  if (v && !id) {
    $("#rpLayoutMsg").textContent = "That is not a layout link. Open your layout in TradingView and copy its address (tradingview.com/chart/…).";
    return;
  }
  nSave({ replayLayout: id });
  rpLayoutShow();
  $("#rpLayoutMsg").textContent = id ? "Saved. Replay and Edit now open in this layout." : "Cleared. TradingView picks the layout again.";
};
$("#nRemAdd").onclick = () => {
  const r = nRemsOf(getSet());
  r.push(r.includes(15) ? 5 : 15);
  nSave({ newsRems: r });
};
$("#nRems").addEventListener("change", e => {
  const i = e.target.dataset.nrv;
  if (i == null) return;
  const r = nRemsOf(getSet());
  r[i] = Number(e.target.value);
  nSave({ newsRems: r });
});
$("#nRems").addEventListener("click", e => {
  const x = e.target.closest("[data-nrx]");
  if (!x) return;
  const r = nRemsOf(getSet());
  r.splice(Number(x.dataset.nrx), 1);
  nSave({ newsRems: r });
});
$("#nCopy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("#nCopy").dataset.url);
    toast("Link copied");
  } catch {
    $("#nMsg").textContent = $("#nCopy").dataset.url;
  }
};
function openSettings() {
  const xt = document.querySelector('[data-settab="ext"]');
  xt.hidden = !feat("ext");
  if (xt.hidden && setTab === "ext") setTab = "look";
  $("#extGuide").innerHTML = feat("ext") ? extGuideHTML() : "";
  showSetTab(setTab);
  newsLinks();
  rpLayoutShow();
  $("#wipeBox").hidden = true;
  $("#wipeOpen").hidden = false;
  $("#setIo").textContent = "";
  csvMarket = market;
  setRadio("csvmk", csvMarket);
  $("#csvAmtRow").hidden = csvMarket !== "stocks";
  const st = getSet();
  setRadio("stheme", st.theme);
  setRadio("saccent", st.accent);
  setRadio("saccent2", st.accent2);
  setRadio("speriod", st.period);
  setRadio("speriod2", st.periodSt);
  $("#sCgtOn").checked = st.cgtOn !== false;
  $("#sCgtRate").value = st.cgtRate;
  $("#sCgtEx").value = st.cgtEx;
  grRender();
  tplRender();
  $("#setSheet").hidden = false;
}
$("#openSettings").onclick = openSettings;
$("#openAdmin").onclick = async () => {
  admMsg("");
  roleDel = false;
  $("#admSheet").hidden = false;
  try {
    ROLES = roleSort(await TJF.roles());
  } catch {}
  admRender();
  usersLoad();
};
document.querySelectorAll("[data-closeadm]").forEach(
  b =>
    (b.onclick = () => {
      $("#admSheet").hidden = true;
    })
);
document.querySelectorAll("[data-closeset]").forEach(
  b =>
    (b.onclick = () => {
      $("#setSheet").hidden = true;
    })
);
$("#setForm").addEventListener("change", e => {
  const n = e.target.name;
  if (n === "stheme") saveSetting("theme", e.target.value);
  else if (n === "saccent") saveSetting("accent", e.target.value);
  else if (n === "saccent2") saveSetting("accent2", e.target.value);
  else if (n === "speriod") saveSetting("period", e.target.value);
  else if (n === "speriod2") saveSetting("periodSt", e.target.value);
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applySettings);

seg("seg-csvmk", "csvmk", [
  ["fx", "Forex"],
  ["stocks", "Invest"],
]);
document.addEventListener("change", e => {
  if (e.target.name !== "csvmk") return;
  csvMarket = e.target.value;
  $("#csvAmtRow").hidden = csvMarket !== "stocks";
});
