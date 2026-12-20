// Stock candles for the Invest Lab: weekly and monthly OHLC from Yahoo's chart API, cached in the lab-candles bucket
// (stocks/<TICKER>/<iv>.json.gz) and fetched again at most every 12 hours. Signed-in, approved users only.
// Stored small (about 48 KB a ticker, so even thousands fit the free plan): prices rounded to 7 significant digits,
// times in seconds, gzipped. The reply is plain JSON with times in ms.
// Action: bars { ticker, iv: "1wk" | "1mo" } -> { rows: [[t, o, h, l, c], ...], fetched }
// Yahoo's range=max thins the data to 3-month candles, so the request asks for period1=0 .. now.
// Action: import { files: [{ t, gz }], index? } with the scan key (scripts/candles_upload.mjs): the Backtest's candles
// from dev/candles/, one gzipped file a ticker (bt/<TICKER>.json.gz, gz = base64) and the list (bt/index.json.gz).
// The journal reads those straight from the bucket (storage policy: approved users read bt/).
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BUCKET = "lab-candles";
const FRESH = 12 * 3600e3;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function cacheGet(path: string) {
  const { data, error } = await admin.storage.from(BUCKET).download(path);
  if (error || !data) return null;
  return JSON.parse(await new Response(data.stream().pipeThrough(new DecompressionStream("gzip"))).text());
}
async function cachePut(path: string, k: unknown) {
  const gz = await new Response(new Blob([JSON.stringify(k)]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
  const { error } = await admin.storage.from(BUCKET).upload(path, gz, { upsert: true, contentType: "application/gzip" });
  if (error) throw new Error("could not store candles");
}
const r7 = (v: number) => +v.toPrecision(7);

async function yahoo(ticker: string, iv: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=0&period2=${Math.floor(Date.now() / 1e3)}&interval=${iv}`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  const j = await r.json().catch(() => null);
  const res = j?.chart?.result?.[0];
  if (!r.ok || !res?.timestamp) throw new Error(j?.chart?.error?.description || `no candles for ${ticker}`);
  const q = res.indicators.quote[0];
  const rows = (res.timestamp as number[])
    .map((t, i) => [t, q.open[i], q.high[i], q.low[i], q.close[i]])
    .filter((x) => x.every((v) => v != null))
    .map(([t, ...p]) => [t, ...p.map(r7)]);
  return { rows, name: res.meta?.longName || res.meta?.shortName || ticker, currency: res.meta?.currency || "" };
}

// Action: quote { items: [{ t, cur }] } -> { quotes: { "<t>|<cur>": { p, prev, cur, at, sym } | null } }
// Yahoo's last price for the journal's open positions (can run 15 minutes behind), kept a minute in memory. A journal
// ticker has no exchange suffix (VGP, not VGP.BR): when the plain one has no price in the trade's currency, the
// Screener's list (inv_scan) names the listings to try.
type Quote = { p: number; prev: number | null; cur: string; at: number; sym: string };
const qCache = new Map<string, { at: number; q: Quote | null }>();
async function quote(sym: string) {
  const c = qCache.get(sym);
  if (c && Date.now() - c.at < 55e3) return c.q;
  let q: Quote | null = null;
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1d`, { headers: { "User-Agent": "Mozilla/5.0" } });
    const m = (await r.json())?.chart?.result?.[0]?.meta;
    if (m?.regularMarketPrice != null) q = { p: m.regularMarketPrice, prev: m.chartPreviousClose ?? null, cur: m.currency || "", at: (m.regularMarketTime || 0) * 1e3, sym };
  } catch { /* no price */ }
  qCache.set(sym, { at: Date.now(), q });
  return q;
}
async function quoteFor(t: string, cur: string) {
  const ok = (q: Quote | null) => q && (!cur || q.cur === cur);
  const q = await quote(t);
  if (ok(q)) return q;
  if (t.includes(".")) return null;
  const { data } = await admin.from("inv_scan").select("ticker").like("ticker", `${t}.%`).limit(8);
  for (const r of data || []) {
    const x = await quote(r.ticker);
    if (ok(x)) return x;
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const key = req.headers.get("x-scan-key");
    if (key) {
      const { data: cfg } = await admin.from("inv_scan_cfg").select("key").single();
      if (!cfg?.key || key !== cfg.key) return json({ error: "no" }, 401);
      const body = await req.json();
      if (body.action !== "import") return json({ error: "unknown action" }, 400);
      const files = [...(body.files || []), ...(body.index ? [{ t: "index", gz: body.index }] : [])] as { t: string; gz: string }[];
      if (files.some((f) => !/^[A-Z0-9.\-^=]{1,15}$|^index$/.test(f.t) || typeof f.gz !== "string")) return json({ error: "bad file" }, 400);
      const bad = (
        await Promise.all(
          files.map(async (f) => {
            const bytes = Uint8Array.from(atob(f.gz), (c) => c.charCodeAt(0));
            // no browser caching: a replaced file (the list above all) has to be seen at once; the journal keeps its own copy
            const { error } = await admin.storage.from(BUCKET).upload(`bt/${f.t}.json.gz`, bytes, { upsert: true, contentType: "application/gzip", cacheControl: "0" });
            return error ? f.t : null;
          }),
        )
      ).filter(Boolean);
      return json({ stored: files.length - bad.length, bad });
    }
    const { data: u } = await admin.auth.getUser((req.headers.get("Authorization") ?? "").replace("Bearer ", ""));
    const uid = u.user?.id;
    if (!uid) return json({ error: "not signed in" }, 401);
    const [{ data: m }, { data: ad }] = await Promise.all([
      admin.from("app_members").select("role").eq("user_id", uid).maybeSingle(),
      admin.from("app_admins").select("user_id").eq("user_id", uid).maybeSingle(),
    ]);
    if (!ad && (!m || m.role === "pending")) return json({ error: "account not approved yet" }, 403);
    const body = await req.json();
    if (body.action === "quote") {
      const items = (Array.isArray(body.items) ? body.items : [])
        .slice(0, 60)
        .map((x: { t?: unknown; cur?: unknown }) => ({ t: String(x?.t ?? "").trim().toUpperCase(), cur: String(x?.cur ?? "").trim() }))
        .filter((x: { t: string; cur: string }) => /^[A-Z0-9.\-^=]{1,15}$/.test(x.t) && /^[A-Za-z]{0,4}$/.test(x.cur));
      const quotes: Record<string, Quote | null> = {};
      await Promise.all(items.map(async (x: { t: string; cur: string }) => (quotes[`${x.t}|${x.cur}`] = await quoteFor(x.t, x.cur))));
      return json({ quotes });
    }
    if (body.action !== "bars") return json({ error: "unknown action" }, 400);
    const ticker = String(body.ticker ?? "").trim().toUpperCase();
    const iv = String(body.iv ?? "");
    if (!/^[A-Z0-9.\-^=]{1,15}$/.test(ticker)) return json({ error: "not a ticker" }, 400);
    if (iv !== "1wk" && iv !== "1mo") return json({ error: "interval must be 1wk or 1mo" }, 400);
    const path = `stocks/${ticker}/${iv}.json.gz`;
    let k = await cacheGet(path);
    if (!k || Date.now() - k.fetched > FRESH) {
      k = { ...(await yahoo(ticker, iv)), fetched: Date.now() };
      await cachePut(path, k);
    }
    return json({ ...k, rows: k.rows.map(([t, ...p]: number[]) => [t * 1e3, ...p]) });
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
