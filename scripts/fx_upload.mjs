// Send the forex candles of scripts/fx_fetch.py (dev/fx/<PAIR>_H1.json) to live, through the fxcandles function's
// "import" action: per pair the weekly, daily and 4H candles built from the 1H ones (Backtest.resample: days close at
// 17:00 New York, weeks open Sunday 17:00 New York), and the 1H ones themselves.
//   node scripts/fx_upload.mjs                 every pair that has a file
//   node scripts/fx_upload.mjs EURUSD GBPJPY
// The key is the one in inv_scan_cfg, kept in dev/scan.key (git-ignored), as for scripts/screener_upload.mjs.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";

const Backtest = createRequire(import.meta.url)("../js/backtest.js");
const root = new URL("..", import.meta.url),
  dir = new URL("dev/fx/", root),
  URL_FN = "https://hmkikstwphyiwxtjlejt.supabase.co/functions/v1/fxcandles",
  PIECE = 20000; // rows a request: the 1H file goes in pieces
const key = readFileSync(new URL("dev/scan.key", root), "utf8").trim();
const named = process.argv.slice(2).map(a => a.toUpperCase()),
  pairs = named.length ? named : readdirSync(dir).filter(f => /^[A-Z]{6}_H1\.json$/.test(f)).map(f => f.slice(0, 6));

// rows of a timeframe built from the 1H rows; the first candle is left out (the data starts inside it)
const build = (h1, tf) => (tf === "H1" ? h1 : Backtest.resample(h1, tf).bars.slice(1).map(b => [b.t, b.o, b.h, b.l, b.c]));

async function send(symbol, period, rows) {
  let stored = 0;
  for (let i = 0; i < rows.length || !i; i += PIECE) {
    const r = await fetch(URL_FN, { method: "POST", headers: { "Content-Type": "application/json", "x-scan-key": key }, body: JSON.stringify({ action: "import", symbol, period, rows: rows.slice(i, i + PIECE), append: i > 0 }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${symbol} ${period}: ${r.status} ${j.error || ""}`);
    stored = j.stored;
  }
  return stored;
}

for (const p of pairs) {
  const h1 = JSON.parse(readFileSync(new URL(`${p}_H1.json`, dir), "utf8"));
  const n = [];
  for (const tf of ["W1", "D1", "H4", "H1"]) n.push(`${tf} ${await send(p, tf, build(h1, tf))}`);
  console.log(`${p}: ${n.join(", ")}`);
}
