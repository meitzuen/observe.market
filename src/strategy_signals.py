"""技術訊號：三個只用日 K 的做多策略（docs/tech-signals.html）。

1. ``new_high_breakout``：新高帶量突破（George & Hwang 2004 的 52 週高點動能）
   收盤突破回看期間（最多 250 日、至少 ``NH_MIN_BARS`` 日）的最高價，且那個高點出現在
   ``NH_FRESH_DAYS`` 日以前（之後一直在高點下整理，今天才突破）；量 >= 20 日均量
   ``NH_VOL_RATIO`` 倍、收紅 K。
   資料從 2026-01-02 起，滿 250 日前以「上市以來可得的最高價」近似 52 週高點，
   回看天數記在 ``lookback_days``。
2. ``rsi2_oversold``：多頭中短線超跌（Larry Connors RSI(2)）
   收盤 > 100 日均線（長期多頭），且 RSI(2) < ``RSI_MAX``（連續急跌）。常見出場：收盤站回 5 日線。
   原版用 200 日線，資料只有約一年，先用 100 日線。
3. ``nr7_breakout``：NR7 窄幅後突破（Toby Crabel）
   昨天的振幅（高 − 低）是近 7 日最小，今天收盤突破昨天高點，且收盤 > 20 日均線。

只看普通股、當日成交金額 >= ``strategy_common.MIN_AMOUNT``。
"""

import argparse

import strategy_common as sc

TYPES = ("new_high_breakout", "rsi2_oversold", "nr7_breakout")

NH_MAX_BARS = 250
NH_MIN_BARS = 120
NH_FRESH_DAYS = 20
NH_VOL_RATIO = 1.5
VOL_AVG_DAYS = 20

RSI_PERIOD = 2
RSI_MAX = 10.0
RSI_TREND_MA = 100

NR_DAYS = 7
NR_TREND_MA = 20

HISTORY_BARS = NH_MAX_BARS + NH_FRESH_DAYS + 1


def _sma(xs, n):
    return sum(xs[-n:]) / n if len(xs) >= n else None


def rsi_wilder(closes, period=RSI_PERIOD):
    """Wilder RSI（指數平滑），用整段序列暖機；資料不足回傳 None。"""
    if len(closes) < period + 1:
        return None
    gains = [max(closes[i] - closes[i - 1], 0) for i in range(1, len(closes))]
    losses = [max(closes[i - 1] - closes[i], 0) for i in range(1, len(closes))]
    ag = sum(gains[:period]) / period
    al = sum(losses[:period]) / period
    for g, l in zip(gains[period:], losses[period:]):
        ag = (ag * (period - 1) + g) / period
        al = (al * (period - 1) + l) / period
    if ag + al == 0:
        return 50.0
    return 100 * ag / (ag + al)


def _vol_ratio(points):
    prior = [p.get("volume") or 0 for p in points[-VOL_AVG_DAYS - 1 : -1]]
    avg = sum(prior) / len(prior) if prior else 0
    return round((points[-1].get("volume") or 0) / avg, 2) if avg > 0 else None


def new_high_breakout(points):
    if len(points) < NH_MIN_BARS + 1:
        return None
    last = points[-1]
    if last["close"] <= last["open"]:
        return None
    window = points[-NH_MAX_BARS - 1 : -1]
    hi_idx = max(range(len(window)), key=lambda i: window[i]["high"])
    prior_high = window[hi_idx]["high"]
    if last["close"] <= prior_high:
        return None
    days_since_high = len(window) - hi_idx
    if days_since_high < NH_FRESH_DAYS:
        return None
    vr = _vol_ratio(points)
    if vr is None or vr < NH_VOL_RATIO:
        return None
    return {
        "prior_high": round(prior_high, 2),
        "breakout_pct": round((last["close"] / prior_high - 1) * 100, 2),
        "lookback_days": len(window),
        "days_since_high": days_since_high,
        "vol_ratio": vr,
    }


def rsi2_oversold(points):
    if len(points) < RSI_TREND_MA:
        return None
    closes = [p["close"] for p in points]
    ma = _sma(closes, RSI_TREND_MA)
    if closes[-1] <= ma:
        return None
    rsi = rsi_wilder(closes[-60:])
    if rsi is None or rsi >= RSI_MAX:
        return None
    ma5 = _sma(closes, 5)
    return {
        "rsi2": round(rsi, 1),
        "ma100": round(ma, 2),
        "pct_above_ma100": round((closes[-1] / ma - 1) * 100, 2),
        "ma5": round(ma5, 2),
        "drop_3d_pct": round((closes[-1] / closes[-4] - 1) * 100, 2),
    }


def nr7_breakout(points):
    if len(points) < max(NR_DAYS + 1, NR_TREND_MA):
        return None
    last, prev = points[-1], points[-2]
    ranges = [p["high"] - p["low"] for p in points[-NR_DAYS - 1 : -1]]
    if ranges[-1] > min(ranges) or last["close"] <= prev["high"]:
        return None
    closes = [p["close"] for p in points]
    ma20 = _sma(closes, NR_TREND_MA)
    if closes[-1] <= ma20:
        return None
    return {
        "nr7_range_pct": round(ranges[-1] / prev["close"] * 100, 2),
        "prev_high": round(prev["high"], 2),
        "breakout_pct": round((last["close"] / prev["high"] - 1) * 100, 2),
        "ma20": round(ma20, 2),
        "vol_ratio": _vol_ratio(points),
    }


ANALYZERS = {
    "new_high_breakout": new_high_breakout,
    "rsi2_oversold": rsi2_oversold,
    "nr7_breakout": nr7_breakout,
}

SORT_KEYS = {
    "new_high_breakout": lambda r: -(r["vol_ratio"] or 0),
    "rsi2_oversold": lambda r: r["rsi2"],
    "nr7_breakout": lambda r: -r["breakout_pct"],
}


def scan(md, date, ctx=None):
    if len(md.prev_dates(date, 1)) < 1:
        return None
    out = {t: [] for t in TYPES}
    for stock in md.day_rows(date):
        if not sc.is_liquid(stock):
            continue
        points = md.history(stock["id"], date, HISTORY_BARS)
        if not points or len(points) < 2:
            continue
        base = {
            "id": stock["id"],
            "name": stock["name"],
            "close": stock.get("close"),
            "change_percent": stock.get("change_percent"),
            "volume": stock.get("volume"),
        }
        for t, fn in ANALYZERS.items():
            r = fn(points)
            if r:
                out[t].append({**base, **r})
    for t, rows in out.items():
        rows.sort(key=SORT_KEYS[t])
    return out


if __name__ == "__main__":
    import sys

    ap = argparse.ArgumentParser(description="技術訊號：新高突破、RSI(2) 超跌、NR7 突破")
    ap.add_argument("--date_str", type=str)
    ap.add_argument("--backfill", action="store_true")
    a = ap.parse_args()
    sc.run([sys.modules[__name__]], a.date_str, a.backfill)
