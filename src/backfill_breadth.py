"""One-off backfill of the breadth closes archive from the market API.

Fetches every weekday's prices between --start and --end (days already in the
archive or in the local daily_price folder are skipped), keeps only the
common-stock closes in docs/data/breadth/{market}_closes.json, and adds the
monthly index rows. Nothing is written to daily_price, so the per-day folders
and the daily R2 sync stay the same size.

    python src/backfill_breadth.py --market twse --start 2020-01-01 --end 2025-12-31

Stops cleanly after --max-minutes (the archive is saved every --save-every
days), so a re-run continues where the last one stopped.
"""

import argparse
import os
import time
from datetime import date, datetime, timedelta

import build_breadth as bb
from fetch_market_data import get_daily_index, get_daily_price


def weekdays(start, end):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d
        d += timedelta(days=1)


def month_starts(start, end):
    d = date(start.year, start.month, 1)
    while d <= end:
        yield d
        d = date(d.year + (d.month == 12), d.month % 12 + 1, 1)


def backfill(market, start, end, data_dir, sleep=2.0, max_minutes=None, save_every=20,
             fetch_price=get_daily_price, fetch_index=get_daily_index, wait=time.sleep,
             clock=time.monotonic):
    path = os.path.join(data_dir, "breadth", f"{market}_closes.json")
    archive = bb.load_archive(path)
    price_dir = os.path.join(data_dir, market, "daily_price")
    local = set()
    if os.path.isdir(price_dir):
        local = {f[:-5] for f in os.listdir(price_dir) if f.endswith(".json")}
    deadline = None if max_minutes is None else clock() + max_minutes * 60
    stats = {"fetched": 0, "trading": 0, "skipped": 0, "stopped": False}

    def save():
        bb._write_json(path, archive)

    # Index: one call per month returns the whole month. TPEx's endpoint
    # ignores the date today, so its older months stay empty (the divergence
    # score only needs the last 60 days).
    for m in month_starts(start, end):
        if deadline is not None and clock() > deadline:
            stats["stopped"] = True
            break
        month_key = m.strftime("%Y-%m")
        if any(k.startswith(month_key) for k in archive["index"]):
            continue
        bb.archive_put_index(archive, fetch_index(market, m.isoformat()) or [])
        wait(sleep)

    pending = 0
    for d in weekdays(start, end):
        if stats["stopped"] or (deadline is not None and clock() > deadline):
            stats["stopped"] = True
            break
        key = d.isoformat()
        if key in archive["rows"] or key in local:
            stats["skipped"] += 1
            continue
        rows = fetch_price(market, key)
        stats["fetched"] += 1
        if bb.archive_put_day(archive, key, rows):
            stats["trading"] += 1
            pending += 1
        if pending >= save_every:
            save()
            pending = 0
        wait(sleep)
    save()
    print(
        f"[{market}] fetched {stats['fetched']} day(s), {stats['trading']} trading, "
        f"skipped {stats['skipped']}; archive has {len(archive['rows'])} day(s), "
        f"{len(archive['index'])} index day(s)" + (" (stopped at time limit)" if stats["stopped"] else "")
    )
    return stats


def main():
    p = argparse.ArgumentParser(description="Backfill the breadth closes archive.")
    p.add_argument("--market", choices=bb.MARKETS, required=True)
    p.add_argument("--start", default="2020-01-01")
    p.add_argument("--end", default=(date.today() - timedelta(days=1)).isoformat())
    p.add_argument("--sleep", type=float, default=2.0, help="seconds between API calls")
    p.add_argument("--max-minutes", type=float, default=None)
    p.add_argument("--data-dir", default=None)
    a = p.parse_args()
    data_dir = a.data_dir or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "data")
    start = datetime.strptime(a.start, "%Y-%m-%d").date()
    end = datetime.strptime(a.end, "%Y-%m-%d").date()
    backfill(a.market, start, end, data_dir, sleep=a.sleep, max_minutes=a.max_minutes)


if __name__ == "__main__":
    main()
