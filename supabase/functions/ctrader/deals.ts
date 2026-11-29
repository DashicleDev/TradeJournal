// Closed positions from an account's deal history (a deal = one fill: opening, closing or partial close).
// Read-only. Used by the journal to compare logged R with what the broker actually booked (gross, commission, swap).
// Deal list: ProtoOADealListReq 2133 → 2134; at most one week per request, so longer ranges are fetched week by week.
// VERIFY on the first real run: tradeSide comes back as 1/2 (or "BUY"/"SELL"); money fields are scaled by 10^moneyDigits.
const DEAL_LIST_REQ = 2133, SYMBOLS_LIST_REQ = 2114;
const WEEK = 7 * 864e5;

const num = (v: unknown) => Number(v ?? 0);
const isBuy = (s: unknown) => s === 1 || String(s).toUpperCase() === "BUY";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// history requests are limited (5/s per connection, less in practice): space them out and wait when told to slow down
async function paced(c: any, type: number, payload: object) {
  for (let i = 0; ; i++) {
    try { const r = await c.send(type, payload); await sleep(350); return r; }
    catch (e) {
      if (i >= 4 || !/rate limit/i.test((e as Error).message)) throw e;
      await sleep(1500 * (i + 1));
    }
  }
}

export async function closedPositions(c: any, id: number, from: number, to: number) {
  const deals: any[] = [];
  for (let t = from; t < to; t += WEEK) {
    const r = await paced(c, DEAL_LIST_REQ, { ctidTraderAccountId: id, fromTimestamp: t, toTimestamp: Math.min(t + WEEK, to), maxRows: 5000 });
    deals.push(...(r.deal ?? []));
  }
  const names = new Map<number, string>(
    ((await c.send(SYMBOLS_LIST_REQ, { ctidTraderAccountId: id })).symbol ?? []).map((s: any) => [num(s.symbolId), String(s.symbolName)]),
  );
  const byPos = new Map<string, any[]>();
  for (const d of deals) {
    if (!(num(d.filledVolume) > 0)) continue; // rejected or unfilled orders
    const k = String(d.positionId);
    byPos.set(k, [...(byPos.get(k) ?? []), d]);
  }
  const out = [];
  for (const [positionId, ds] of byPos) {
    const opens = ds.filter((d) => !d.closePositionDetail), closes = ds.filter((d) => d.closePositionDetail);
    if (!opens.length || !closes.length) continue; // still open, or opened before the range
    const md = (d: any) => num(d.moneyDigits ?? d.closePositionDetail?.moneyDigits ?? 2);
    const m = (v: unknown, d: any) => num(v) / 10 ** md(d);
    const vw = (L: any[]) => L.reduce((s, d) => s + num(d.executionPrice) * num(d.filledVolume), 0) / L.reduce((s, d) => s + num(d.filledVolume), 0);
    const opened = opens.reduce((s, d) => s + num(d.filledVolume), 0), closed = closes.reduce((s, d) => s + num(d.closePositionDetail.closedVolume ?? d.filledVolume), 0);
    out.push({
      positionId,
      symbol: names.get(num(ds[0].symbolId)) ?? String(ds[0].symbolId),
      side: isBuy(opens[0].tradeSide) ? "buy" : "sell",
      openTime: Math.min(...opens.map((d) => num(d.executionTimestamp))),
      closeTime: Math.max(...closes.map((d) => num(d.executionTimestamp))),
      entry: vw(opens),
      exit: vw(closes),
      volume: opened / 100, // units of the base asset (deal volumes are in cents of a unit)
      fullyClosed: closed >= opened,
      gross: closes.reduce((s, d) => s + m(d.closePositionDetail.grossProfit, d), 0),
      swap: closes.reduce((s, d) => s + m(d.closePositionDetail.swap, d), 0),
      commission: ds.reduce((s, d) => s + m(d.commission, d), 0), // every fill pays its own commission (negative)
    });
  }
  return out.sort((a, b) => a.openTime - b.openTime);
}
