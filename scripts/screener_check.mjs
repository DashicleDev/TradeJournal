// Run the Screener scan locally with the current code (js/phasea.js), straight from Yahoo, no Supabase. Writes
// dev/scan.json (git-ignored), which the journal's Screener reads instead of the live scan when it runs on localhost,
// and prints what changed since the last local run. Test a rule change here; deploy invscan and rescan once it's right.
//   node scripts/screener_check.mjs                 S&P 500
//   node scripts/screener_check.mjs SP500 NYSE500 NYSE NQ500 NASDAQ EU100 EURONEXT
//   node scripts/screener_check.mjs AAPL MSFT ASML.AS
// Tickers given by name keep their market from the last run or the S&P 500 list; else market "TEST", which the local
// Screener always shows.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { scanOne, sp500, nyse, nyse500, nasdaq, nasdaq500, eu100, euronext } from "../supabase/functions/invscan/scan.js";

const root = new URL("..", import.meta.url),
  PhaseA = createRequire(import.meta.url)("../js/phasea.js"),
  out = new URL("dev/scan.json", root),
  AT_ONCE = 8;

const MARKETS = {
  SP500: sp500,
  NYSE500: nyse500,
  NYSE: nyse,
  NQ500: nasdaq500,
  NASDAQ: nasdaq,
  EU100: eu100,
  EURONEXT: euronext,
};
const args = process.argv.slice(2),
  mkts = args.filter(a => MARKETS[a.toUpperCase()]).map(a => a.toUpperCase()),
  named = args.filter(a => !MARKETS[a.toUpperCase()]).map(a => a.toUpperCase());
if (!args.length) mkts.push("SP500");

// the previous local run, by ticker
const prev = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : [],
  rows = new Map(prev.map(r => [r.ticker, r]));

// the tickers to scan, with their markets (a ticker in two lists gets both)
const todo = new Map();
for (const m of mkts) {
  const list = await MARKETS[m]();
  console.log(`${m}: ${list.length} tickers`);
  for (const { t, n } of list) {
    const r = todo.get(t) || { ticker: t, name: n, markets: [] };
    r.markets.push(m);
    todo.set(t, r);
  }
}
const sp = new Map((await MARKETS.SP500()).map(({ t, n }) => [t, n]));
for (const t of named)
  if (!todo.has(t)) todo.set(t, { ticker: t, name: rows.get(t)?.name || sp.get(t) || t, markets: rows.get(t)?.markets || (sp.has(t) ? ["SP500"] : ["TEST"]) });

// a ticker's markets: the ones it's in now, plus its markets from the last run that weren't scanned this time
const keep = (old, base) => [...new Set([...base.markets, ...(old?.markets || []).filter(m => MARKETS[m] && !mkts.includes(m))])];

// what a row shows in the Screener, per swing mode: its valid levels, oldest first
const sig = r => (r?.periods ? ["outer", "inner"].map(m => `${m} ${(r.periods[m] || []).map(p => p.lvl).sort().join("+") || "-"}`).join(", ") : r?.err ? `error` : "-");

const list = [...todo.values()],
  t0 = Date.now(),
  changed = [];
let k = 0,
  done = 0,
  errs = 0;
const worker = async () => {
  while (k < list.length) {
    const base = list[k++];
    let row;
    try {
      row = await scanOne(base.ticker, PhaseA);
    } catch (e) {
      row = { err: String(e?.message ?? e), periods: null, close: null, cur: "" };
      errs++;
    }
    const old = rows.get(base.ticker),
      next = { ...base, ...row, markets: keep(old, base), scanned_at: new Date().toISOString() };
    if (old && sig(old) !== sig(next)) changed.push(`${base.ticker}: ${sig(old)}  ->  ${sig(next)}`);
    rows.set(base.ticker, next);
    if (++done % 100 === 0) process.stdout.write(`  ${done}/${list.length}\n`);
  }
};
await Promise.all(Array.from({ length: AT_ONCE }, worker));
// a ticker that left a scanned market loses that mark, and goes when it has none left
for (const [t, r] of rows) {
  if (todo.has(t)) continue;
  r.markets = r.markets.filter(m => !mkts.includes(m));
  if (!r.markets.length) rows.delete(t);
}

mkdirSync(new URL("dev/", root), { recursive: true });
writeFileSync(out, JSON.stringify([...rows.values()].sort((a, b) => (a.ticker < b.ticker ? -1 : 1))));
console.log(`\n${list.length} scanned in ${Math.round((Date.now() - t0) / 1000)} s (${errs} errors) -> dev/scan.json`);
console.log(changed.length ? `Changed since the last local run (${changed.length}):\n  ${changed.join("\n  ")}` : prev.length ? "Nothing changed since the last local run." : "First local run: nothing to compare.");
