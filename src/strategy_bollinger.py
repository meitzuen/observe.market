"""布林回測：docs/assets/bollinger.js 的 Python 版，用預設參數每日產生訊號供回測。

頁面（docs/bollinger.html）仍在瀏覽器即時計算、參數可調；這裡只固定兩組做多訊號：

- ``bollinger_pullback``：收盤在「月線～上軌」，近 20 日支撐回測（碰月線且收盤守住）至少 2 次、
  且 60% 以上天數收在上半通道（頁面預設條件）
- ``bollinger_squeeze``：權證小哥 A，前 5 日帶寬曾 <= 5% 且當天上軌斜率 >= 1%

計算規則與 bollinger.js 相同（tests/test_strategy_bollinger.py 以 node 對照）。
只看普通股、當日成交金額 >= ``strategy_common.MIN_AMOUNT``。
"""

import argparse
import math

import strategy_common as sc

TYPES = ("bollinger_pullback", "bollinger_squeeze")

DEFAULTS = {
    "period": 20,
    "k": 2,
    "lookback": 20,
    "tolerance": 0.1,
    "rebound": 0.3,
    "minTests": 2,
    "minInZone": 0.6,
    "mode": "support",
    "squeezeDays": 5,
}
XIAOGE = {"maxBandwidth": 5, "minUpperSlope": 1, "minMidSlope": 0.4}


def _round(x, d):
    # 與 JS Math.round(x * 10^d) / 10^d 一致（.5 往正無限大）
    p = 10**d
    return math.floor(x * p + 0.5) / p


def _pct_change(a, b):
    return (a / b - 1) * 100 if b > 0 else 0


def bands(closes, period, k):
    out = [None] * len(closes)
    for i in range(period - 1, len(closes)):
        w = closes[i - period + 1 : i + 1]
        mid = sum(w) / period
        sd = math.sqrt(sum((x - mid) ** 2 for x in w) / period)
        out[i] = {"mid": mid, "upper": mid + k * sd, "lower": mid - k * sd, "sd": sd}
    return out


def zone_of(close, b):
    if close > b["upper"]:
        return "above"
    if close >= b["mid"]:
        return "upper"
    if close >= b["lower"]:
        return "lower"
    return "below"


def _edges(zone, b):
    floor, ceil = (b["mid"], b["upper"]) if zone == "upper" else (b["lower"], b["mid"])
    return floor, ceil, ceil - floor


def _support(bar, zone, b, o):
    floor, _, width = _edges(zone, b)
    return {
        "touch": bar["low"] <= floor + o["tolerance"] * width and bar["close"] >= floor,
        "away": bar["close"] >= floor + o["rebound"] * width,
    }


def _resistance(bar, zone, b, o):
    _, ceil, width = _edges(zone, b)
    return {
        "touch": bar["high"] >= ceil - o["tolerance"] * width and bar["close"] <= ceil,
        "away": bar["close"] <= ceil - o["rebound"] * width,
    }


def count_episodes(states, dates):
    out, armed = [], True
    for st, d in zip(states, dates):
        if not st:
            continue
        if st["touch"]:
            if armed:
                out.append(d)
                armed = False
        elif st["away"]:
            armed = True
    return out


def is_squeeze_breakout(r, q=None):
    q = {**XIAOGE, **(q or {})}
    return (
        r["minBandwidth"] is not None
        and r["minBandwidth"] <= q["maxBandwidth"]
        and r["upperSlope"] >= q["minUpperSlope"]
    )


def analyze(bars, opts=None, *, include_dates=False):
    o = {**DEFAULTS, **(opts or {})}
    need = o["period"] + o["lookback"] - 1
    if not bars or len(bars) < need:
        return None
    closes = [b["close"] for b in bars]
    bb = bands(closes, o["period"], o["k"])
    last = len(bars) - 1
    lb, pb = bb[last], bb[last - 1]
    zone = zone_of(bars[last]["close"], lb)

    def bw(b):
        return (b["upper"] - b["lower"]) / b["mid"] * 100 if b["mid"] > 0 else 0

    recent = [bw(bb[i]) for i in range(max(o["period"] - 1, last - o["squeezeDays"]), last)]
    r = {
        "zone": zone,
        "close": bars[last]["close"],
        "mid": _round(lb["mid"], 2),
        "upper": _round(lb["upper"], 2),
        "lower": _round(lb["lower"], 2),
        "midSlope": _round(_pct_change(lb["mid"], pb["mid"]), 2),
        "upperSlope": _round(_pct_change(lb["upper"], pb["upper"]), 2),
        "bandwidth": _round(bw(lb), 2),
        "minBandwidth": _round(min(recent), 2) if recent else None,
    }
    f0 = len(bars) - o["lookback"]
    c0 = bars[f0]["close"]
    r["periodReturn"] = _round((bars[last]["close"] - c0) / c0 * 100, 2) if c0 > 0 else 0
    span = lb["upper"] - lb["lower"]
    r["pctB"] = _round((bars[last]["close"] - lb["lower"]) / span if span > 0 else 0.5, 3)
    if zone not in ("upper", "lower"):
        r.update(qualified=False, tests=0, supportTests=0, resistanceTests=0, inZoneRatio=0)
        return r
    sup, res, dates, in_zone = [], [], [], 0
    for i in range(f0, last + 1):
        bar, b = bars[i], bb[i]
        dates.append(bar["date"])
        if zone_of(bar["close"], b) != zone:
            sup.append(None)
            res.append(None)
            continue
        in_zone += 1
        sup.append(_support(bar, zone, b, o))
        res.append(_resistance(bar, zone, b, o))
    sd, rd = count_episodes(sup, dates), count_episodes(res, dates)
    if include_dates:
        r["supportDates"] = sd
    tests = (
        len(rd) if o["mode"] == "resistance" else len(sd) + len(rd) if o["mode"] == "either" else len(sd)
    )
    ratio = in_zone / o["lookback"]
    r.update(
        qualified=tests >= o["minTests"] and ratio >= o["minInZone"],
        tests=tests,
        supportTests=len(sd),
        resistanceTests=len(rd),
        inZoneRatio=ratio,
    )
    return r


def scan(md, date, ctx=None):
    need = DEFAULTS["period"] + DEFAULTS["lookback"] - 1
    i = md.dates.index(date)
    if i + 1 < need:
        return None
    window = md.dates[i + 1 - need : i + 1]
    out = {t: [] for t in TYPES}
    for stock in md.day_rows(date):
        if not sc.is_liquid(stock):
            continue
        bars = md.history(stock["id"], date, need)
        # 與頁面相同：觀察期間每天都要有成交，序列不連續就跳過
        if not bars or [b["date"] for b in bars] != window:
            continue
        r = analyze(bars)
        if r is None:
            continue
        row = {"id": stock["id"], "name": stock["name"], "volume": stock.get("volume"), **r}
        if r["qualified"] and r["zone"] == "upper":
            out["bollinger_pullback"].append(row)
        if is_squeeze_breakout(r):
            out["bollinger_squeeze"].append(row)
    out["bollinger_pullback"].sort(key=lambda r: -r["tests"])
    out["bollinger_squeeze"].sort(key=lambda r: -r["upperSlope"])
    return out


if __name__ == "__main__":
    import sys

    ap = argparse.ArgumentParser(description="布林回測訊號（預設參數，供回測）")
    ap.add_argument("--date_str", type=str)
    ap.add_argument("--backfill", action="store_true")
    a = ap.parse_args()
    sc.run([sys.modules[__name__]], a.date_str, a.backfill)
