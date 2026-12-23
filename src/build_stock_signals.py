"""個股頁「訊號總覽」：把各策略每天一檔的訊號，整理成按股票查的一份小檔。

讀 docs/data/{market}/{strategy}/{date}.json，輸出 docs/data/{market}/stock_signals.json：

    {"dates": [最近 20 個交易日，升冪],
     "stocks": {"2379": {"vcp": {"t": [18], "on": 1}}}}

- ``t``：觸發日在 ``dates`` 的索引。連續符合只算第一天，中斷後再出現算新的一次。
- ``on``：最新一天是否符合（1／0）。
- 只收視窗內至少觸發過一次，或最新一天仍符合的策略。
- 頭肩型態與回測一致，只算突破（跌破）頸線當天。
- 交易日以 daily_price 為準；沒有 daily_price 的日子不列入。
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import strategy_common as sc  # noqa: E402

WINDOW = 20

# 前端 docs/assets/stock-signals.js 的 STRATEGIES 要有同一組代號
TYPES = (
    "gap_jump",
    "gap_drop",
    "vcp",
    "hs_bottom",
    "hs_top",
    "vol_candle_red",
    "vol_candle_black",
    "xiaoge_long",
    "xiaoge_short",
    "bollinger_pullback",
    "bollinger_squeeze",
    "new_high_breakout",
    "rsi2_oversold",
    "nr7_breakout",
    "momentum_trend",
    "momentum_breakout",
    "momentum_volume_a",
    "momentum_volume_b",
    "momentum_meanrev",
)


def keep(sig_type, row):
    if sig_type in ("hs_bottom", "hs_top"):
        return row.get("status") == "breakout" and row.get("days_since_cross") == 0
    return True


def trading_dates(market_dir):
    try:
        names = os.listdir(os.path.join(market_dir, "daily_price"))
    except OSError:
        return []
    return sorted(n[:-5] for n in names if n.endswith(".json"))


def build(market_dir, window=WINDOW):
    """回傳輸出內容；沒有交易日資料時回傳 None。"""
    # 多讀視窗前一天，才知道視窗第一天是新觸發還是延續
    all_dates = trading_dates(market_dir)[-(window + 1) :]
    if not all_dates:
        return None
    dates = all_dates[-window:]
    lead = len(all_dates) - len(dates)
    stocks = {}
    for sig_type in TYPES:
        hits = {}
        for i, d in enumerate(all_dates):
            for r in sc.load_json(os.path.join(market_dir, sig_type, f"{d}.json"), []) or []:
                if keep(sig_type, r):
                    hits.setdefault(str(r["id"]), set()).add(i - lead)
        for sid, idx in hits.items():
            trig = sorted(i for i in idx if i >= 0 and i - 1 not in idx)
            on = int(len(dates) - 1 in idx)
            if trig or on:
                stocks.setdefault(sid, {})[sig_type] = {"t": trig, "on": on}
    return {"dates": dates, "stocks": dict(sorted(stocks.items()))}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data_dir", default=sc.default_data_dir())
    a = ap.parse_args(argv)
    for market in sc.MARKETS:
        market_dir = os.path.join(a.data_dir, market)
        out = build(market_dir)
        if out is None:
            print(f"{market}: 沒有 daily_price，略過")
            continue
        with open(os.path.join(market_dir, "stock_signals.json"), "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
        print(f"{market}: {out['dates'][0]} ~ {out['dates'][-1]}，{len(out['stocks'])} 檔有訊號")


if __name__ == "__main__":
    main()
