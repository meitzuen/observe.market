"""Run after tool_pullback_market.py with the same research directory."""

import csv
import sys
from pathlib import Path
from statistics import mean, median

import tool_backtest as bt
import tool_pullback_timing as timing

LIMITS = (120, 100, 80, 60, 40, 30)


def interval(pct):
    lower = 0
    for upper in reversed(LIMITS):
        if pct <= upper:
            return f"({lower},{upper}]"
        lower = upper
    return f">{lower}"


def load(root):
    bt.DATA = str(root)
    with (root / "market_trades.csv").open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    for market in bt.MARKETS:
        dates, series = bt.load_prices(market)
        index = {d: i for i, d in enumerate(dates)}
        for r in rows:
            if r["market"] != market:
                continue
            bars = series[r["stock"]]
            i = index[r["signal"]]
            h = int(r["hold"])
            net = bt.trade_return(bars, i, "next_open", h, 1) - timing.COST
            if net != float(r["net"]) or dates[i+1] != r["entry"] or dates[i+1+h] != r["exit"]:
                raise ValueError("Regenerate upstream trades for this price history")
            volume = bars[i][4]
            total = sum(bars[j][4] for j in range(i - 19, i + 1))
            pct = 2000 * volume / total
            yield dict(r, hold=h, net=net, excess=float(r["excess"]), volume=volume,
                       avg20=total/20, volume_pct=pct, band=interval(pct))


def report(rows, bands=False):
    pools = {"V3": rows, "A": [r for r in rows if r["candidate"] == "True"]}
    pools["A+M1"] = [r for r in pools["A"] if r["M1"] == "True"]
    for pool, trades in pools.items():
        for hold in timing.HOLDS:
            base = [r for r in trades if r["hold"] == hold]
            if bands:
                groups = {interval(x): [r for r in base if r["band"] == interval(x)]
                          for x in (*reversed(LIMITS), 121)}
            else:
                groups = {"Q0": base}
                for i, limit in enumerate(LIMITS, 1):
                    groups[f"Q{i}"] = [r for r in base if r["volume_pct"] <= limit]
            for rule, selected in groups.items():
                for mode, sample in (
                    ("all", selected), ("single", list(timing.independent(selected))),
                    ("late", [r for r in selected if r["late"] == "True"]),
                    ("complete", [r for r in selected if r["complete"] == "True"]),
                ):
                    net = sorted(r["net"] for r in sample)
                    yield dict(pool=pool, hold=hold, rule=rule, mode=mode, n=len(net),
                               days=len({r["signal"] for r in sample}),
                               ev=mean(net) if net else None, median=median(net) if net else None,
                               win=mean(x > 0 for x in net) if net else None,
                               excess=mean(r["excess"] for r in sample) if net else None,
                               drop_top2=mean(net[:-2]) if len(net) > 2 else None)


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(bt.DATA) / "research"
    trades = list(load(root))
    timing.save(root / "volume_trades.csv", trades)
    timing.save(root / "volume_summary.csv", list(report(trades)))
    timing.save(root / "volume_intervals.csv", list(report(trades, bands=True)))
