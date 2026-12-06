#!/usr/bin/env python3
"""Single-runner polite CoflNet gap top-up + R2 train/1h/ merger.

Fills the gap from `start_date` (default 2026-11-11, the day before worker ingest paused)
through now, merges in our own R2 `train/1h/` hourly records, and uploads updated item
histories back to R2 `cofl/history/<ITEM>.json.gz`.

Runs politely at <= 1.0 req/s on a single runner (well under CoflNet's 100 req/min limit).
"""
import argparse, datetime, gzip, json, os, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = {'User-Agent': 'lucrum-cofl-topup (github.com/lucrum-sb/lucrum)'}
HOUR = 3600_000
DAY = 24 * HOUR
SLOT = 300_000          # 5-minute dedupe slot (matches tools/sim/sim.py)
COARSE_WINDOW = 7 * DAY


def log(*a):
    print(datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S'), *a, flush=True)


def cf(bucket):
    acc = os.environ.get('CLOUDFLARE_ACCOUNT_ID')
    tok = os.environ.get('CLOUDFLARE_API_TOKEN')
    if not acc or not tok:
        raise SystemExit('Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN')
    return (
        f'https://api.cloudflare.com/client/v4/accounts/{acc}/r2/buckets/{bucket}/objects',
        {'Authorization': f'Bearer {tok}', **UA},
    )


def get_json(url, headers=None, tries=6, timeout=60):
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={**UA, **(headers or {})})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read()
                if r.headers.get('Content-Encoding') == 'gzip' or body[:2] == b'\x1f\x8b':
                    body = gzip.decompress(body)
                return json.loads(body) if body.strip() else None
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            wait = 15 * (attempt + 1) if e.code == 429 else 3 * (attempt + 1)
            log(f'  HTTP {e.code} on {url[:90]} – waiting {wait}s')
            time.sleep(wait)
        except Exception as e:
            log(f'  {type(e).__name__} on {url[:90]} – retrying')
            time.sleep(3 * (attempt + 1))
    return None


def r2_list(base, auth, prefix):
    keys, cursor = [], None
    while True:
        q = {'prefix': prefix, 'per_page': 1000}
        if cursor:
            q['cursor'] = cursor
        page = get_json(f'{base}?{urllib.parse.urlencode(q)}', auth) or {}
        res = page.get('result') or []
        keys.extend(o['key'] for o in res)
        cursor = (page.get('result_info') or {}).get('cursor')
        if not cursor or not res:
            break
    return keys


def r2_get_json(base, auth, key):
    return get_json(f'{base}/{urllib.parse.quote(key, safe="")}', auth)


def r2_put_gz(base, auth, key, obj):
    body = gzip.compress(json.dumps(obj, separators=(',', ':')).encode('utf-8'))
    for attempt in range(5):
        try:
            req = urllib.request.Request(
                f'{base}/{urllib.parse.quote(key, safe="")}',
                data=body,
                method='PUT',
                headers={**auth, 'Content-Type': 'application/gzip'},
            )
            with urllib.request.urlopen(req, timeout=120) as r:
                r.read()
            return
        except Exception as e:
            if attempt == 4:
                raise
            time.sleep(2 * (attempt + 1))


def iso(ms):
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def point_time(p):
    if isinstance(p.get('t'), (int, float)):
        return int(p['t'])
    ts = p.get('timestamp')
    if not ts:
        return None
    if isinstance(ts, (int, float)):
        return int(ts * 1000) if ts < 1e12 else int(ts)
    return int(datetime.datetime.fromisoformat(str(ts).replace('Z', '+00:00')).timestamp() * 1000)


def load_train_1h(base, auth, from_ms):
    """Read our own R2 train/1h/ records >= from_ms and group by item in CoflNet point shape."""
    keys = sorted(r2_list(base, auth, 'train/1h/'))
    wanted = []
    for k in keys:
        try:
            t = int(os.path.basename(k).split('.')[0])
        except ValueError:
            continue
        if t >= from_ms:
            wanted.append((t, k))
    log(f'train/1h/: loading {len(wanted)} hourly records from R2…')
    by_item = {}

    def fetch(item_pair):
        t, k = item_pair
        return t, r2_get_json(base, auth, k)

    with ThreadPoolExecutor(8) as pool:
        for t, rec in pool.map(fetch, wanted):
            if not rec or not rec.get('items'):
                continue
            for pid, entry in rec['items'].items():
                bar = entry.get('bar')
                if not bar or not (bar.get('bc', 0) > 0 and bar.get('sc', 0) > 0):
                    continue
                book = entry.get('book') or {}
                pt = {
                    't': t,
                    'buy': bar['bc'],
                    'sell': bar['sc'],
                    'maxBuy': bar.get('bh', bar['bc']),
                    'minBuy': bar.get('bl', bar['bc']),
                    'maxSell': bar.get('sh', bar['sc']),
                    'minSell': bar.get('sl', bar['sc']),
                    'buyVolume': book.get('buyVolume', bar.get('bv', 0)),
                    'sellVolume': book.get('sellVolume', bar.get('sv', 0)),
                    'buyMovingWeek': book.get('buyMovingWeek', 0),
                    'sellMovingWeek': book.get('sellMovingWeek', 0),
                }
                by_item.setdefault(pid, []).append(pt)
    log(f'train/1h/: merged {len(by_item)} items')
    return by_item


def gap_windows(start_ms, end_ms):
    out, t = [], start_ms
    while t < end_ms:
        nxt = min(end_ms, t + COARSE_WINDOW)
        out.append((t, nxt))
        t = nxt
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--start-date', default='2026-11-11', help='UTC YYYY-MM-DD start of gap (default 2026-11-11)')
    ap.add_argument('--rate', type=float, default=1.0, help='max CoflNet requests/sec (default 1.0)')
    ap.add_argument('--bucket', default='lucrum-raw')
    ap.add_argument('--no-train-1h', action='store_true', help='skip merging R2 train/1h/ records')
    a = ap.parse_args()

    rate = min(1.5, max(0.1, a.rate))
    start_ms = int(datetime.datetime.fromisoformat(a.start_date).replace(tzinfo=datetime.timezone.utc).timestamp() * 1000)
    end_ms = (int(time.time() * 1000) - HOUR) // HOUR * HOUR
    base, auth = cf(a.bucket)

    bz = get_json('https://api.hypixel.net/v2/skyblock/bazaar')
    rows = []
    for pid, p in bz['products'].items():
        q = p.get('quick_status', {})
        coins = ((q.get('buyMovingWeek') or 0) + (q.get('sellMovingWeek') or 0)) * (q.get('buyPrice') or 0)
        if coins >= 1:
            rows.append((coins, pid))
    rows.sort(reverse=True)
    items = [pid for _, pid in rows]
    log(f'{len(items)} active items | gap {a.start_date} -> {iso(end_ms)} | rate <= {rate}/s')

    # Merge our own R2 train/1h/ from 2026-10-06 onward so Oct 6 -> Nov 12 and Dec 4 -> now are included too.
    train_start = int(datetime.datetime(2026, 10, 6, tzinfo=datetime.timezone.utc).timestamp() * 1000)
    train_pts = {} if a.no_train_1h else load_train_1h(base, auth, train_start)

    wins = gap_windows(start_ms, end_ms)
    log(f'{len(wins)} weekly CoflNet windows per item (skipping windows already covered)')

    reqs, updated = 0, 0
    t0 = time.time()
    for idx, item in enumerate(items, 1):
        key = f'cofl/history/{item}.json.gz'
        existing = r2_get_json(base, auth, key) or []
        by_slot = {}

        def add(p):
            t = point_time(p)
            if t is None:
                return
            buy = p.get('buy')
            sell = p.get('sell')
            if not (isinstance(buy, (int, float)) and isinstance(sell, (int, float)) and buy > 0 and sell > 0):
                return
            prev = by_slot.get(t // SLOT)
            if prev is None or prev['t'] <= t:
                by_slot[t // SLOT] = {**p, 't': t}

        for p in existing:
            add(p)
        before_n = len(by_slot)
        for p in train_pts.get(item, ()):
            add(p)

        # Check which gap windows still need CoflNet points.
        times = sorted(p['t'] for p in by_slot.values())
        import bisect
        for w0, w1 in wins:
            n_in = bisect.bisect_left(times, w1) - bisect.bisect_left(times, w0)
            if n_in >= 0.5 * (w1 - w0) / (2 * HOUR):
                continue
            began = time.time()
            q = urllib.parse.urlencode({'start': iso(w0), 'end': iso(w1)})
            pts = get_json(f'https://sky.coflnet.com/api/bazaar/{urllib.parse.quote(item)}/history?{q}') or []
            reqs += 1
            for p in pts:
                add(p)
            time.sleep(max(0.0, 1.0 / rate - (time.time() - began)))

        if len(by_slot) > before_n:
            hist = sorted(by_slot.values(), key=lambda p: p['t'])
            r2_put_gz(base, auth, key, hist)
            updated += 1

        if idx % 25 == 0 or idx == len(items):
            el = time.time() - t0
            log(f'[{idx}/{len(items)}] {item}: updated={updated}, cofl_reqs={reqs}, elapsed={int(el // 60)}m{int(el % 60):02d}s')

    log(f'DONE: {updated}/{len(items)} items updated in R2 cofl/history/ ({reqs} CoflNet requests)')


if __name__ == '__main__':
    main()
