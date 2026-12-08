// Upload the local Screener scan (dev/scan.json, from scripts/screener_check.mjs) to the live one (inv_scan), through the
// invscan function's "import" action, so a push needs no server rescan. Run the full local scan first:
//   node scripts/screener_check.mjs SP500 NYSE500 NYSE NQ500 NASDAQ EU100 EURONEXT
//   node scripts/screener_upload.mjs
// The key is the one in inv_scan_cfg, kept in dev/scan.key (git-ignored). Only tickers already in inv_scan change
// (the server keeps the market lists); "TEST" rows and failed ones (live keeps its last good scan) are skipped.
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url),
  URL_FN = "https://hmkikstwphyiwxtjlejt.supabase.co/functions/v1/invscan",
  BATCH = 250;
const key = readFileSync(new URL("dev/scan.key", root), "utf8").trim(),
  rows = JSON.parse(readFileSync(new URL("dev/scan.json", root), "utf8"))
    .filter(r => r.scanned_at && !r.err && !r.markets.every(m => m === "TEST"))
    .map(({ ticker, close, cur, periods, err }) => ({ ticker, close, cur, periods, err }));

let done = 0,
  bad = 0;
for (let i = 0; i < rows.length; i += BATCH) {
  const r = await fetch(URL_FN, { method: "POST", headers: { "Content-Type": "application/json", "x-scan-key": key }, body: JSON.stringify({ action: "import", rows: rows.slice(i, i + BATCH) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`batch ${i / BATCH + 1}: ${r.status} ${j.error || ""}`);
  done += j.imported;
  bad += j.bad;
  process.stdout.write(`\r  ${Math.min(i + BATCH, rows.length)}/${rows.length}`);
}
console.log(`\nUploaded ${done} rows${bad ? `, ${bad} failed` : ""}.`);
