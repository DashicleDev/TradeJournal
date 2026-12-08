// Forex candles for the Lab older than the broker's own (user, 2026-12-08: these in front, the ctrader function's
// candles from where its history starts). They come from FXCM's public candle files, and from Dukascopy's public feed
// for the pairs and days FXCM lacks, downloaded on a PC (scripts/fx_fetch.py) and sent in by scripts/fx_upload.mjs;
// this function only stores and serves them. Kept in the lab-candles bucket (old/<PAIR>/<PERIOD>.json.gz) like the
// stocks function's files: prices rounded to 7 significant digits, times in seconds, gzipped. Days close at 17:00
// New York, weeks open Sunday 17:00 New York (the upload builds them so). It checks its callers itself (no JWT check).
// Actions:
//   bars   { symbol: "EURUSD", period: "W1" | "D1" | "H4" | "H1", from, to (ms) }   signed-in, approved users
//          -> { rows: [[t (ms), o, h, l, c], ...] with from <= t < to, upto (ms: the last candle), more: false }
//   stamp  { symbol }   signed-in, approved users
//          -> { W1, D1, H4, H1: when that file was last stored (ms) }: a browser keeps the candles for good and asks
//             for them again only when this changed
//   import { symbol, period, rows: [[t (ms), o, h, l, c], ...], append }             the key in inv_scan_cfg (x-scan-key)
//          -> { stored }: replaces the file, or with append adds the rows after its last candle (a big file in pieces)
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BUCKET = "lab-candles";
const PERIODS = ["W1", "D1", "H4", "H1"];
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-scan-key",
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
const r7 = (v: number) => +(+v).toPrecision(7);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const symbol = String(body.symbol ?? "").trim().toUpperCase();
    const period = String(body.period ?? "");
    if (!/^[A-Z]{6}$/.test(symbol)) return json({ error: "not a pair" }, 400);
    if (body.action !== "stamp" && !PERIODS.includes(period)) return json({ error: "period must be W1, D1, H4 or H1" }, 400);
    const path = `old/${symbol}/${period}.json.gz`;

    if (body.action === "import") {
      const { data: cfg } = await admin.from("inv_scan_cfg").select("key").single();
      if (!cfg?.key || req.headers.get("x-scan-key") !== cfg.key) return json({ error: "no" }, 401);
      const rows = (Array.isArray(body.rows) ? body.rows : [])
        .filter((x: unknown) => Array.isArray(x) && x.length >= 5 && x.slice(0, 5).every((v) => Number.isFinite(v)))
        .map(([t, o, h, l, c]: number[]) => [Math.round(t / 1e3), r7(o), r7(h), r7(l), r7(c)]);
      const old: number[][] = body.append ? ((await cacheGet(path))?.rows ?? []) : [];
      const last = old.length ? old[old.length - 1][0] : -Infinity;
      const all = old.concat(rows.filter((x: number[]) => x[0] > last));
      await cachePut(path, { rows: all, stored: Date.now() });
      return json({ stored: all.length });
    }

    if (body.action !== "bars" && body.action !== "stamp") return json({ error: "unknown action" }, 400);
    const { data: u } = await admin.auth.getUser((req.headers.get("Authorization") ?? "").replace("Bearer ", ""));
    const uid = u.user?.id;
    if (!uid) return json({ error: "not signed in" }, 401);
    const [{ data: m }, { data: ad }] = await Promise.all([
      admin.from("app_members").select("role").eq("user_id", uid).maybeSingle(),
      admin.from("app_admins").select("user_id").eq("user_id", uid).maybeSingle(),
    ]);
    if (!ad && (!m || m.role === "pending")) return json({ error: "account not approved yet" }, 403);
    if (body.action === "stamp") {
      const { data: files } = await admin.storage.from(BUCKET).list(`old/${symbol}`);
      return json(Object.fromEntries((files ?? []).map((f) => [f.name.replace(".json.gz", ""), Date.parse(f.updated_at ?? "") || 0])));
    }
    const k = await cacheGet(path);
    if (!k) return json({ error: `no ${period} candles for ${symbol} yet` }, 404);
    const from = +body.from || 0,
      to = +body.to || Infinity;
    const all = k.rows as number[][];
    const rows = all.map(([t, ...p]) => [t * 1e3, ...p]).filter((x) => x[0] >= from && x[0] < to);
    return json({ rows, upto: all.length ? all[all.length - 1][0] * 1e3 : 0, more: false });
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
