"""Download forex 1H candles into dev/fx/ (git-ignored), for the forex Lab: the years the broker's own history lacks.

    python scripts/fx_fetch.py --fxcm --from 2012 --to 2020-06        FXCM's public candle files: fast, most pairs
    (without --fxcm: Dukascopy's public data feed, every pair but throttled to a file every few minutes)
    python scripts/fx_fetch.py --patch --pause 60 EURUSD              fill the holes of FXCM's files from Dukascopy

    python scripts/fx_fetch.py                    every pair of the Lab, from 2005
    python scripts/fx_fetch.py EURUSD GBPJPY      these pairs
    python scripts/fx_fetch.py --from 2012 EURUSD
    python scripts/fx_fetch.py --from 2012 --to 2020-06 --pause 20     a fixed stretch, slowly, for a long unattended run
    --newest   a year at a time for every pair, newest first        --build   only write the files, from what is on disk

FXCM (github.com/fxcm/MarketData: free for personal use, UTC, 2012 on): a file a week and pair, bid prices taken, kept
in dev/fx/fxcm/. It has no CHFJPY, EURCAD, GBPAUD or XAUUSD: those come from Dukascopy.
Dukascopy: one file a month and pair (BID candles, LZMA). The feed throttles hard (hangs, 503s), so requests are paced and retried,
and every finished month is kept in dev/fx/raw/: a rerun only fetches what is missing plus the last two months (the
running one, and the one before it in case it was fetched before it ended). Output: dev/fx/<PAIR>_H1.json, rows
[t (ms), o, h, l, c], closed hours (weekends, holidays: no volume) left out. scripts/fx_upload.mjs sends them to live.
"""
import calendar, datetime, gzip, json, lzma, os, struct, sys, time, urllib.error, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "dev", "fx")
PAIRS = ("AUDCAD AUDCHF AUDJPY AUDNZD AUDUSD CADCHF CADJPY CHFJPY EURAUD EURCAD EURCHF EURGBP EURJPY EURNZD EURUSD "
         "GBPAUD GBPCAD GBPCHF GBPJPY GBPNZD GBPUSD NZDCAD NZDCHF NZDJPY NZDUSD USDCAD USDCHF USDJPY XAUUSD").split()
URL = "https://datafeed.dukascopy.com/datafeed/{p}/{y}/{m:02d}/BID_candles_hour_1.bi5"  # the month counts from 00
PAUSE = 0.4


def point(pair):  # the feed's prices are whole numbers of this size
    return 1e3 if pair.endswith("JPY") or pair.startswith("XA") else 1e5


def get(url):
    """The file's bytes, b"" when there is none (404), None when the feed kept refusing."""
    wait = 60  # a quick retry only lengthens the block
    for _ in range(9):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=25) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return b""
        except Exception:
            pass
        time.sleep(wait)
        wait = min(wait * 2, 300)
    return None


def month(pair, y, m, fresh):
    raw = os.path.join(ROOT, "raw", pair, f"{y}-{m + 1:02d}.bi5")
    if os.path.exists(raw) and not fresh:
        return open(raw, "rb").read(), False
    b = get(URL.format(p=pair, y=y, m=m))
    while b is None:  # blocked for a while: wait it out, a long run should not die on it
        print(f"{pair} {y}-{m + 1:02d}: the feed keeps refusing, waiting 10 minutes", flush=True)
        time.sleep(600)
        b = get(URL.format(p=pair, y=y, m=m))
    os.makedirs(os.path.dirname(raw), exist_ok=True)
    open(raw, "wb").write(b)
    print(f"{time.strftime('%H:%M:%S')} {pair} {y}-{m + 1:02d}", flush=True)
    time.sleep(PAUSE)
    return b, True


def rows(pair, y, m, b):
    if not b:
        return []
    d, t0, pt = lzma.decompress(b), int(datetime.datetime(y, m + 1, 1, tzinfo=datetime.timezone.utc).timestamp()), point(pair)
    out = []
    for i in range(0, len(d) - 23, 24):
        t, o, c, lo, hi, v = struct.unpack(">IIIIIf", d[i:i + 24])
        if v > 0:
            out.append([(t0 + t) * 1000, o / pt, hi / pt, lo / pt, c / pt])
    return out


def gaps(out):
    """Holes: more than 3 hours between two candles inside the week, or a weekend longer than the usual 49 hours
    (a missing Friday or Monday)."""
    H = 3600000
    return [(a[0], (b[0] - a[0]) // H) for a, b in zip(out, out[1:]) if 3 * H < b[0] - a[0] < 47 * H or b[0] - a[0] > 50 * H]


WEEKLY = os.path.join(ROOT, "..", "..", "..", "strategy-lab", "data", "ct")  # the broker's weekly candles, <PAIR>_W1.json


def week_opens(pair, rows):
    """FXCM's first candle of a week often (2012 mostly) opens at Friday's close: the weekend gap then sits inside the
    candle. Its open becomes the broker's weekly open, and a wick that was only that stale open is pulled back to it.
    Returns how many candles were corrected."""
    try:
        opens = {r[0]: r[1] for r in json.load(open(os.path.join(WEEKLY, f"{pair}_W1.json")))}
    except OSError:
        return 0
    n = 0
    for a, b in zip(rows, rows[1:]):
        o = opens.get(b[0])
        if b[0] - a[0] > 40 * 3600000 and b[1] == a[4] and o is not None and o != b[1]:
            stale, b[1] = b[1], o
            if b[2] == stale:
                b[2] = max(o, b[4])
            if b[3] == stale:
                b[3] = min(o, b[4])
            b[2], b[3] = max(b[2], o), min(b[3], o)
            n += 1
    return n


def fxcm(pairs, y0, last):
    """The pairs' weekly files from year y0 up to month number last (year * 12 + month - 1), written like the others."""
    end = calendar.timegm(((last + 1) // 12, (last + 1) % 12 + 1, 1, 0, 0, 0)) * 1000
    day = lambda t: datetime.datetime.fromtimestamp(t / 1000, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M")
    for pair in pairs:
        out, got = {}, 0
        for y in range(y0, last // 12 + 1):
            for w in range(1, 54):
                raw = os.path.join(ROOT, "fxcm", pair, f"{y}-{w:02d}.csv.gz")
                if os.path.exists(raw):
                    b = open(raw, "rb").read()
                else:
                    b = get(f"https://candledata.fxcorporate.com/H1/{pair}/{y}/{w}.csv.gz")
                    if b is None:
                        raise SystemExit(f"{pair} {y} week {w}: no answer. Run it again, it carries on from here.")
                    if b or y < datetime.datetime.now().year:  # a missing week of the running year may still come
                        os.makedirs(os.path.dirname(raw), exist_ok=True)
                        open(raw, "wb").write(b)
                    got += 1
                    time.sleep(0.15)
                for line in gzip.decompress(b).decode().splitlines()[1:] if b else []:
                    p = line.split(",")
                    t = calendar.timegm(time.strptime(p[0][:19], "%m/%d/%Y %H:%M:%S")) * 1000
                    if t < end:
                        out[t] = [t] + [float(x) for x in p[1:5]]
        rows = [out[t] for t in sorted(out)]
        if not rows:
            print(f"{pair}: FXCM has none", flush=True)
            continue
        fixed = week_opens(pair, rows)
        json.dump(rows, open(os.path.join(ROOT, f"{pair}_H1.json"), "w"), separators=(",", ":"))
        g = gaps(rows)
        print(f"{pair}: {len(rows)} candles {day(rows[0][0])} to {day(rows[-1][0])}, {got} files fetched, {fixed} week opens corrected, "
              f"{len(g)} gaps over 3h {[(day(t), h) for t, h in g]}", flush=True)


def patch(pairs):
    """Fill the holes of the files on disk (FXCM lacks trading days around Christmas and New Year) with Dukascopy's
    candles: only the months a hole touches are fetched, only candles inside a hole are added."""
    day = lambda t: datetime.datetime.fromtimestamp(t / 1000, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M")
    for pair in pairs:
        path = os.path.join(ROOT, f"{pair}_H1.json")
        if not os.path.exists(path):
            continue
        out = json.load(open(path))
        holes = [(t, t + h * 3600000) for t, h in gaps(out)]
        months = set()
        for a, b in holes:
            for t in (a, b):
                d = datetime.datetime.fromtimestamp(t / 1000, datetime.timezone.utc)
                months.add((d.year, d.month - 1))
        have, add = {r[0] for r in out}, []
        for y, m in sorted(months):
            for r in rows(pair, y, m, month(pair, y, m, False)[0]):
                if r[0] not in have and any(a < r[0] < b for a, b in holes):
                    add.append(r)
        out = sorted(out + add)
        json.dump(out, open(path, "w"), separators=(",", ":"))
        g = gaps(out)
        print(f"{pair}: {len(holes)} holes, {len(add)} candles filled in, {len(g)} left {[(day(t), h) for t, h in g]}", flush=True)


def main():
    global PAUSE
    args, y0, to = sys.argv[1:], 2005, None
    if "--to" in args:  # YYYY-MM, the last month fetched
        k = args.index("--to")
        to = int(args[k + 1][:4]) * 12 + int(args[k + 1][5:7]) - 1
        del args[k:k + 2]
    newest, only_build, from_fxcm, do_patch = "--newest" in args, "--build" in args, "--fxcm" in args, "--patch" in args
    args = [x for x in args if x not in ("--newest", "--build", "--fxcm", "--patch")]
    if "--pause" in args:
        k = args.index("--pause")
        PAUSE = float(args[k + 1])
        del args[k:k + 2]
    if "--from" in args:
        k = args.index("--from")
        y0 = int(args[k + 1])
        del args[k:k + 2]
    pairs = [a.upper() for a in args] or PAIRS
    now = datetime.datetime.now(datetime.timezone.utc)
    last = now.year * 12 + now.month - 1
    fresh = last - 1  # the running month and the one before it are fetched again
    if to is not None:
        last = min(last, to)
    if do_patch:
        return patch(pairs)
    if from_fxcm:
        return fxcm(pairs, y0, last)
    first = y0 * 12
    day = lambda t: datetime.datetime.fromtimestamp(t / 1000, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M")

    def build(pair):  # from the months on disk: the unbroken stretch back from the last month
        parts, empty = [], []
        for ym in range(last, first - 1, -1):
            y, m = divmod(ym, 12)
            raw = os.path.join(ROOT, "raw", pair, f"{y}-{m + 1:02d}.bi5")
            if not os.path.exists(raw):
                break
            r = rows(pair, y, m, open(raw, "rb").read())
            if not r:
                empty.append(f"{y}-{m + 1:02d}")
            parts.append(r)
        out = [x for r in reversed(parts) for x in r]
        os.makedirs(ROOT, exist_ok=True)
        json.dump(out, open(os.path.join(ROOT, f"{pair}_H1.json"), "w"), separators=(",", ":"))
        g = gaps(out)
        print(f"{pair}: {len(out)} candles from {day(out[0][0]) if out else '-'}, {len(parts)} months, "
              f"{len(empty)} empty {empty}, {len(g)} gaps over 3h {[(day(t), h) for t, h in g]}", flush=True)

    if only_build:
        pass
    elif newest:  # a year at a time for every pair, newest first: every pair's history grows back together
        for y in range(last // 12, y0 - 1, -1):
            for pair in pairs:
                for ym in range(min(last, y * 12 + 11), max(first, y * 12) - 1, -1):
                    month(pair, *divmod(ym, 12), ym >= fresh)
            for pair in pairs:
                build(pair)
        return
    else:
        for pair in pairs:
            for ym in range(first, last + 1):
                month(pair, *divmod(ym, 12), ym >= fresh)
            build(pair)
        return
    for pair in pairs:
        build(pair)


if __name__ == "__main__":
    main()
