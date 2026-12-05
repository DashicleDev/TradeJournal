/*
 * accounts.js — Accounts tab: trading accounts (FTMO challenges/funded, personal, invest) and their balances.
 */
/* ---------- trading accounts ---------- */
const accounts = mk =>
  docs
    .filter(d => d.kind === "account" && (!mk || (d.market || "fx") === mk))
    .sort(
      (a, b) => (acStat(a) === "active" ? 0 : 1) - (acStat(b) === "active" ? 0 : 1) || a.name.localeCompare(b.name)
    );
const acKey = t => {
  if (!t.account) return null;
  const have = new Set(accounts(mktOf(t)).map(a => a.name)),
    parts = String(t.account)
      .split(/\s*,\s*/)
      .filter(p => have.has(p));
  return parts.length ? parts.join(", ") : "Removed account";
};
// a trade can sit on several accounts: its account is the names joined by ", " ("FTMO #1, FTMO #2")
const acNames = s =>
  String(s || "")
    .split(/\s*,\s*/)
    .filter(Boolean);
const inAc = (t, name) => t.account === name || acNames(t.account).includes(name);
// where an account's trades show up; unticked on the account card = left out there.
// A trade on several accounts shows when any of them shows it.
const AC_SHOW = { review: "Reviews", journal: "Journal" };
const acShows = (t, where) =>
  !t.account ||
  acNames(t.account).some(n => {
    const a = acOf(n);
    return !a || !(a.hideIn || {})[where];
  });
// an account by name; for a trade on several accounts, the first one (the capital % in lists uses it)
const acOf = name =>
  docs.find(d => d.kind === "account" && d.name === name) ||
  docs.find(d => d.kind === "account" && d.name === acNames(name)[0]);
const acRemember = (mk, name) => {
  try {
    localStorage.setItem("tj-lastacct-" + mk, name || "");
  } catch {}
};
function acFill(sel, mk, cur) {
  const list = accounts(mk).filter(a => acStat(a) === "active" || a.name === cur);
  let v = cur;
  if (v === null) {
    try {
      v = localStorage.getItem("tj-lastacct-" + mk) || "";
    } catch {
      v = "";
    }
    if (v && !list.some(a => a.name === v)) v = "";
  }
  const extra = v && !list.some(a => a.name === v) ? [`<option value="${esc(v)}">${esc(v)}</option>`] : [];
  $(sel).innerHTML =
    `<option value="">No account</option>` +
    list.map(a => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join("") +
    extra.join("");
  $(sel).value = v || "";
}
const acInit = a =>
  a.initial != null
    ? a.initial
    : (() => {
        const m = String(a.size || "").match(/^(\d+(?:\.\d+)?)\s*K$/i);
        return m ? Number(m[1]) * 1000 : null;
      })();
const stCur = t => t.sCur || "USD";
const fmtMoney = (v, c) => {
  try {
    return (
      (v > 0 ? "+" : "") +
      new Intl.NumberFormat("en-US", { style: "currency", currency: c || "USD", maximumFractionDigits: 0 }).format(v)
    );
  } catch {
    return (v > 0 ? "+" : "") + Math.round(v) + " " + (c || "");
  }
};
function acRender() {
  const L = accounts(market),
    mk = market === "fx" ? "Forex" : "Invest";
  $("#acHead").textContent = mk + " accounts";
  {
    const tb = $("#taxBox");
    if (tb) tb.innerHTML = market === "stocks" ? taxHTML() : "";
  }
  const card = (a, name, list, removable) => {
    const tk = taken(list),
      st = stats(list),
      last = list
        .map(t => t.date)
        .filter(Boolean)
        .sort()
        .pop(),
      live = list.filter(t => t.mode === "live").length;
    return `<div class="panel accard ${a && acStat(a) !== "active" ? "dim" : ""}"><div class="row spread"><div>${a ? `<button type="button" class="acname" data-acren="${a.id}" title="Click to rename">${esc(name)}</button>` : `<b>${esc(name)}</b>`}
      <small class="hint" style="display:block;margin:0">${a ? ACTYPE[a.type] || "No type set" : "Trades without an account"}</small></div>
      ${a ? `<span class="acbadge st-${acStat(a)}">${ACSTAT[acStat(a)]}</span>` : ""}
      ${removable ? `<button type="button" class="acx" data-acdel="${a.id}" aria-label="Remove ${esc(name)}" title="Remove account">✕</button>` : ""}</div>
      <dl class="scstats"><div><dt>Trades</dt><dd class="num">${list.length}</dd></div><div><dt>Win rate</dt><dd class="num">${fmtP(st.wr)}</dd></div><div><dt>Total R</dt><dd class="num ${st.total > 0 ? "pos" : st.total < 0 ? "neg" : ""}">${tk.length ? fmtR(st.total) : "—"}</dd></div><div><dt>Last trade</dt><dd class="num">${last ? esc(fmtD(last)) : "—"}</dd></div></dl>
      ${
        a
          ? (() => {
              const ini = acInit(a),
                cur = a.current ?? ini,
                chg = ini && cur != null ? ((cur - ini) / ini) * 100 : null;
              return `<div class="acmoney"><label>Initial size<input type="number" min="0" step="any" inputmode="decimal" value="${ini ?? ""}" data-acnum="initial" data-acid="${a.id}"></label><label>Current size<input type="number" min="0" step="any" inputmode="decimal" value="${cur ?? ""}" data-acnum="current" data-acid="${a.id}" ${acCtOn(a) ? `readonly title="Synced from cTrader"` : ""}>${acCtOn(a) ? acCtSyncLine(a) : ""}</label><label>Currency<select data-accur="${a.id}">${["USD", "EUR", "GBP", "CHF", "CAD", "AUD", "JPY"].map(c => `<option ${(a.currency || "USD") === c ? "selected" : ""}>${c}</option>`).join("")}</select></label></div>
      ${chg != null ? `<span class="acchg ${chg > 0 ? "pos" : chg < 0 ? "neg" : ""}">${chg > 0 ? "+" : ""}${chg.toFixed(2)}% since start · ${fmtMoney(cur - ini, a.currency)}</span>` : ""}${(() => {
        if (market !== "fx" || !ini || cur == null) return "";
        if (acCtOn(a)) return acCostHTML(a, list, ini);
        const tt = taken(list.filter(t => t.mode === "live"));
        if (!tt.length) return "";
        const exp = (tt.reduce((x, t) => x + t.r, 0) * ini) / 100,
          c = cur - ini - exp,
          pt = c / tt.length;
        return `<span class="accost" title="Account change minus what your logged R should have made at 1% of the initial size">Costs ≈ ${fmtMoney(c, a.currency)} · ${fmtMoney(pt, a.currency)}/trade (${(pt / (ini / 100) > 0 ? "+" : "") + (pt / (ini / 100)).toFixed(2)}R)</span>`;
      })()}`;
            })()
          : ""
      }
      ${
        a
          ? `<div class="acmoney acsel"><label>Status<select data-acstat="${a.id}">${Object.entries(ACSTAT)
              .map(([k, l]) => `<option value="${k}" ${acStat(a) === k ? "selected" : ""}>${l}</option>`)
              .join(
                ""
              )}</select></label><label>Type<select data-actype="${a.id}"><option value="">—</option>${Object.entries(
              ACTYPE
            )
              .map(([k, l]) => `<option value="${k}" ${a.type === k ? "selected" : ""}>${l}</option>`)
              .join("")}</select></label>${acCtRow(a)}</div><div class="acshow"><span>Show in</span>${Object.entries(AC_SHOW)
              .map(
                ([k, l]) =>
                  `<label><input type="checkbox" data-acshow="${k}" data-acid="${a.id}" ${(a.hideIn || {})[k] ? "" : "checked"}>${l}</label>`
              )
              .join("")}</div>`
          : ""
      }${a && a.market === "stocks" && getSet().cgtOn !== false ? `<label class="checkline acwh"><input type="checkbox" data-acwh="${a.id}" ${a.cgtWh !== false ? "checked" : ""}><span>Tax withheld on sales<small>This broker keeps ${+(Number(getSet().cgtRate) || 0)}% of each gain for the tax office. Untick if you chose opt-out.</small></span></label>` : ""}</div>`;
  };
  const all = docs.filter(t => !t.kind && mktOf(t) === market);
  const cards = L.map(a =>
    card(
      a,
      a.name,
      all.filter(t => inAc(t, a.name)),
      true
    )
  );
  const known = new Set(L.map(a => a.name)),
    other = [...new Set(all.flatMap(t => acNames(t.account)).filter(n => n && !known.has(n)))];
  $("#acList").innerHTML = cards.length
    ? cards.join("")
    : `<div class="panel"><p class="hint" style="margin:0">No ${mk.toLowerCase()} accounts yet. Add one above.</p></div>`;
  // cTrader accounts not linked to any journal account yet: one click makes a linked journal account
  const ctOn = market === "fx" && SB && feat("ctrader"),
    ctHide = getSet().ctHide || [],
    unused = ctOn ? (acCt || []).filter(c => !accounts("fx").some(a => a.ctid === c.id)) : [],
    free = unused.filter(c => !ctHide.includes(c.id)),
    nHid = unused.length - free.length;
  $("#acCtLink").innerHTML = ctOn
    ? `<button type="button" class="btn small ghost" data-actlink title="Sign in at cTrader to bring your cTrader accounts here">Link cTrader</button>`
    : "";
  $("#acCtNew").hidden = !free.length && !nHid;
  $("#acCtNew").innerHTML =
    (free.length
      ? `<p class="acctnewh">Not in the journal yet</p><ul>${free
          .map(
            c =>
              `<li><span>${esc(c.label || "cTrader")}${c.is_live ? "" : ` <small>demo</small>`}</span><span class="acctbtns">${acCtState(c.id)}<button type="button" class="btn small" data-acctnew="${esc(c.id)}" aria-label="Add ${esc(c.label || "cTrader")} as a journal account">Add</button><button type="button" class="acx" data-accthide="${esc(c.id)}" aria-label="Hide ${esc(c.label || "cTrader")}" title="Hide from this list">✕</button></span></li>`
          )
          .join("")}</ul>`
      : "") +
    (nHid ? `<button type="button" class="linkbtn acctshow" data-acctshow>Show ${nHid} hidden cTrader account${nHid === 1 ? "" : "s"}</button>` : "");
  if (ctOn) acCtLoad().then(() => acCtSync(false));
}
// cTrader login: the Edge Function builds the cTrader sign-in URL; cTrader sends the browser back here with ?code=
// must match a redirect URI registered in the cTrader app exactly
const acCtBack = () => location.origin + location.pathname.replace(/index\.html$/, "");
async function acCtLink() {
  try {
    const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "start", redirect_uri: acCtBack() } });
    if (error || (data && data.error)) throw new Error((data && data.error) || error.message);
    try {
      sessionStorage.setItem("tj-ctlink", "1");
    } catch {}
    location.href = data.url;
  } catch (e) {
    toast("Could not start cTrader sign-in: " + e.message);
  }
}
(async () => {
  const code = new URLSearchParams(location.search).get("code");
  let mine = false;
  try {
    mine = sessionStorage.getItem("tj-ctlink") === "1"; // "data": the Lab's data account (lab.js)
    if (mine) sessionStorage.removeItem("tj-ctlink");
  } catch {}
  if (!code || !mine || !SB) return;
  history.replaceState(null, "", acCtBack()); // the code works once; keep it out of the address bar
  try {
    const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "exchange", code, redirect_uri: acCtBack() } });
    if (error || (data && data.error)) throw new Error((data && data.error) || error.message);
    toast(data.linked ? `cTrader linked: ${data.linked} account${data.linked === 1 ? "" : "s"}` : "cTrader linked, but it listed no accounts");
  } catch (e) {
    toast("cTrader link failed: " + e.message);
  }
  acCt = null;
  market = "fx";
  if (typeof show === "function") show("accounts");
})();
$("#acCtLink").addEventListener("click", e => {
  if (e.target.closest("[data-actlink]")) acCtLink();
});
$("#acCtNew").addEventListener("click", e => {
  // hide = journal-only (settings.ctHide); the cTrader link and Trade Desk keep the account
  const h = e.target.closest("[data-accthide]"),
    sh = e.target.closest("[data-acctshow]");
  if (h || sh) {
    const st = docs.find(d => d.id === "settings") || { id: "settings", kind: "settings" };
    saveDoc({ ...st, ctHide: h ? [...new Set([...(st.ctHide || []), h.dataset.accthide])] : [] });
    return acRender();
  }
  const b = e.target.closest("[data-acctnew]"),
    c = b && (acCt || []).find(x => x.id === b.dataset.acctnew);
  if (!c) return;
  let name = c.label || "cTrader",
    n = 2;
  while (acOf(name)) name = `${c.label || "cTrader"} (${n++})`;
  saveDoc({ id: uid(), kind: "account", name, market: "fx", type: c.is_live ? "" : "demo", initial: null, current: null, currency: "USD", ctid: c.id, created: Date.now() });
  acRender();
  toast(`${name} added, rename it on its card`);
  acCtSync(true);
});
/* cTrader link: a forex account can point at a cTrader account linked in Trade Desk (td_accounts, same Supabase project).
   Its balance syncs into Current size through Trade Desk's ctrader Edge Function; the journal never sees cTrader tokens. */
let acCt = null,
  acCtBal = new Map(), // cTrader account id → balance from the last sync
  acCtErr = new Map(), // cTrader account id → why the last sync failed (e.g. access revoked at cTrader)
  acCtAt = 0,
  acCtBusy = false;
async function acCtLoad() {
  if (!SB || acCt) return;
  const { data, error } = await SB.from("td_accounts").select("id,label,is_live").order("created_at");
  acCt = error ? [] : data || [];
  if (acCt.length) acRender();
}
async function acCtSync(force) {
  const linked = accounts("fx").filter(a => a.ctid);
  // also runs with nothing linked yet: the balances help tell unlinked cTrader accounts apart
  if (!SB || acCtBusy || !(acCt && acCt.length) || (!force && Date.now() - acCtAt < 3e5)) return;
  acCtBusy = true;
  acCtAt = Date.now();
  try {
    const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "overview" } });
    if (error || (data && data.error)) throw new Error((data && data.error) || error.message);
    const by = new Map((data.accounts || []).map(x => [x.id, x])),
      bad = [];
    acCtBal = new Map([...by].filter(([, x]) => x.balance != null).map(([id, x]) => [id, x.balance]));
    acCtErr = new Map([...by].filter(([, x]) => x.error).map(([id, x]) => [id, x.error]));
    linked.forEach(a0 => {
      const a = docs.find(d => d.id === a0.id); // fresh copy: the card may have changed during the call
      if (!a || a.ctid !== a0.ctid) return;
      const x = by.get(a.ctid);
      if (!x || x.balance == null) return bad.push(a.name + (x && x.error ? ": " + x.error : ": not found in cTrader"));
      const bal = Math.round(x.balance); // whole units, like the sizes typed by hand
      const nd = { ...a, current: bal, ctAt: Date.now() };
      if (nd.initial == null) nd.initial = acInit(a) ?? bal; // no starting size known: the first synced balance
      saveDoc(nd);
    });
    if (bad.length) toast("cTrader sync: " + bad.join("; "));
    else if (force) toast("Balance synced from cTrader");
  } catch (e) {
    toast("cTrader sync failed: " + e.message);
  } finally {
    acCtBusy = false;
    if (tab === "accounts") acRender();
  }
}
function acCtRow(a) {
  if (a.market === "stocks" || !feat("ctrader") || (!(acCt && acCt.length) && !a.ctid)) return "";
  const opts = (acCt || []).map(
    c =>
      `<option value="${esc(c.id)}" ${a.ctid === c.id ? "selected" : ""}>${esc(c.label || "cTrader")}${c.is_live ? "" : " (demo)"}${acCtBal.has(c.id) ? " · " + acCtMoney(acCtBal.get(c.id)) : acCtErr.has(c.id) ? (acCtNoAcc(c.id) ? " · no access" : " · unavailable") : ""}</option>`
  );
  if (a.ctid && !(acCt || []).some(c => c.id === a.ctid)) opts.push(`<option value="${esc(a.ctid)}" selected>Unlinked in Trade Desk</option>`);
  return `<label class="acctpick">cTrader account<select data-acct="${a.id}"><option value="">Not linked</option>${opts.join("")}</select></label>`;
}
const acCtMoney = v => Math.round(v).toLocaleString("en-US");

/* Real costs: closed cTrader positions matched to the account's live trades by pair, direction and open date.
   Stored on the trade as t.ct[accountId] = { n, open, close, entry, exit, gross, comm, swap, at } (money in the account currency).
   R uses 1% of the initial size, like the logged R. */
const acPair = s => String(s || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6);
const acLive = a => docs.filter(t => !t.kind && t.mode === "live" && t.status === "taken" && t.date && inAc(t, a.name));
// does cTrader position p belong to logged trade t: same pair and direction, opened from the day before t's date
// (time zones) up to its close date (or its date when it has none), so scale-ins during the trade count too
const acIn = (t, p) => {
  if (acPair(t.pair) !== acPair(p.symbol) || (t.dir && t.dir !== (p.side === "sell" ? "short" : "long"))) return false;
  const d = isoD(new Date(p.openTime)),
    from = isoD(new Date(new Date(t.date + "T12:00:00").getTime() - 864e5));
  return d >= from && d <= (t.closeDate && t.closeDate > t.date ? t.closeDate : t.date);
};
let acCostBusy = false;
// closed cTrader positions per linked account, kept in this browser so the Journal tab needn't wait: { at, by: { tdId: positions } }
let acPos = (() => {
  try {
    return JSON.parse(localStorage.getItem("tj-ctpos") || "null");
  } catch {
    return null;
  }
})();
// fetch closed positions; without force at most every 30 minutes. Returns true when new data came in.
async function acCtFetch(force, quiet) {
  const accs = accounts("fx").filter(acCtOn);
  if (!SB || acCostBusy || !accs.length) return false;
  if (!force && acPos && Date.now() - acPos.at < 30 * 60e3 && accs.every(a => acPos.by[a.ctid])) return false;
  const dates = accs.flatMap(a => acLive(a).map(t => t.date)).sort(),
    from = dates.length ? new Date(dates[0] + "T00:00:00").getTime() - 3 * 864e5 : Date.now() - 30 * 864e5;
  acCostBusy = true;
  if (tab === "accounts") acRender();
  try {
    const { data, error } = await SB.functions.invoke("ctrader", { body: { action: "deals", account_ids: accs.map(a => a.ctid), from } });
    if (error || (data && data.error)) throw new Error((data && data.error) || error.message);
    const by = {},
      bad = [];
    for (const x of data.accounts || []) {
      if (x.error) bad.push((accs.find(a => a.ctid === x.id) || {}).name + ": " + x.error);
      else by[x.id] = x.positions || [];
    }
    acPos = { at: Date.now(), by };
    try {
      localStorage.setItem("tj-ctpos", JSON.stringify(acPos));
    } catch {}
    if (bad.length && !quiet) toast("cTrader trades: " + bad.join("; "));
    return true;
  } catch (e) {
    if (!quiet) toast("Could not load cTrader trades: " + e.message);
    return false;
  } finally {
    acCostBusy = false;
    if (tab === "accounts") acRender();
  }
}
// card button: fetch now, match, say how many matched
async function acCtCosts() {
  if (!(await acCtFetch(true))) return;
  const m = acCtMatch();
  toast(`Matched ${m.hit} of ${m.all} live trades with cTrader`);
  if (tab === "accounts") acRender();
}
// Journal tab: quietly refresh (30 min) and match; the detected list follows
async function acCtAuto() {
  if (market !== "fx" || !feat("ctrader") || !(await acCtFetch(false, true))) return;
  acCtMatch();
  if (tab === "live") acDetectRender();
}
function acCtMatch() {
  const accs = accounts("fx").filter(acCtOn);
  let hit = 0,
    all = 0;
  const next = new Map(); // trade id → its new ct, so a trade on several accounts is saved once with all of them
  const ctOf = t => next.get(t.id) || { ...(t.ct || {}) };
  {
    for (const a of accs) {
      const P = acPos && acPos.by[a.ctid];
      if (!P) continue;
      // each position goes to the logged trade it fits (acIn) whose date is closest to its open; on a tie (two trades
      // on one day) to the one whose logged R is closest to the broker's. A trade keeps all its positions (scale-ins add up).
      const T = acLive(a),
        risk = acInit(a) ? acInit(a) / 100 : null,
        asg = new Map();
      for (const p of P) {
        const fit = T.filter(t => acIn(t, p));
        if (!fit.length) continue;
        const dist = t => Math.abs(new Date(t.date + "T12:00:00").getTime() - p.openTime),
          rgap = t => (risk && typeof t.r === "number" ? Math.abs(p.gross / risk - t.r) : 0),
          best = fit.sort((x, y) => Math.round((dist(x) - dist(y)) / 36e5) || rgap(x) - rgap(y))[0];
        asg.set(best.id, [...(asg.get(best.id) || []), p]);
      }
      for (const t of T) {
        all++;
        const pick = asg.get(t.id) || [];
        const old = (t.ct || {})[a.id];
        if (!pick.length) {
          if (old) {
            const ct = ctOf(t);
            delete ct[a.id];
            next.set(t.id, ct);
          }
          continue;
        }
        hit++;
        const sum = k => +pick.reduce((s, p) => s + p[k], 0).toFixed(2),
          vol = pick.reduce((s, p) => s + p.volume, 0),
          vw = k => pick.reduce((s, p) => s + p[k] * p.volume, 0) / vol,
          rec = {
            n: pick.length,
            ids: pick.map(p => p.positionId), // cTrader position ids: these never show as detected
            open: Math.min(...pick.map(p => p.openTime)),
            close: Math.max(...pick.map(p => p.closeTime)),
            entry: +vw("entry").toPrecision(8),
            exit: +vw("exit").toPrecision(8),
            gross: sum("gross"),
            comm: sum("commission"),
            swap: sum("swap"),
          };
        if (!old || JSON.stringify({ ...old, at: 0 }) !== JSON.stringify({ ...rec, at: 0 }))
          next.set(t.id, { ...ctOf(t), [a.id]: { ...rec, at: Date.now() } });
      }
    }
    for (const [id, ct] of next) {
      const t = docs.find(d => d.id === id);
      if (t) saveDoc({ ...t, ct });
    }
  }
  return { hit, all };
}

/* Detected trades: closed cTrader positions on linked accounts that aren't in the journal. Never shows a position that
   (a) a trade was matched to, (b) looks like a trade you logged (acIn: same pair and direction, opened while it ran; any account or status),
   or (c) you ignored. Positions opened on several accounts within 10 minutes (copied trades) are one item. */
function acDetected() {
  if (!feat("ctrader") || !acPos) return [];
  const linked = accounts("fx").filter(acCtOn),
    claimed = new Set(docs.filter(t => !t.kind && t.ct).flatMap(t => Object.values(t.ct).flatMap(c => c.ids || []))),
    ign = new Set(getSet().ctIgnore || []),
    logged = docs.filter(t => !t.kind && mktOf(t) === "fx" && t.mode === "live" && t.date && t.pair),
    items = [];
  for (const a of linked)
    for (const p of acPos.by[a.ctid] || []) {
      if (claimed.has(p.positionId) || ign.has(p.positionId)) continue;
      const dir = p.side === "sell" ? "short" : "long";
      if (logged.some(t => acIn(t, p))) continue; // looks like a trade you logged (any account or status)
      const same = items.find(i => i.pair === acPair(p.symbol) && i.dir === dir && Math.abs(i.open - p.openTime) < 10 * 60e3);
      if (same) same.rows.push({ a, p });
      else items.push({ pair: acPair(p.symbol), dir, open: p.openTime, rows: [{ a, p }] });
    }
  return items.sort((x, y) => y.open - x.open);
}
const acRof = ({ a, p }) => (acInit(a) ? p.gross / (acInit(a) / 100) : null);
function acDetectRender() {
  const box = $("#liveDetect");
  if (!box) return;
  const L = market === "fx" ? acDetected() : [];
  let open = false;
  try {
    open = localStorage.getItem("tj-detopen") === "1";
  } catch {}
  box.innerHTML = L.length
    ? `<details class="acdet"${open ? " open" : ""}><summary><span class="acdetdot" aria-hidden="true"></span>${L.length === 1 ? "1 trade from cTrader isn't" : `${L.length} trades from cTrader aren't`} in your journal</summary><ul>${L.slice(0, 20)
        .map((it, i) => {
          const r = acRof(it.rows[0]),
            d = new Date(it.open);
          return `<li><span class="num">${fmtD(isoD(d))}</span><b>${esc(it.pair)}</b><span class="dirar ${it.dir}" aria-label="${it.dir}">${it.dir === "long" ? "↑" : "↓"}</span><span class="acdeta">${esc(it.rows.map(x => x.a.name).join(", "))}</span><span class="num ${r > 0.005 ? "pos" : r < -0.005 ? "neg" : ""}">${r == null ? "" : fmtR(r)}</span><span class="acdetb"><button type="button" class="btn small primary" data-detadd="${i}">Add</button><button type="button" class="btn small ghost" data-detign="${i}">Ignore</button></span></li>`;
        })
        .join("")}</ul></details>`
    : "";
  const d = box.querySelector("details");
  if (d)
    d.addEventListener("toggle", () => {
      try {
        localStorage.setItem("tj-detopen", d.open ? "1" : "0");
      } catch {}
    });
  acDetectList = L;
}
let acDetectList = [];
document.addEventListener("click", e => {
  const add = e.target.closest("[data-detadd]"),
    ign = e.target.closest("[data-detign]");
  if (!add && !ign) return;
  const it = acDetectList[Number((add || ign).dataset.detadd ?? (add || ign).dataset.detign)];
  if (!it) return;
  if (ign) {
    const st = docs.find(d => d.id === "settings") || { id: "settings", kind: "settings" },
      ids = it.rows.map(x => x.p.positionId);
    saveDoc({ ...st, ctIgnore: [...new Set([...(st.ctIgnore || []), ...ids])].slice(-500) });
    acDetectRender();
    return toast("Ignored. It won't show again.");
  }
  // a new live trade, filled in from cTrader; the analysis is yours to add
  const r = acRof(it.rows[0]),
    rr = r == null ? null : Math.round(r * 100) / 100;
  openSheet2(
    {
      mode: "live",
      market: "fx",
      status: "taken",
      pair: it.pair,
      dir: it.dir,
      date: isoD(new Date(it.open)),
      closeDate: isoD(new Date(Math.max(...it.rows.map(x => x.p.closeTime)))),
      account: it.rows.map(x => x.a.name).join(", "),
      r: rr,
      outcome: rr == null ? "" : rr > 0.05 ? "win" : rr < -0.05 ? "loss" : "be",
    },
    true
  );
  $("#f2Title").textContent = "New live trade (from cTrader)";
  $("#f2Load").hidden = false; // saves the trade, then opens it in the extension for the analysis
});
// trade form: what cTrader booked for this trade, one row per account (a copied trade sits on several)
function acCtTrade(t) {
  const box = $("#f2Ct"),
    rows = feat("ctrader")
      ? Object.entries(t.ct || {})
          .map(([id, c]) => ({ a: docs.find(d => d.id === id && d.kind === "account"), c }))
          .filter(x => x.a && acInit(x.a))
      : [];
  box.hidden = !rows.length;
  if (!rows.length) return (box.innerHTML = "");
  const sg = v => (v > 0.005 ? "pos" : v < -0.005 ? "neg" : ""),
    px = v => String(+Number(v).toPrecision(6)),
    tm = ms => {
      const d = new Date(ms);
      return `${fmtD(isoD(d))} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
  box.innerHTML = `<span>cTrader <em class="opt">logged ${typeof t.r === "number" ? fmtR(t.r) : "no R"}</em></span><table class="acreal f2ct">
    <thead><tr><th scope="col"></th><th scope="col" class="num">Broker</th><th scope="col" class="num">Costs</th><th scope="col" class="num">Net</th></tr></thead><tbody>${rows
      .map(({ a, c }) => {
        const risk = acInit(a) / 100,
          br = c.gross / risk,
          cost = (c.comm + c.swap) / risk,
          net = br + cost;
        return `<tr><th scope="row"><b>${esc(a.name)}</b><small>${px(c.entry)} → ${px(c.exit)}${c.n > 1 ? `, ${c.n} positions` : ""}<br>${tm(c.open)} → ${tm(c.close)}</small></th>
          <td class="num ${sg(br)}" data-l="Broker" title="Gross ${fmtMoney(c.gross, a.currency)}">${fmtR(br)}</td>
          <td class="num ${sg(cost)}" data-l="Costs" title="Commission ${fmtMoney(c.comm, a.currency)}, swap ${fmtMoney(c.swap, a.currency)}">${fmtR(cost)}</td>
          <td class="num ${sg(net)}" data-l="Net"><b>${fmtR(net)}</b></td></tr>`;
      })
      .join("")}</tbody></table>`;
}
// the card's cost line for a linked account: what the broker booked against the logged R
function acCostHTML(a, list, ini) {
  const live = taken(list.filter(t => t.mode === "live")),
    risk = ini / 100,
    M = live.filter(t => (t.ct || {})[a.id]),
    btn = `<button type="button" class="linkbtn" data-accosts ${acCostBusy ? "disabled" : ""}>${acCostBusy ? "Loading…" : M.length ? "Update" : "Load real costs from cTrader"}</button>`;
  if (!live.length) return "";
  if (!M.length) return `<span class="accost">${btn}</span>`;
  const s = k => M.reduce((x, t) => x + t.ct[a.id][k], 0),
    comm = s("comm"),
    swap = s("swap"),
    fills = M.reduce((x, t) => x + t.ct[a.id].gross - t.r * risk, 0), // broker's result before costs minus the logged R, in money
    sg = v => (v > 0.005 ? "pos" : v < -0.005 ? "neg" : ""),
    perR = v => v / risk / M.length,
    row = (lab, v, tip) =>
      `<tr${tip ? ` title="${tip}"` : ""}><th scope="row">${lab}</th><td class="num">${fmtMoney(v, a.currency)}</td><td class="num ${sg(perR(v))}">${fmtR(perR(v))}</td></tr>`,
    tot = comm + swap + fills;
  return `<div class="acrealh"><b>Real costs</b><small title="Matched by pair, direction and open date">${M.length} of ${live.length} live trades</small>${btn}</div><table class="acreal">
    <thead><tr><th scope="col"></th><th scope="col" class="num">Total</th><th scope="col" class="num">Per trade</th></tr></thead>
    <tbody>${row("Commission", comm)}${row("Swap", swap)}${row("Fills vs logged R", fills, "What the broker booked before commission and swap, minus the R you logged: slippage, spread and lot rounding")}</tbody>
    <tfoot><tr><th scope="row">Live costs you</th><td class="num">${fmtMoney(tot, a.currency)}</td><td class="num ${sg(perR(tot))}"><b>${fmtR(perR(tot))}</b></td></tr></tfoot></table>`;
}
// access revoked at cTrader (or the token no longer covers the account) shows as "No access"
const acCtNoAcc = id => /access token|not authori[sz]ed|permission|ACCESS_DENIED/i.test(acCtErr.get(id) || "");
const acCtState = id =>
  acCtBal.has(id)
    ? `<span class="acctbal" title="Balance at cTrader">${acCtMoney(acCtBal.get(id))}</span>`
    : acCtErr.has(id)
      ? `<span class="acctbal noacc" title="${esc(acCtErr.get(id))}">${acCtNoAcc(id) ? "No access" : "Unavailable"}</span>`
      : "";
const acCtOn = a => !!a.ctid && a.market !== "stocks" && feat("ctrader");
// under Current size: when it last synced, and a button to sync now
function acCtSyncLine(a) {
  const at = a.ctAt ? new Date(a.ctAt) : null,
    hm = at && `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`,
    when = !at ? "not synced yet" : at.toDateString() === new Date().toDateString() ? hm : `${fmtD(isoD(at))} ${hm}`;
  if (acCtErr.has(a.ctid))
    return `<span class="acsync noacc" title="${esc(acCtErr.get(a.ctid))}">cTrader: ${acCtNoAcc(a.ctid) ? "no access" : "unavailable"}<button type="button" data-acsync aria-label="Try syncing again" title="Try again">↻</button></span>`;
  return `<span class="acsync">cTrader, ${when}<button type="button" data-acsync aria-label="Sync balance from cTrader" title="Sync now">↻</button></span>`;
}
function acAdd() {
  const name = $("#acName").value.trim();
  if (!name) {
    $("#acName").focus();
    return;
  }
  if (acOf(name)) {
    toast("That account already exists.");
    return;
  }
  const ini = $("#acSize").value === "" ? null : Number($("#acSize").value);
  saveDoc({
    id: uid(),
    kind: "account",
    name,
    market,
    type: $("#acType").value,
    initial: ini,
    current: ini,
    currency: $("#acCur").value,
    created: Date.now(),
  });
  $("#acName").value = "";
  $("#acSize").value = "";
  $("#acType").value = "";
  acRender();
  $("#acName").focus();
}
$("#acAddBtn").onclick = acAdd;
$("#acName").addEventListener("keydown", e => {
  if (e.key === "Enter") {
    e.preventDefault();
    acAdd();
  }
});
$("#acList").addEventListener("change", e => {
  const n = e.target.closest("[data-acnum]"),
    c = e.target.closest("[data-accur]");
  if (n) {
    const a = docs.find(d => d.id === n.dataset.acid);
    if (!a) return;
    const v = n.value === "" ? null : Number(n.value);
    const nd = { ...a, [n.dataset.acnum]: v };
    if (nd.initial == null) nd.initial = acInit(a);
    if (n.dataset.acnum === "initial" && a.current == null) nd.current = v;
    saveDoc(nd);
  }
  if (c) {
    const a = docs.find(d => d.id === c.dataset.accur);
    if (a) saveDoc({ ...a, currency: c.value });
  }
  const so = e.target.closest("[data-acstat]");
  if (so) {
    const a = docs.find(d => d.id === so.dataset.acstat);
    if (a) {
      const nd = { ...a, status: so.value };
      delete nd.archived;
      saveDoc(nd);
    }
  }
  const ty = e.target.closest("[data-actype]");
  if (ty) {
    const a = docs.find(d => d.id === ty.dataset.actype);
    if (a) saveDoc({ ...a, type: ty.value });
  }
  const sh = e.target.closest("[data-acshow]");
  if (sh) {
    const a = docs.find(d => d.id === sh.dataset.acid);
    if (a) {
      const hideIn = { ...(a.hideIn || {}) };
      if (sh.checked) delete hideIn[sh.dataset.acshow];
      else hideIn[sh.dataset.acshow] = true;
      saveDoc({ ...a, hideIn });
    }
  }
  const wh = e.target.closest("[data-acwh]");
  if (wh) {
    const a = docs.find(d => d.id === wh.dataset.acwh);
    if (a) saveDoc({ ...a, cgtWh: wh.checked });
  }
  const ct = e.target.closest("[data-acct]");
  if (ct) {
    const a = docs.find(d => d.id === ct.dataset.acct);
    if (!a) return;
    const nd = { ...a, ctid: ct.value || null };
    delete nd.ctAt;
    saveDoc(nd);
    acRender();
    if (ct.value) acCtSync(true);
  }
});
$("#acList").addEventListener("click", e => {
  if (e.target.closest("[data-acsync]")) return acCtSync(true);
  if (e.target.closest("[data-accosts]")) return acCtCosts();
  const so = e.target.closest("[data-acsetstat]");
  if (so) {
    const a = docs.find(d => d.id === so.dataset.acsetstat);
    if (a) {
      const nd = { ...a, status: so.dataset.v };
      delete nd.archived;
      saveDoc(nd);
    }
    return;
  }
  const ty = e.target.closest("[data-acsettype]");
  if (ty) {
    const a = docs.find(d => d.id === ty.dataset.acsettype);
    if (a) saveDoc({ ...a, type: a.type === ty.dataset.v ? "" : ty.dataset.v });
    return;
  }
  const del = e.target.closest("[data-acdel]");
  if (del) {
    const a = docs.find(d => d.id === del.dataset.acdel);
    if (!a) return;
    const n = docs.filter(t => !t.kind && inAc(t, a.name)).length;
    if (!del.classList.contains("armed")) {
      del.classList.add("armed");
      del.textContent = n ? `Remove (${n} trades keep the name)` : "Remove";
      setTimeout(() => {
        if (del.isConnected) {
          del.classList.remove("armed");
          del.textContent = "✕";
        }
      }, 3000);
      return;
    }
    deleteDoc(a.id);
    acRender();
    toast("Account removed");
    return;
  }
  const rn = e.target.closest("[data-acren]");
  if (rn) {
    const a = docs.find(d => d.id === rn.dataset.acren);
    if (!a) return;
    const inp = document.createElement("input");
    inp.className = "acedit";
    inp.value = a.name;
    inp.maxLength = 60;
    inp.setAttribute("aria-label", "Rename account");
    rn.replaceWith(inp);
    inp.focus();
    inp.select();
    const done = save => {
      if (inp.dataset.done) return;
      inp.dataset.done = 1;
      const nn = inp.value.trim();
      if (save && nn && nn !== a.name) {
        if (acOf(nn)) {
          toast("That name is already used.");
          acRender();
          return;
        }
        const oldn = a.name;
        saveDoc({ ...a, name: nn });
        docs
          .filter(t => !t.kind && inAc(t, oldn))
          .forEach(t => saveDoc({ ...t, account: t.account === oldn ? nn : acNames(t.account).map(n => (n === oldn ? nn : n)).join(", ") }));
        toast("Account renamed");
      }
      acRender();
    };
    inp.addEventListener("keydown", ev => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        done(true);
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        done(false);
      }
    });
    inp.addEventListener("blur", () => done(true));
  }
});
/* seed the list once from account names already used on trades */
let acSeeding = false;
function acSeed() {
  if (acSeeding) return;
  const st = docs.find(d => d.id === "settings");
  if (st && st.accountsSeeded) return;
  if (!docs.some(d => !d.kind)) return;
  acSeeding = true;
  const names = [...new Set(docs.filter(t => !t.kind && t.account && !t.account.includes(",")).map(t => t.account))];
  names
    .filter(n => !acOf(n))
    .forEach(n => {
      const tr = docs.find(t => !t.kind && t.account === n),
        lo = n.toLowerCase();
      saveDoc({
        id: uid(),
        kind: "account",
        name: n,
        market: mktOf(tr),
        type: lo.includes("challenge")
          ? "challenge"
          : lo.includes("funded")
            ? "funded"
            : lo.includes("demo")
              ? "demo"
              : "",
        size: (n.match(/\d+\s?K/i) || [""])[0].toUpperCase().replace(/\s/g, ""),
        currency: "USD",
        archived: false,
        created: Date.now(),
      });
    });
  saveDoc({ ...(docs.find(d => d.id === "settings") || { id: "settings", kind: "settings" }), accountsSeeded: true });
  acSeeding = false;
}
applySettings();
const fmtD = d => {
  if (!d) return "";
  const x = new Date(d + "T12:00:00");
  return `${x.getDate()} ${MONTHS[x.getMonth()].slice(0, 3)} ${x.getFullYear()}`;
};
const isoD = x =>
  `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
const jMonday = x => {
  const d = new Date(x.getFullYear(), x.getMonth(), x.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
};
function jRange() {
  const [y, m] = calMonth.split("-").map(Number),
    now = new Date();
  if (jPeriod === "month")
    return { from: `${calMonth}-01`, to: isoD(new Date(y, m, 0)), label: `${MONTHS[m - 1]} ${y}` };
  if (jPeriod === "quarter") {
    const q = Math.floor((m - 1) / 3);
    return { from: isoD(new Date(y, q * 3, 1)), to: isoD(new Date(y, q * 3 + 3, 0)), label: `Q${q + 1} ${y}` };
  }
  if (jPeriod === "year") return { from: `${y}-01-01`, to: `${y}-12-31`, label: String(y) };
  if (jPeriod === "week") {
    const mon = jMonday(calWeek ? new Date(calWeek + "T12:00:00") : now),
      sun = new Date(mon);
    sun.setDate(mon.getDate() + 6);
    const from = isoD(mon);
    return {
      from,
      to: isoD(sun),
      label: from === isoD(jMonday(now)) ? "This week" : `Week ${prWeekNo(from)}`,
    };
  }
  if (jPeriod === "custom") return { from: jFrom, to: jTo, label: "Custom range" };
  return { from: "", to: "", label: "All time" };
}
