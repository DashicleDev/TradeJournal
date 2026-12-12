/* The Lab's scan and backtest off the main thread (user, 2026-12-11: "make the backtest faster"): the page's own Lab
   scripts, loaded here behind a stand-in for the page (nothing is drawn or saved), read one ticker per message with
   the strategy the page sent. Started by js/invfx.js (invFxPoolGet), a few at a time.
   in:  { k: "init", store (the page's tj-* settings), scripts }
        { k: "job", inv (labSel.inv as it stands) }
        { k: "one", id, mode ("bt" | "scan"), it: { t, n }, c (the ticker's candles) }
   out: { k: "done", id, r } | { k: "fail", id, err } */
self.window = self;
const wkNop = () => {},
  wkNode = () => ({ style: {}, dataset: {}, classList: { add: wkNop, remove: wkNop, toggle: wkNop, contains: () => false }, setAttribute: wkNop, appendChild: wkNop, addEventListener: wkNop, removeEventListener: wkNop, querySelector: () => null, querySelectorAll: () => [], remove: wkNop, insertAdjacentHTML: wkNop }),
  wkStore = {};
self.document = Object.assign(wkNode(), { getElementById: () => null, createElement: wkNode, body: wkNode(), head: wkNode(), documentElement: wkNode(), hidden: false, fullscreenElement: null });
self.localStorage = self.sessionStorage = { getItem: k => (k in wkStore ? wkStore[k] : null), setItem: wkNop, removeItem: wkNop };
self.innerWidth = 1200;
self.innerHeight = 800;
self.scrollTo = wkNop;
self.matchMedia = () => ({ matches: false, addEventListener: wkNop });
self.requestAnimationFrame = f => setTimeout(f, 0);
self.onunhandledrejection = e => e.preventDefault && e.preventDefault(); // a page script reaching for the network or the page
let wkInv = null, // the strategy of the Invest run going on (the overfitting test reads with others in between)
  wkErr = null, // the scripts did not load
  wkLine = Promise.resolve(); // one ticker at a time: the Lab's state is global
self.onmessage = e => {
  const m = e.data;
  if (m.k === "init") {
    try {
      Object.assign(wkStore, m.store);
      for (const s of m.scripts) importScripts(s);
      invRender = wkNop; // nothing to draw here
    } catch (err) {
      wkErr = String((err && err.message) || err);
    }
  } else if (m.k === "job") {
    if (wkErr) return;
    (wkInv = m.inv), (labSel.inv = m.inv), (labSel.invNew = true), fxUse("inv");
  } else if (m.k === "fxjob") {
    if (wkErr) return;
    Object.assign(labSel, m.sel), fxUse("fx");
  } else if (m.k === "varjob") {
    if (wkErr) return;
    invFxVarInvs = m.invs;
  } else if (m.k === "varone")
    wkLine = wkLine.then(async () => {
      try {
        if (wkErr) throw new Error(wkErr);
        postMessage({ k: "done", id: m.id, r: await invFxVarOne(m.it, m.c, m.fresh) });
      } catch (err) {
        postMessage({ k: "fail", id: m.id, err: String((err && err.message) || err) });
      }
    });
  else if (m.k === "fxone")
    wkLine = wkLine.then(async () => {
      try {
        if (wkErr) throw new Error(wkErr);
        fxUse("fx");
        postMessage({ k: "done", id: m.id, r: await fxBtWorker(m.mode, m.pair, m.bars) });
      } catch (err) {
        postMessage({ k: "fail", id: m.id, err: String((err && err.message) || err) });
      }
    });
  else if (m.k === "one")
    wkLine = wkLine.then(async () => {
      try {
        if (wkErr) throw new Error(wkErr);
        if (wkInv) (labSel.inv = wkInv), (labSel.invNew = true), fxUse("inv"); // a test may have read with another since
        postMessage({ k: "done", id: m.id, r: await invFxOne(m.mode, m.it, m.c, () => true) });
      } catch (err) {
        postMessage({ k: "fail", id: m.id, err: String((err && err.message) || err) });
      }
    });
};
