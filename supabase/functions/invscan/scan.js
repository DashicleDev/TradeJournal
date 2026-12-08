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

// one ticker's row: the periods valid now, per swing mode, and the market structure now per timeframe:
// { outer: [{ lvl, price, from }], inner: [...], ms: { "12M": 1 | -1 | 0, "6M", "3M", M, W }, msFrom: { "12M": since
// when (ms) or null, ... }, room: { "3M" | M: [since when or null, for 1-12 legs back] }, csEnd: { same shape: the CS candle's end },
// wk: { BM | IHS: [{ from, low, blk }] live now }, wkAll: [...] both kinds, q3: { outer, inner } the 3M BM's periods }
export async function scanOne(ticker, PhaseA) {
  const [w, m] = [await yahoo(ticker, "1wk"), await yahoo(ticker, "1mo")];
  const ms = PhaseA.ms(w.rows, m.rows),
    periods = { ms: PhaseA.msNow(ms), msFrom: Object.fromEntries(Object.entries(ms).map(([tf, s]) => [tf, s.length && s[s.length - 1].to === Infinity ? s[s.length - 1].from : null])) };
  // room now on 3M and M for 1-12 legs back: room[tf][legs - 1] = since when (ms), null = no room
  // and csEnd[tf][legs - 1] = the end of the CS's candle now (null: none), as a weekly pattern's low must come after it
  periods.room = { "3M": [], M: [] };
  periods.csEnd = { "3M": [], M: [] };
  for (let legs = 1; legs <= 12; legs++)
    for (const [tf, r] of Object.entries(PhaseA.room(w.rows, m.rows, legs))) {
      const s = r.spans[r.spans.length - 1];
      periods.room[tf].push(s?.dir === 1 ? s.from : null);
      periods.csEnd[tf].push(r.csAt.at(-1)?.end ?? null);
    }
  // weekly patterns live now: wk[kind] = [{ from, low, blk }], wkAll the same for both kinds together (it has to form
  // at the zone: low at or after the period's start, after the CS with room on; first after the low: blk before it)
  const live = kinds => PhaseA.weekly(w.rows, kinds)
    .filter(s => s.to === Infinity)
    .map(({ from, low, blk }) => ({ from, low, blk }));
  periods.wk = { BM: live(["BM"]), IHS: live(["IHS"]) };
  periods.wkAll = live(["BM", "IHS"]);
  for (const mode of ["outer", "inner"]) {
    const inner = mode === "inner";
    periods[mode] = [...PhaseA.periods(w.rows, m.rows, { inner, lvls: [] }), ...PhaseA.periods(w.rows, m.rows, { inner, lvls: ["FS", "100"] })]
      .filter(p => p.to === Infinity)
      .map(({ lvl, price, from }) => ({ lvl, price, from }));
  }
  // the same for the 3M BM: q3[mode]
  const q = PhaseA.months(m.rows, 3);
  periods.q3 = {};
  for (const mode of ["outer", "inner"]) {
    const o = { inner: mode === "inner", tf: "3M" };
    periods.q3[mode] = [...PhaseA.periodsOn(q, w.rows, { ...o, lvls: [] }), ...PhaseA.periodsOn(q, w.rows, { ...o, lvls: ["FS", "100"] })]
      .filter(p => p.to === Infinity)
      .map(({ lvl, price, from }) => ({ lvl, price, from }));
  }
  return { close: w.rows[w.rows.length - 1]?.c ?? null, cur: w.currency, periods, err: null };
}

// Ticker lists per market ([{ t, n }]).
// S&P 500: the members from Wikipedia's list, in Yahoo's ticker format (BRK.B -> BRK-B)
export async function sp500() {
  const url = "https://en.wikipedia.org/w/api.php?action=parse&page=List_of_S%26P_500_companies&prop=wikitext&format=json&formatversion=2";
  const w = (await fetch(url, { headers: UA }).then(r => r.json())).parse.wikitext;
  // the first table only (the second lists the changes)
  return [...w.slice(0, w.indexOf("|}")).matchAll(/\{\{\w+Symbol\|([A-Z.]+)\}\}[^\n]*\n\|+\s*\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g)].map(m => ({ t: m[1].replace(/\./g, "-"), n: m[2].trim() }));
}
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
// Nasdaq 500: the 500 largest of nasdaq() by market cap, from Nasdaq's own screener
export async function nasdaq500() {
  const [all, j] = await Promise.all([nasdaq(), fetch("https://api.nasdaq.com/api/screener/stocks?tableonly=true&exchange=nasdaq&download=true", { headers: UA }).then(r => r.json())]);
  const cap = new Map(j.data.rows.map(r => [r.symbol.replace(/[./]/g, "-"), +String(r.marketCap).replace(/,/g, "") || 0]));
  return all.filter(r => cap.get(r.t) > 0).sort((a, b) => cap.get(b.t) - cap.get(a.t)).slice(0, 500);
}
// NYSE: ordinary shares and ADSs listed there; no ETFs, test issues, preferred, warrants, rights, units, notes, SPACs or
// closed-end funds (its listing names them less tidily than Nasdaq's, so this drops what is not a share)
const NYSE_NOT = /Warrant|Rights?\b|Units?\b|Preferred|Preference|Pfd|Notes|Debenture|Bonds?\b|%|Acquisition (Corp|Company|Inc)|Depositary Sh\w* (\w+ )*(repr\w+|repstg) (a )?1\/|Fund|Municipal|Income Trust|Term Trust|Credit Allocation|Tax-Managed/i;
export async function nyse() {
  const txt = await (await fetch("https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt", { headers: UA })).text();
  return txt
    .split(/\r?\n/)
    .slice(1)
    .map(l => l.split("|"))
    .filter(r => r.length >= 8 && r[2] === "N" && r[4] === "N" && r[6] === "N")
    .filter(r => !/\$|\.(W|WS|R|U)$/.test(r[0]) && !NYSE_NOT.test(r[1]))
    .map(r => ({ t: r[0].replace(/\./g, "-"), n: r[1].split(/ (Common|Ordinary|Class [A-Z]|American Deposit)/i)[0].trim() }));
}
// NYSE 500: the 500 largest of nyse() by market cap, from Nasdaq's screener
export async function nyse500() {
  const [all, j] = await Promise.all([nyse(), fetch("https://api.nasdaq.com/api/screener/stocks?tableonly=true&exchange=nyse&download=true", { headers: UA }).then(r => r.json())]);
  const cap = new Map(j.data.rows.map(r => [r.symbol.trim().replace(/[./^]/g, "-"), +String(r.marketCap).replace(/,/g, "") || 0]));
  return all.filter(r => cap.get(r.t) > 0).sort((a, b) => cap.get(b.t) - cap.get(a.t)).slice(0, 500);
}
// Euronext 100: the index members from Wikipedia's list (its tickers are Yahoo's), kept only where euronext() has them
export async function eu100() {
  const url = "https://en.wikipedia.org/w/api.php?action=parse&page=Euronext_100&prop=wikitext&format=json&formatversion=2";
  const [all, j] = await Promise.all([euronext(), fetch(url, { headers: UA }).then(r => r.json())]);
  const name = new Map(all.map(r => [r.t, r.n]));
  return [...new Set([...j.parse.wikitext.matchAll(/^\|\s*([A-Z0-9-]+\.[A-Z]{2})\s*\|\|/gm)].map(m => m[1]))].filter(t => name.has(t)).map(t => ({ t, n: name.get(t) }));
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
