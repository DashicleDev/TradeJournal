// What one Screener scan does, shared by the server (index.ts) and the local check (scripts/screener_check.mjs), so a
// local run gives what the server would store. Plain JS: Deno and Node both load it.
const UA = { "User-Agent": "Mozilla/5.0" };

export async function yahoo(ticker, iv) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=0&period2=${Math.floor(Date.now() / 1e3)}&interval=${iv}`;
  const r = await fetch(url, { headers: UA });
  const j = await r.json().catch(() => null);
  const res = j?.chart?.result?.[0];
  if (!r.ok || !res?.timestamp) throw new Error(j?.chart?.error?.description || `no candles for ${ticker}`);
  const q = res.indicators.quote[0];
  return {
    rows: res.timestamp.map((t, i) => ({ t: t * 1e3, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] })).filter(b => [b.o, b.h, b.l, b.c].every(v => v != null)),
    currency: res.meta?.currency || "",
  };
}

// one ticker's row: the periods valid now, per swing mode: { outer: [{ lvl, price, from }], inner: [...] }
export async function scanOne(ticker, PhaseA) {
  const [w, m] = [await yahoo(ticker, "1wk"), await yahoo(ticker, "1mo")];
  const periods = {};
  for (const mode of ["outer", "inner"]) {
    const inner = mode === "inner";
    periods[mode] = [...PhaseA.periods(w.rows, m.rows, { inner, lvls: [] }), ...PhaseA.periods(w.rows, m.rows, { inner, lvls: ["FS", "100"] })]
      .filter(p => p.to === Infinity)
      .map(({ lvl, price, from }) => ({ lvl, price, from }));
  }
  return { close: w.rows[w.rows.length - 1]?.c ?? null, cur: w.currency, periods, err: null };
}

// Ticker lists per market ([{ t, n }]). S&P 500 is the fixed list in js/sp500.js.
// Nasdaq: common and ordinary shares and ADSs; no ETFs, test issues, warrants, units, rights, notes, preferred or SPACs
export async function nasdaq() {
  const txt = await (await fetch("https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt", { headers: UA })).text();
  return txt
    .split(/\r?\n/)
    .slice(1)
    .map(l => l.split("|"))
    .filter(r => r.length >= 8 && r[6] === "N" && r[3] === "N")
    .filter(r => /Common Stock|Ordinary Shares|Common Shares|American Deposit[ao]ry Shares/i.test(r[1]) && !/Warrant|Right|Unit|Preferred|Notes|Debenture|Depositary Shares,? each representing a 1\/|Acquisition (Corp|Company|Inc)/i.test(r[1]))
    .map(r => ({ t: r[0].replace(/\./g, "-"), n: r[1].split(" - ")[0].trim() }));
}
// Euronext: the main markets only (no Growth, Access, Expert, EuroTLX or after hours), with Yahoo's suffix per venue
const EU_SFX = { "Euronext Paris": ".PA", "Euronext Amsterdam": ".AS", "Euronext Brussels": ".BR", "Euronext Lisbon": ".LS", "Euronext Milan": ".MI", "Euronext Dublin": ".IR", "Oslo Børs": ".OL" };
export async function euronext() {
  const form = "args%5Bfe_type%5D=csv&args%5Bfe_layout%5D=ver&args%5Bfe_decimal_separator%5D=.&args%5Bfe_date_format%5D=d%2Fm%2FY";
  const r = await fetch("https://live.euronext.com/en/pd_es/data/stocks/download?mics=dm_all_stock", { method: "POST", headers: { ...UA, "Content-Type": "application/x-www-form-urlencoded" }, body: form });
  return (await r.text())
    .split(/\r?\n/)
    .map(l => l.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.replace(/^"|"$/g, "").trim()))
    .filter(f => f.length > 4 && EU_SFX[f[3].split(",")[0]] && /^[A-Z0-9-]+$/.test(f[2]))
    .map(f => ({ t: f[2] + EU_SFX[f[3].split(",")[0]], n: f[0] }));
}
