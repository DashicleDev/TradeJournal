// Read-only historical candles (trendbars) for the Lab. One connection, the range split into chunks that stay
// well inside cTrader's per-request range, paced for the history rate limit (5 requests/s).
// VERIFY on the first real run: chunk sizes vs the broker's max range per request; payload type 2137/2138.
export const TRENDBARS_REQ = 2137;
const PERIOD: Record<string, number> = { M1: 1, H1: 9, H4: 10, D1: 12, W1: 13 };
const CHUNK: Record<string, number> = { M1: 2, H1: 28, H4: 112, D1: 365, W1: 1825 }; // days per request
export const MAX_CHUNKS = 25; // per call; the page asks for the next piece itself

export const barPeriod = (p: string) => (p in PERIOD ? p : null);

// returns [t ms, o, h, l, c, volume] rows (and the number of requests made), oldest first, prices rounded to the symbol's digits
export async function trendbars(c: any, id: number, symbolId: number, digits: number, period: string, from: number, to: number, maxChunks = MAX_CHUNKS) {
  const day = 864e5, step = CHUNK[period] * day, out: number[][] = [];
  const px = (v: number) => +(v / 1e5).toFixed(digits); // trendbar prices are in 1/100000 of a unit
  let n = 0;
  for (let a = from; a < to && n < maxChunks; a += step, n++) {
    if (n) await new Promise((r) => setTimeout(r, 350));
    const r = await c.send(TRENDBARS_REQ, { ctidTraderAccountId: id, symbolId, period: PERIOD[period], fromTimestamp: a, toTimestamp: Math.min(a + step, to) });
    for (const b of r.trendbar ?? []) {
      const lo = Number(b.low);
      out.push([Number(b.utcTimestampInMinutes) * 60000, px(lo + Number(b.deltaOpen ?? 0)), px(lo + Number(b.deltaHigh ?? 0)), px(lo), px(lo + Number(b.deltaClose ?? 0)), Number(b.volume ?? 0)]);
    }
  }
  out.sort((x, y) => x[0] - y[0]);
  const rows = out.filter((x, i) => !i || x[0] !== out[i - 1][0]); // chunk edges can repeat a bar
  return { rows, next: Math.min(from + n * step, to), requests: n }; // next < to: call again from `next`
}
