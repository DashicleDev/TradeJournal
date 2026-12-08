// Upload the Backtest's candles (dev/candles/, from scripts/candles_fetch.mjs) to the live journal, through the stocks
// function's "import" action: one gzipped file a ticker (bt/<TICKER>.json.gz in the lab-candles bucket) and the list.
//   node scripts/candles_fetch.mjs SP500 NYSE500 NYSE NQ500 NASDAQ EU100 EURONEXT
//   node scripts/candles_upload.mjs              every ticker of dev/candles/index.json
//   node scripts/candles_upload.mjs SP500        only that market's tickers (the list is still the whole one)
//   node scripts/candles_upload.mjs AAPL MSFT    only those tickers
// Stored small: times in seconds, prices rounded to 7 significant digits. The key is the one in inv_scan_cfg, kept in
// dev/scan.key (git-ignored).
// A ticker's file holds its history only: the candles before this year, which do not change (but for a split). This
// year's candles of every ticker are in one small file (bt/RECENT.ALL.json.gz: { TICKER: [wk, mo] }). The list carries
// a fingerprint of each history, so a browser keeps a history for good and fetches only the small file after an
// upload; and only histories that changed since the last upload (dev/candles/uploaded.json) are sent.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";

const root = new URL("..", import.meta.url),
  dir = new URL("dev/candles/", root),
  URL_FN = "https://hmkikstwphyiwxtjlejt.supabase.co/functions/v1/stocks",
  BATCH = 40;
const key = readFileSync(new URL("dev/scan.key", root), "utf8").trim(),
  index = JSON.parse(readFileSync(new URL("index.json", dir), "utf8")).filter(r => !r.markets.every(m => m === "TEST")),
  only = process.argv.slice(2).map(a => a.toUpperCase()),
  list = index.filter(r => !only.length || r.markets.some(m => only.includes(m)));
const r7 = v => +v.toPrecision(7),
  small = k => k.map(([t, ...p]) => [t / 1e3, ...p.map(r7)]),
  gz = o => gzipSync(typeof o === "string" ? o : JSON.stringify(o), { level: 9 }).toString("base64"),
  CUT = Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1e3, // history: before this year
  sentFile = new URL("uploaded.json", dir),
  sent = existsSync(sentFile) ? JSON.parse(readFileSync(sentFile, "utf8")) : {},
  recent = {},
  marks = {};
// a ticker's history as it is stored, with its fingerprint; this year's candles go to `recent`
const hist = t => {
  const f = new URL(encodeURIComponent(t) + ".json", dir);
  if (!existsSync(f)) return null;
  const j = JSON.parse(readFileSync(f, "utf8")),
    wk = small(j.wk),
    mo = small(j.mo),
    old = k => k.filter(r => r[0] < CUT),
    body = JSON.stringify({ name: j.name, cur: j.cur, wk: old(wk), mo: old(mo) });
  recent[t] = [wk.filter(r => r[0] >= CUT), mo.filter(r => r[0] >= CUT)];
  marks[t] = createHash("sha1").update(body).digest("hex").slice(0, 10);
  return body;
};
const post = async body => {
  const r = await fetch(URL_FN, { method: "POST", headers: { "Content-Type": "application/json", "x-scan-key": key }, body: JSON.stringify({ action: "import", ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${r.status} ${j.error || ""}`);
  return j;
};

let done = 0,
  bytes = 0;
// a batch of tickers (the histories that changed); -> the ones the bucket refused
const send = async ts => {
  const files = [];
  for (const t of ts) {
    const body = hist(t);
    if (!body || sent[t] === marks[t]) continue;
    files.push({ t, gz: gz(body) });
    bytes += files[files.length - 1].gz.length * 0.75;
  }
  if (!files.length) return [];
  const j = await post({ files });
  done += j.stored;
  for (const f of files) if (!j.bad.includes(f.t)) sent[f.t] = marks[f.t];
  return j.bad;
};
let bad = [];
const names = [...(only.length && !list.length ? only : list.map(r => r.t))]; // tickers can be named too
for (let i = 0; i < names.length; i += BATCH) {
  bad.push(...(await send(names.slice(i, i + BATCH))));
  process.stdout.write(`
  ${Math.min(i + BATCH, names.length)}/${names.length}`);
}
// the ones refused (too many at once) go again, a few at a time
for (let round = 0; round < 3 && bad.length; round++) {
  const again = bad;
  bad = [];
  for (let i = 0; i < again.length; i += 8) bad.push(...(await send(again.slice(i, i + 8))));
}
writeFileSync(sentFile, JSON.stringify(sent));
// the small file and the list: of every ticker, also the ones not sent this time
for (const { t } of index) if (!marks[t]) hist(t);
const rz = gz(recent);
const last = await post({ files: [{ t: "RECENT.ALL", gz: rz }], index: gz({ at: Date.now(), list: index.filter(r => sent[r.t]).map(r => ({ ...r, h: sent[r.t] })) }) });
if (last.bad.length) throw new Error("the list or this year's candles were refused: " + last.bad.join(" "));
console.log(`
Uploaded ${done} histories (${(bytes / 1e6).toFixed(1)} MB) and this year's candles (${((rz.length * 0.75) / 1e6).toFixed(1)} MB)${bad.length ? `; failed: ${bad.join(" ")}` : ""}.`);
