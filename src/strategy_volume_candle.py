"""爆量長紅K / 爆量長黑K screener.

For each stock on the target date, compares today's volume against the
average volume of the preceding trading days. If volume has surged and the
day's candle body (close vs open) dominates its trading range with a large
enough move, the stock is classified as either a volume-surge long-bullish
("長紅K") or long-bearish ("長黑K") candle.

Consumes ``docs/data/{market}/daily_price/{date}.json`` (today + preceding
``LOOKBACK_DAYS`` files). Only common stocks with turnover >=
``strategy_common.MIN_AMOUNT``. Writes:

- ``docs/data/{market}/vol_candle_red/{date}.json``   (長紅K)
- ``docs/data/{market}/vol_candle_black/{date}.json`` (長黑K)
"""

import argparse

import strategy_common as sc

TYPES = ("vol_candle_red", "vol_candle_black")

# How many preceding trading days to average volume over.
LOOKBACK_DAYS = 5
# Need at least this many preceding days of data before a stock is scored.
MIN_LOOKBACK = 3
# Today's volume must be at least this many times the lookback average.
VOL_RATIO_MIN = 2.0
# Ignore illiquid stocks below this share volume.
MIN_VOLUME = 500_000
# Minimum |change_percent| to count as a "long" candle.
BODY_PCT_MIN = 4.0
# Candle body (|close-open|) must be at least this fraction of the day's
# high-low range, so long-wick/doji days don't get flagged.
BODY_RANGE_MIN = 0.6


def analyze(stock, vols):
    """回傳 ("vol_candle_red"|"vol_candle_black", row) 或 None。vols 為前幾日成交量。"""
    vol = stock.get("volume") or 0
    o, h, l, c = stock.get("open"), stock.get("high"), stock.get("low"), stock.get("close")
    if not all(isinstance(x, (int, float)) for x in (o, h, l, c)):
        return None
    if vol < MIN_VOLUME or not vols:
        return None
    avg_vol = sum(vols) / len(vols)
    if avg_vol <= 0:
        return None
    vol_ratio = vol / avg_vol
    if vol_ratio < VOL_RATIO_MIN:
        return None
    day_range = h - l
    body = abs(c - o)
    body_ratio = (body / day_range) if day_range > 0 else 1.0
    chg_pct = stock.get("change_percent") or 0
    if abs(chg_pct) < BODY_PCT_MIN or body_ratio < BODY_RANGE_MIN:
        return None
    row = {
        "id": stock["id"],
        "name": stock["name"],
        "close": c,
        "open": o,
        "high": h,
        "low": l,
        "diff": stock.get("change", 0),
        "change_percent": chg_pct,
        "volume": vol,
        "avg_volume": round(avg_vol),
        "vol_ratio": round(vol_ratio, 2),
        "body_ratio": round(body_ratio, 2),
    }
    if c > o:
        return "vol_candle_red", row
    if c < o:
        return "vol_candle_black", row
    return None


def scan(md, date, ctx=None):
    prev_dates = md.prev_dates(date, LOOKBACK_DAYS)
    if len(prev_dates) < MIN_LOOKBACK:
        return None
    prev_volumes = {}
    for d in prev_dates:
        for stock in md.day_rows(d):
            prev_volumes.setdefault(stock["id"], []).append(stock.get("volume") or 0)
    out = {t: [] for t in TYPES}
    for stock in md.day_rows(date):
        if not sc.is_liquid(stock):
            continue
        res = analyze(stock, prev_volumes.get(stock["id"]))
        if res:
            out[res[0]].append(res[1])
    for rows in out.values():
        rows.sort(key=lambda r: -r["vol_ratio"])
    return out


if __name__ == "__main__":
    import sys

    parser = argparse.ArgumentParser(description="Run volume-surge long-candle strategy.")
    parser.add_argument("--date_str", type=str, help="Date string in YYYY-MM-DD format")
    parser.add_argument("--backfill", action="store_true", help="重算所有歷史日期")
    args = parser.parse_args()
    sc.run([sys.modules[__name__]], args.date_str, args.backfill)
