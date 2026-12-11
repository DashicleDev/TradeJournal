/* Invest Lab on the new engine (js/fx.js), with the Forex Lab's Analysis and layout (js/lab.js): the same options per
   added timeframe, valid periods and chart, on 12M, 6M, 3M, M and W candles (user, 2026-12-11). A separate version next
   to the Invest Lab that is there (js/invlab.js, left as it is): a switch on top of the Lab picks one.
   Its choices are kept in labSel.inv (the fx* fields, as the forex ones in labSel), the version in labSel.invNew. */
// closed candles per timeframe from a ticker's weekly and monthly ones, each with its end (the running one left out)
function invFxBars(wk, mo) {
  const now = Date.now(),
    closed = B => B.filter(b => b.end <= now),
    // m-month candles (3: quarters, 6: half years, 12: years). A month's candle starts at its exchange's midnight, which
    // can be the evening before in UTC: half a day later is in the month for every exchange
    group = m => {
      const per = 12 / m,
        out = [];
      for (const b of mo) {
        const d = new Date(b.t + 432e5),
          key = d.getUTCFullYear() * per + Math.floor(d.getUTCMonth() / m),
          last = out[out.length - 1];
        if (last && last.key === key) (last.h = Math.max(last.h, b.h)), (last.l = Math.min(last.l, b.l)), (last.c = b.c);
        else out.push({ key, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c });
      }
      // ends where the next one starts; the last one at the start of the next period on the calendar
      out.forEach((b, i) => (b.end = out[i + 1]?.t ?? Date.UTC(Math.floor((b.key + 1) / per), ((b.key + 1) % per) * m, 1)));
      return closed(out);
    };
  return { "12M": group(12), "6M": group(6), "3M": group(3), M: group(1), W: closed(wk.map((b, i) => ({ ...b, end: wk[i + 1]?.t ?? b.t + 7 * 864e5 }))) };
}
FX_MARKETS.inv = {
  key: "inv", tfs: [["12M", "12 Month", "12M"], ["6M", "6 Month", "6M"], ["3M", "3 Month", "3M"], ["M", "Monthly", "M"], ["W", "Weekly", "W"]], fine: "W", units: [["price", "price"], ["pct", "%"]], cols: { "12M": "#0a1f6b", "6M": "#1b5e20", "3M": "#4d4d4d", M: "#000", W: "#1f4fd8" }, data: {}, tab: "invlab", view: "#view-invlab", tabs: false, days: true, log: true, short: true,
  state: () => (labSel.inv ||= {}),
  draw: () => invRender(),
  first: () => invSel.t || "ADP",
  sym: s => s.trim().toUpperCase(),
  digits: B => (B.length && B[B.length - 1].c < 2 ? 4 : 2),
  pick: s => `<input id="fxPair" value="${esc(s)}" aria-label="Ticker" placeholder="Ticker" autocomplete="off" spellcheck="false" style="width:8em;text-transform:uppercase"/>`,
  async load(t) {
    const d = (this.data[t] = { loading: `Loading ${t}…` });
    invRender();
    try {
      const r = invData[t]?.wk ? invData[t] : await invFetch(t); // the other version's candles, when it has them
      d.bars = invFxBars(r.wk, r.mo);
      fxOrder(d.bars, "W");
      if (!d.bars.W.length) throw new Error(`no candles for ${t}`);
    } catch (e) {
      d.err = String(e.message || e);
    }
    d.loading = "";
    if (tab === "invlab") invRender();
  },
};
// the Lab draws the picked version, with the switch on top
const invRenderOld = invRender;
invRender = function () {
  const v = $("#view-invlab"),
    on = !!labSel.invNew;
  if (on) fxUse("inv"), fxRender();
  else invRenderOld();
  v.querySelector("#invVer")?.remove(); // a load that started inside this draw has drawn it already
  v.insertAdjacentHTML(
    "afterbegin",
    `<div class="segs" id="invVer" role="radiogroup" aria-label="Lab version" style="margin-bottom:12px">${[[0, "Current Lab"], [1, "New engine"]].map(([k, l]) => `<label class="seg"><input type="radio" name="invVer" value="${k}" ${!!k === on ? "checked" : ""}/><span>${l}</span></label>`).join("")}</div>`
  );
  v.querySelectorAll('input[name="invVer"]').forEach(i => (i.onchange = () => ((labSel.invNew = i.value === "1"), labSave(), invRender())));
};
