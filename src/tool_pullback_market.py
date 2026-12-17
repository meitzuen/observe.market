"""Run after tool_pullback_slope.py. Dates follow TWSE index sessions."""

import csv
import sys
from collections import Counter
from decimal import Decimal
from pathlib import Path
from statistics import mean, median

import strategy_common as sc
import tool_backtest as bt
import tool_pullback_timing as timing


def iso(date):
    y, m, d = map(int, date.split("/"))
    return f"{y + 1911:04d}-{m:02d}-{d:02d}"


def market_state(root):
    tw = root / "twse"
    # https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date=20251201&response=json
    prev = bt.load_json(tw / "202512_index.json")["data"]
    index = {iso(r[0]): float(r[4].replace(",", "")) for r in prev}
    index.update({iso(r["date"]): r["index"] for r in bt.load_json(tw / "index_history.json")})
    days = sorted(index)
    bt.DATA = str(root)
    valid = set(days)
    total, above = Counter(), Counter()
    for market in bt.MARKETS:
        dates, series = bt.load_prices(market)
        valid.intersection_update(dates[19:])
        for stock, bars in series.items():
            if not sc.is_common_stock(stock):
                continue
            window = []
            for i, day in enumerate(dates):
                if i not in bars:
                    window.clear()
                    continue
                close = round(bars[i][3] * 100)
                window.append(close)
                if len(window) >= 20:
                    total[day] += 1
                    above[day] += close * 20 > sum(window[-20:])
    breadth = {d: above[d] / total[d] for d in valid if total[d]}
    states = {}
    for i in range(59, len(days)):
        day = days[i]
        values = [index[d] for d in days[i-59:i+1]]
        ma20, ma60 = mean(values[-20:]), mean(values)
        b, lag = breadth.get(day), breadth.get(days[i-5])
        states[day] = dict(
            taiex=index[day], ma20=ma20, ma60=ma60, breadth=b, lag5=lag,
            weak=index[day] < ma60, common=b is not None and lag is not None,
            strict=all(d in breadth for d in days[i-24:i+1]),
            M0=True, M1=index[day] > ma20, M2=index[day] > ma60, M3=ma20 > ma60,
            M4=None if b is None else b >= 0.50, M5=None if b is None else b >= 0.60,
            M6=None if b is None or lag is None else b > lag,
        )
    return states


def report(rows):
    for pool in ("V3", "A"):
        for hold in timing.HOLDS:
            group = [r for r in rows if r["hold"] == hold and (pool == "V3" or r["candidate"])]
            for sample in ("full", "common", "strict", "single"):
                base = [r for r in group if sample in ("full", "single") or r[sample]]
                for j in range(7):
                    key = f"M{j}"
                    selected = [r for r in base if r[key]]
                    if sample == "single":
                        selected = list(timing.independent(selected))
                    for regime in ("all", "weak", "late"):
                        subset = [r for r in selected if regime == "all" or r[regime]]
                        net = sorted(r["net"] for r in subset)
                        yield dict(pool=pool, hold=hold, sample=sample, rule=key, regime=regime,
                                   n=len(net), days=len({r["signal"] for r in subset}),
                                   unavailable=sum(r[key] is None for r in base
                                                   if regime == "all" or r[regime]),
                                   ev=mean(net) if net else None, median=median(net) if net else None,
                                   win=mean(x > 0 for x in net) if net else None,
                                   excess=mean(r["excess"] for r in subset) if net else None,
                                   drop_top2=mean(net[:-2]) if len(net) > 2 else None)


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(bt.DATA) / "research"
    states = market_state(root)
    with (root / "slope_trades.csv").open(encoding="utf-8-sig", newline="") as f:
        rows = [dict(r, **states[r["signal"]], hold=int(r["hold"]), net=float(r["net"]),
                     excess=float(r["excess"]), late=r["signal"] >= "2026-07-01",
                     candidate=120 <= Decimal(r["slope_bp"]) < 150) for r in csv.DictReader(f)]
    timing.save(root / "market_trades.csv", rows)
    timing.save(root / "market_summary.csv", list(report(rows)))
