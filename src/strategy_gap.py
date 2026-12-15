"""跳空缺口：當天整根 K 棒都在前一天的區間之外。

- 向上跳空（gap_jump）：今日最低價 > 昨日最高價（缺口到收盤都沒有回補）
- 向下跳空（gap_drop）：今日最高價 < 昨日最低價

只看普通股、當日成交金額 >= ``strategy_common.MIN_AMOUNT``。
另附量比（今日量 / 前 5 日均量）與開盤跳空幅度，方便前端排序。

輸出 ``docs/data/{market}/gap_jump/{date}.json`` 與 ``gap_drop/{date}.json``。
"""

import argparse

import strategy_common as sc

TYPES = ("gap_jump", "gap_drop")
VOL_LOOKBACK = 5


def _pct(a, b):
    return round((a / b - 1) * 100, 2) if b else 0


def analyze(today, prev, prev_vols):
    """today/prev 為 daily_price 列。回傳 ("gap_jump"|"gap_drop", row) 或 None。"""
    o, h, l, c = (today.get(k) for k in ("open", "high", "low", "close"))
    ph, pl, pc = (prev.get(k) for k in ("high", "low", "close"))
    if not all(isinstance(x, (int, float)) and x > 0 for x in (o, h, l, c, ph, pl, pc)):
        return None
    if l > ph:
        kind, edge, gap = "gap_jump", ph, l - ph
    elif h < pl:
        kind, edge, gap = "gap_drop", pl, h - pl
    else:
        return None
    vol = today.get("volume") or 0
    avg = sum(prev_vols) / len(prev_vols) if prev_vols else 0
    row = {
        "id": today["id"],
        "name": today.get("name"),
        "today_close": c,
        "open": o,
        "high": h,
        "low": l,
        "prev_high" if kind == "gap_jump" else "prev_low": edge,
        "diff": round(c - pc, 2),
        "ratio": _pct(c, pc),
        "gap_diff": round(gap, 2),
        "gap_ratio": round(gap / edge * 100, 2),
        "open_gap_ratio": _pct(o, pc),
        "volume": vol,
        "vol_ratio": round(vol / avg, 2) if avg > 0 else None,
    }
    return kind, row


def scan(md, date, ctx=None):
    prev_dates = md.prev_dates(date, VOL_LOOKBACK)
    if not prev_dates:
        return None
    prev_rows = [{r["id"]: r for r in md.day_rows(d)} for d in prev_dates]
    prev = prev_rows[-1]
    out = {t: [] for t in TYPES}
    for s in md.day_rows(date):
        p = prev.get(s["id"])
        if p is None or not sc.is_liquid(s):
            continue
        vols = [r[s["id"]].get("volume") or 0 for r in prev_rows if s["id"] in r]
        res = analyze(s, p, vols)
        if res:
            out[res[0]].append(res[1])
    out["gap_jump"].sort(key=lambda r: -r["gap_ratio"])
    out["gap_drop"].sort(key=lambda r: r["gap_ratio"])
    return out


if __name__ == "__main__":
    import sys

    ap = argparse.ArgumentParser(description="Run Gap strategies.")
    ap.add_argument("--date_str", type=str, help="Date string in YYYY-MM-DD format")
    ap.add_argument("--backfill", action="store_true", help="重算所有歷史日期")
    a = ap.parse_args()
    sc.run([sys.modules[__name__]], a.date_str, a.backfill)
