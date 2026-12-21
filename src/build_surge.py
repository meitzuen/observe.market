"""飆股篩選：近一年內符合五個飆股條件的普通股，寫成 docs/data/surge/screen.json。

讀 docs/data/{twse,tpex}/daily_price/*.json（最近 ``KEEP_DAYS + WARMUP`` 個交易日），
逐檔逐日判斷下列條件，記下每個條件成立的日期與數值，前端（docs/surge.html）
再依期間（近 5／20／60 日、今年、近一年）與條件組合篩選。

條件（門檻都在 RULES，前端說明也照這份）：

- c1 連續三根漲停：連續 ≥ 3 個交易日收在漲停（漲幅 ≥ 9.4% 且收盤 = 最高價）。
  記在第 3、4、5…根漲停那天，值 = 目前連板數。
- c2 一個月漲幅 > 50%：今天收盤相對前 20 個交易日（約一個月）內最低收盤漲幅 > 50%。
- c3 三個月翻倍：今天收盤相對前 60 個交易日（約三個月）內最低收盤漲幅 ≥ 100%。
- c4 爆量長紅：成交量 ≥ 前 20 日均量 × 5，漲幅 ≥ 7%，成交金額 ≥ 5,000 萬元。值 = 量比。
- c5 創高多頭：收盤創近 250 日新高（資料不足時用全部可得資料，至少 60 日），
  且 MA5 > MA10 > MA20 > MA60（多頭排列）。值 = 收盤高於 MA60 的幅度。

價格處理：日 K 是原始價（沒有還原權息）。報酬用「還原收盤」：前一列是前一個
交易日時用交易所的 change_percent（對參考價，除權息日不會變成大跌）；中間缺資料
（停牌、缺檔）時改用原始收盤價相除。漲停判斷用 change_percent 和原始高收。

用法：
    python src/build_surge.py                  # 寫 docs/data/surge/screen.json
    python src/build_surge.py --data_dir X --out Y
"""

import argparse
import json
import math
import os
import re
from collections import defaultdict

MARKETS = ("twse", "tpex")
STOCK_ID = re.compile(r"^(?!00)\d{4}$")
DATE_FILE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.json$")

KEEP_DAYS = 250  # 輸出最近幾個交易日內的訊號
WARMUP = 70  # 之前多讀幾天，讓 20／60 日視窗與 MA60 在輸出期間一開始就有值

RULES = {
    "limit_up_pct": 9.4,  # change_percent ≥ 9.4 且收盤 = 最高 → 漲停
    "limit_up_streak": 3,
    "month_days": 20,
    "month_gain": 0.5,
    "quarter_days": 60,
    "quarter_gain": 1.0,
    "vol_avg_days": 20,
    "vol_ratio": 5.0,
    "vol_pct": 7.0,
    "vol_min_amount": 50_000_000,
    "high_days": 250,
    "high_min_days": 60,
    "ma": (5, 10, 20, 60),
}
KEYS = ("c1", "c2", "c3", "c4", "c5")


def _load_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _num(v):
    return float(v) if isinstance(v, (int, float)) and math.isfinite(v) else None


def load_market(data_dir, market, n_days):
    """最近 ``n_days`` 個交易日 → (dates, {id: [row, ...]})，row 依日期升冪。"""
    price_dir = os.path.join(data_dir, market, "daily_price")
    if not os.path.isdir(price_dir):
        return [], {}
    dates = sorted(m.group(1) for f in os.listdir(price_dir) if (m := DATE_FILE.match(f)))
    dates = dates[-n_days:]
    series = defaultdict(list)
    for d in dates:
        for r in _load_json(os.path.join(price_dir, f"{d}.json"), []) or []:
            sid = str(r.get("id", ""))
            if not STOCK_ID.match(sid):
                continue
            o, h, lo, c = (_num(r.get(k)) for k in ("open", "high", "low", "close"))
            v = _num(r.get("volume"))
            if not (o and h and lo and c) or min(o, h, lo, c) <= 0 or v is None or v <= 0:
                continue  # 沒成交
            series[sid].append(
                {
                    "date": d,
                    "name": r.get("name") or sid,
                    "high": h,
                    "close": c,
                    "volume": v,
                    "pct": _num(r.get("change_percent")),
                }
            )
    return dates, series


def adjusted_closes(rows, cal_pos):
    """還原收盤序列（第一列 = 原始收盤），見模組說明。"""
    adj = []
    for i, r in enumerate(rows):
        if i == 0:
            adj.append(r["close"])
            continue
        prev = rows[i - 1]
        consecutive = cal_pos[r["date"]] - cal_pos[prev["date"]] == 1
        if consecutive and r["pct"] is not None:
            ret = r["pct"] / 100
        else:
            ret = r["close"] / prev["close"] - 1
        adj.append(adj[-1] * (1 + ret))
    return adj


def is_limit_up(r):
    return r["pct"] is not None and r["pct"] >= RULES["limit_up_pct"] and r["close"] >= r["high"] - 1e-9


def _ma(vals, i, n):
    if i + 1 < n:
        return None
    return sum(vals[i + 1 - n : i + 1]) / n


def _gain(c, adj, i, n):
    """收盤相對前 n 列內最低還原收盤的漲幅（%，一位小數）；前面不足 5 列回傳 None。"""
    if i < 5:
        return None
    lo = min(adj[max(0, i - n) : i])
    return round((c / lo - 1) * 100, 1)


def scan_stock(rows, cal_pos, out_from):
    """回傳 {key: [(date, value), ...]}，只含 date >= out_from 的訊號。"""
    R = RULES
    adj = adjusted_closes(rows, cal_pos)
    ev = {k: [] for k in KEYS}
    streak = 0
    for i, r in enumerate(rows):
        consecutive = i > 0 and cal_pos[r["date"]] - cal_pos[rows[i - 1]["date"]] == 1
        if is_limit_up(r):
            streak = streak + 1 if consecutive else 1
        else:
            streak = 0
        if r["date"] < out_from:
            continue
        d = r["date"]
        c = adj[i]

        if streak >= R["limit_up_streak"]:
            ev["c1"].append((d, streak))

        # change_percent 只到小數兩位，連乘有誤差：用四捨五入到 0.1% 的漲幅比門檻
        g20 = _gain(c, adj, i, R["month_days"])
        if g20 is not None and g20 > R["month_gain"] * 100:
            ev["c2"].append((d, g20))

        g60 = _gain(c, adj, i, R["quarter_days"])
        if g60 is not None and g60 >= R["quarter_gain"] * 100:
            ev["c3"].append((d, g60))

        n = R["vol_avg_days"]
        if i >= n and r["pct"] is not None:
            avg = sum(x["volume"] for x in rows[i - n : i]) / n
            ratio = r["volume"] / avg if avg > 0 else 0
            if (
                ratio >= R["vol_ratio"]
                and r["pct"] >= R["vol_pct"]
                and r["close"] * r["volume"] >= R["vol_min_amount"]
            ):
                ev["c4"].append((d, round(ratio, 1)))

        if i >= R["high_min_days"]:
            prior = adj[max(0, i - R["high_days"] + 1) : i]
            mas = [_ma(adj, i, k) for k in R["ma"]]
            if c > max(prior) and all(m is not None for m in mas) and all(a > b for a, b in zip(mas, mas[1:])):
                ev["c5"].append((d, round((c / mas[-1] - 1) * 100, 1)))
    return ev, adj


def build(data_dir, keep_days=KEEP_DAYS):
    per_market = {m: load_market(data_dir, m, keep_days + WARMUP) for m in MARKETS}
    # 交易日曆 = 兩個市場 daily_price 日期的聯集
    calendar = sorted({d for dates, _ in per_market.values() for d in dates})
    if not calendar:
        return None
    cal_pos = {d: i for i, d in enumerate(calendar)}
    out_dates = calendar[-keep_days:]
    out_from = out_dates[0]
    out_pos = {d: i for i, d in enumerate(out_dates)}
    last = calendar[-1]
    year_start = next((d for d in calendar if d[:4] == last[:4]), last)

    stocks = []
    for market, (_, series) in per_market.items():
        for sid, rows in series.items():
            ev, adj = scan_stock(rows, cal_pos, out_from)
            if not any(ev.values()):
                continue
            r = rows[-1]
            i = len(rows) - 1
            # 今年漲幅：今年第一個有成交的交易日前一列（去年最後收盤）為基準；沒有則用今年第一列
            yi = next((k for k, x in enumerate(rows) if x["date"] >= year_start), None)
            ytd = None
            if yi is not None:
                base = adj[yi - 1] if yi > 0 else adj[yi]
                ytd = round((adj[i] / base - 1) * 100, 1)
            base20 = adj[max(0, i - 20)]
            hi = max(adj[max(0, i - RULES["high_days"] + 1) :])
            amt = [x["close"] * x["volume"] for x in rows[-20:]]
            stocks.append(
                {
                    "id": sid,
                    "name": r["name"],
                    "market": market,
                    "date": r["date"],
                    "close": r["close"],
                    "pct": r["pct"],
                    "ret20": round((adj[i] / base20 - 1) * 100, 1),
                    "ytd": ytd,
                    "off_high": round((adj[i] / hi - 1) * 100, 1),
                    "amount20": round(sum(amt) / len(amt)),
                    "ev": {k: [[out_pos[d], v] for d, v in lst] for k, lst in ev.items() if lst},
                }
            )
    stocks.sort(key=lambda s: s["id"])
    return {
        "asof": last,
        "year_start": year_start,
        "dates": out_dates,
        "rules": {k: list(v) if isinstance(v, tuple) else v for k, v in RULES.items()},
        "stocks": stocks,
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--data_dir", default=os.path.join(root, "docs", "data"))
    ap.add_argument("--out", help="預設 {data_dir}/surge/screen.json")
    a = ap.parse_args(argv)
    res = build(a.data_dir)
    if res is None:
        print("No daily_price data, skipping.")
        return 1
    out = a.out or os.path.join(a.data_dir, "surge", "screen.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    tmp = out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, out)
    counts = {k: sum(1 for s in res["stocks"] if k in s["ev"]) for k in KEYS}
    print(f"surge screen {res['asof']}: {len(res['stocks'])} stocks, per condition {counts}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
