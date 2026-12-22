"""每檔普通股的市值，寫成 docs/data/market_cap.json，給產業分類頁標龍頭股。

市值 = 發行股數 × 收盤價。

- 發行股數用集保戶股權分散表的合計股數（tdcc/weekly/{date}.json 的 shares，每週更新），
  不用「股本 ÷ 10 元」：面額不是 10 元的公司（股名帶 * 者）用股本換算會差好幾倍。
  集保合計不含沒有送存集保的股票，所以少數公司會略低於實際發行股數。
- 收盤價用兩個市場 daily_price 最近 ``PRICE_DAYS`` 個交易日內最後一次有成交的收盤，
  停牌幾天的股票才不會從排名消失。

輸出：{"asOf": 價格日期, "sharesDate": 股數日期, "caps": {代號: 市值（億元）}}

用法：
    python src/build_market_cap.py
    python src/build_market_cap.py --data_dir X
"""

import argparse
import json
import os
import re

MARKETS = ("twse", "tpex")
STOCK_ID = re.compile(r"^[1-9]\d{3}$")
DATE_FILE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.json$")
PRICE_DAYS = 10


def _load_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _dated_files(path):
    """[(日期, 檔案路徑)]，舊到新；資料夾不存在回傳 []。"""
    if not os.path.isdir(path):
        return []
    return [(m.group(1), os.path.join(path, f)) for f in sorted(os.listdir(path)) if (m := DATE_FILE.match(f))]


def load_shares(data_dir):
    """最新一份讀得到的週檔 → (日期, {代號: 股數})。"""
    for day, path in reversed(_dated_files(os.path.join(data_dir, "tdcc", "weekly"))):
        stocks = (_load_json(path) or {}).get("stocks") or {}
        shares = {c: r["shares"] for c, r in stocks.items() if STOCK_ID.match(c) and r.get("shares")}
        if shares:
            return day, shares
    return None, {}


def load_closes(data_dir, days=PRICE_DAYS):
    """(最新交易日, {代號: 最近一次收盤})。"""
    latest, closes = None, {}
    for market in MARKETS:
        for day, path in _dated_files(os.path.join(data_dir, market, "daily_price"))[-days:]:
            latest = max(latest or day, day)
            for row in _load_json(path) or []:
                sid, close = str(row.get("id", "")), row.get("close")
                if STOCK_ID.match(sid) and isinstance(close, (int, float)) and close > 0:
                    closes[sid] = close
    return latest, closes


def build(data_dir):
    shares_date, shares = load_shares(data_dir)
    as_of, closes = load_closes(data_dir)
    caps = {sid: round(shares[sid] * closes[sid] / 1e8, 2) for sid in sorted(shares.keys() & closes.keys())}
    if not caps:
        return None
    return {"asOf": as_of, "sharesDate": shares_date, "caps": caps}


def main(argv=None):
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data_dir", default=os.path.join(root, "docs", "data"))
    a = ap.parse_args(argv)
    res = build(a.data_dir)
    if res is None:
        print("No TDCC shares or daily_price data, skipping.")
        return 1
    out = os.path.join(a.data_dir, "market_cap.json")
    with open(out + ".tmp", "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(out + ".tmp", out)
    print(f"market cap {res['asOf']} (shares {res['sharesDate']}): {len(res['caps'])} stocks")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
