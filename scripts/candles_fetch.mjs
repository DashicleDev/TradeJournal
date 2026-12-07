// Download weekly and monthly candles for the Invest Lab's Backtest, straight from Yahoo, into dev/candles/ (git-ignored):
// one file per ticker ({ name, cur, wk, mo }, rows [t, o, h, l, c]) and index.json ([{ t, n, markets }]). The journal's
// Backtest tab reads them when it runs on localhost.
//   node scripts/candles_fetch.mjs                 S&P 500
//   node scripts/candles_fetch.mjs SP500 NQ500 NASDAQ EU100 EURONEXT
//   node scripts/candles_fetch.mjs AAPL MSFT ASML.AS
// Tickers already in the index stay there; the ones named (or in the markets named) are downloaded again.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { yahoo, nasdaq, nasdaq500, eu100, euronext } from "../supabase/functions/invscan/scan.js";

const root = new URL("..", import.meta.url),
  dir = new URL("dev/candles/", root),
  idxFile = new URL("index.json", dir),
  AT_ONCE = 8;
const sp500 = () => new Function(`${readFileSync(new URL("js/sp500.js", root), "utf8")}; return SP500;`)().map(([t, n]) => ({ t, n }));
const MARKETS = { SP500: async () => sp500(), NQ500: nasdaq500, NASDAQ: nasdaq, EU100: eu100, EURONEXT: euronext };

const args = process.argv.slice(2).map(a => a.toUpperCase()),
  mkts = args.filter(a => MARKETS[a]),
  named = args.filter(a => !MARKETS[a]);
if (!args.length) mkts.push("SP500");

mkdirSync(dir, { recursive: true });
const index = new Map((existsSync(idxFile) ? JSON.parse(readFileSync(idxFile, "utf8")) : []).map(r => [r.t, r]));
const todo = new Map();
for (const m of mkts) {
  const list = await MARKETS[m]();
  console.log(`${m}: ${list.length} tickers`);
  for (const { t, n } of list) {
    const r = todo.get(t) || { t, n, markets: [] };
    r.markets.push(m);
    todo.set(t, r);
  }
}
const sp = new Map(sp500().map(({ t, n }) => [t, n]));
for (const t of named) if (!todo.has(t)) todo.set(t, { t, n: index.get(t)?.n || sp.get(t) || t, markets: index.get(t)?.markets || (sp.has(t) ? ["SP500"] : ["TEST"]) });

const list = [...todo.values()],
  t0 = Date.now(),
  errs = [];
let k = 0,
  done = 0;
const rows = r => r.rows.map(b => [b.t, b.o, b.h, b.l, b.c]);
const worker = async () => {
  while (k < list.length) {
    const it = list[k++];
    try {
      const w = await yahoo(it.t, "1wk"),
        m = await yahoo(it.t, "1mo");
      writeFileSync(new URL(`${encodeURIComponent(it.t)}.json`, dir), JSON.stringify({ name: it.n, cur: w.currency, wk: rows(w), mo: rows(m) }));
      const old = index.get(it.t)?.markets || []; // its markets from before that weren't fetched this time stay
      index.set(it.t, { ...it, markets: [...new Set([...it.markets, ...old.filter(m => MARKETS[m] && !mkts.includes(m))])] });
    } catch (e) {
      errs.push(`${it.t}: ${e?.message ?? e}`);
    }
    if (++done % 100 === 0) console.log(`  ${done}/${list.length}`);
  }
};
await Promise.all(Array.from({ length: AT_ONCE }, worker));
writeFileSync(idxFile, JSON.stringify([...index.values()].sort((a, b) => (a.t < b.t ? -1 : 1))));
console.log(`\n${list.length - errs.length} downloaded in ${Math.round((Date.now() - t0) / 1000)} s -> dev/candles/ (${index.size} in the index)`);
if (errs.length) console.log(`Failed (${errs.length}):\n  ${errs.join("\n  ")}`);
