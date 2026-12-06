// Weekly Screener scan for the Invest Lab (user, 2026-12-06). pg_cron calls this every 10 s while a ticker is due; each call
// takes the BATCH tickers in inv_scan not scanned in the last 20 hours, fetches their weekly and monthly candles from
// Yahoo (incoming traffic, free) and stores the periods valid now (PhaseA.periods, the browser's code via engine.js).
// The Screener reads only inv_scan, so a scan costs no outgoing traffic. No user JWT: the caller sends the key kept in
// inv_scan_cfg (readable by the service role and the cron job only).
// engine.js is generated: node scripts/build_invscan.mjs. scan.js is shared with scripts/screener_check.mjs.
import { createClient } from "npm:@supabase/supabase-js@2";
import { PhaseA } from "./engine.js";
import { euronext, nasdaq, scanOne } from "./scan.js";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BATCH = 25,
  AT_ONCE = 5, // Yahoo requests at a time
  STALE = 20 * 3600e3;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

async function markets() {
  const out: Record<string, number | string> = {};
  for (const [m, get, min] of [["NASDAQ", nasdaq, 1000], ["EURONEXT", euronext, 300]] as const) {
    try {
      const list = await get();
      if (list.length < min) throw new Error(`only ${list.length} tickers`);
      const { data, error } = await admin.rpc("inv_set_market", { m, list });
      if (error) throw error;
      out[m] = data;
    } catch (e) {
      out[m] = String((e as Error).message ?? e);
    }
  }
  return out;
}

Deno.serve(async (req) => {
  try {
    const { data: cfg } = await admin.from("inv_scan_cfg").select("key").single();
    if (!cfg?.key || req.headers.get("x-scan-key") !== cfg.key) return json({ error: "no" }, 401);
    if ((await req.json().catch(() => ({}))).action === "markets") return json(await markets());
    const { data: todo, error } = await admin
      .from("inv_scan")
      .select("ticker")
      .or(`scanned_at.is.null,scanned_at.lt.${new Date(Date.now() - STALE).toISOString()}`)
      .order("scanned_at", { ascending: true, nullsFirst: true })
      .limit(BATCH);
    if (error) throw error;
    let k = 0;
    const worker = async () => {
      while (k < todo.length) {
        const { ticker } = todo[k++];
        let row;
        try {
          row = await scanOne(ticker, PhaseA);
        } catch (e) {
          row = { err: String((e as Error).message ?? e) }; // kept until the next week's scan
        }
        await admin.from("inv_scan").update({ ...row, scanned_at: new Date().toISOString() }).eq("ticker", ticker);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    return json({ scanned: todo.length });
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
