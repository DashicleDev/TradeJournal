// Weekly Screener scan for the Invest Lab (user, 2026-12-06). pg_cron calls this every minute on Saturdays; each call
// takes the BATCH tickers in inv_scan not scanned in the last 20 hours, fetches their weekly and monthly candles from
// Yahoo (incoming traffic, free) and stores the periods valid now (PhaseA.periods, the browser's code via engine.js).
// The Screener reads only inv_scan, so a scan costs no outgoing traffic. No user JWT: the caller sends the key kept in
// inv_scan_cfg (readable by the service role and the cron job only).
// engine.js is generated: node scripts/build_invscan.mjs
import { createClient } from "npm:@supabase/supabase-js@2";
import { PhaseA } from "./engine.js";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BATCH = 25,
  AT_ONCE = 5, // Yahoo requests at a time
  STALE = 20 * 3600e3;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

async function yahoo(ticker: string, iv: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=0&period2=${Math.floor(Date.now() / 1e3)}&interval=${iv}`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  const j = await r.json().catch(() => null);
  const res = j?.chart?.result?.[0];
  if (!r.ok || !res?.timestamp) throw new Error(j?.chart?.error?.description || `no candles for ${ticker}`);
  const q = res.indicators.quote[0];
  return {
    rows: (res.timestamp as number[]).map((t, i) => ({ t: t * 1e3, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] })).filter((b) => [b.o, b.h, b.l, b.c].every((v) => v != null)),
    currency: res.meta?.currency || "",
  };
}

// Ticker lists per market (body { action: "markets" }, Saturdays at 00:00 before the scan). S&P 500 stays the fixed list
// from js/sp500.js. A list that comes back too short is not applied, so a bad download can't empty a market.
const UA = { "User-Agent": "Mozilla/5.0" };
// Nasdaq: common and ordinary shares and ADSs; no ETFs, test issues, warrants, units, rights, notes, preferred or SPACs
async function nasdaq() {
  const txt = await (await fetch("https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt", { headers: UA })).text();
  return txt
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split("|"))
    .filter((r) => r.length >= 8 && r[6] === "N" && r[3] === "N")
    .filter((r) => /Common Stock|Ordinary Shares|Common Shares|American Deposit[ao]ry Shares/i.test(r[1]) && !/Warrant|Right|Unit|Preferred|Notes|Debenture|Depositary Shares,? each representing a 1\/|Acquisition (Corp|Company|Inc)/i.test(r[1]))
    .map((r) => ({ t: r[0].replace(/\./g, "-"), n: r[1].split(" - ")[0].trim() }));
}
// Euronext: the main markets only (no Growth, Access, Expert, EuroTLX or after hours), with Yahoo's suffix per venue
const EU_SFX: Record<string, string> = { "Euronext Paris": ".PA", "Euronext Amsterdam": ".AS", "Euronext Brussels": ".BR", "Euronext Lisbon": ".LS", "Euronext Milan": ".MI", "Euronext Dublin": ".IR", "Oslo Børs": ".OL" };
async function euronext() {
  const form = "args%5Bfe_type%5D=csv&args%5Bfe_layout%5D=ver&args%5Bfe_decimal_separator%5D=.&args%5Bfe_date_format%5D=d%2Fm%2FY";
  const r = await fetch("https://live.euronext.com/en/pd_es/data/stocks/download?mics=dm_all_stock", { method: "POST", headers: { ...UA, "Content-Type": "application/x-www-form-urlencoded" }, body: form });
  return (await r.text())
    .split(/\r?\n/)
    .map((l) => l.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => s.replace(/^"|"$/g, "").trim()))
    .filter((f) => f.length > 4 && EU_SFX[f[3].split(",")[0]] && /^[A-Z0-9-]+$/.test(f[2]))
    .map((f) => ({ t: f[2] + EU_SFX[f[3].split(",")[0]], n: f[0] }));
}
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

// the periods valid now, per swing mode: { outer: [{ lvl, price, from }], inner: [...] }
async function scanOne(ticker: string) {
  const [w, m] = [await yahoo(ticker, "1wk"), await yahoo(ticker, "1mo")];
  const periods: Record<string, unknown[]> = {};
  for (const mode of ["outer", "inner"]) {
    const inner = mode === "inner";
    periods[mode] = [...PhaseA.periods(w.rows, m.rows, { inner, lvls: [] }), ...PhaseA.periods(w.rows, m.rows, { inner, lvls: ["FS", "100"] })]
      .filter((p: { to: number }) => p.to === Infinity)
      .map(({ lvl, price, from }: { lvl: string; price: number | null; from: number }) => ({ lvl, price, from }));
  }
  return { close: w.rows[w.rows.length - 1]?.c ?? null, cur: w.currency, periods, err: null };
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
          row = await scanOne(ticker);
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
