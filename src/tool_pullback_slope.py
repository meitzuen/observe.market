"""Run after tool_pullback_timing.py with the same daily prices and output root."""

import csv
import sys
from decimal import Decimal
from pathlib import Path

import tool_backtest as bt
import tool_pullback_timing as timing

THRESHOLDS = {
    "V3": None, "V3.1": 0, "V3.2": 20, "V3.3": 40, "V3.4": 60, "V3.5": 80,
    "V3.6": 100, "V3.7": 120, "V3.8": 150, "V3.9": 200, "V3.10": 250,
}


def interval(bp):
    if bp <= 0:
        return "<=0%"
    lower = 0
    for upper in sorted(t for t in THRESHOLDS.values() if t):
        if bp < upper:
            left = "[" if lower else "("
            return f"{left}{lower/100:.1f}%,{upper/100:.1f}%)"
        lower = upper
    return f">={lower/100:.1f}%"


def slope_bp(bars, i):
    # MA20 changes only by the newest close minus the outgoing close, divided by 20.
    closes = [Decimal(str(bars[j][3])) for j in range(i - 20, i + 1)]
    return (closes[-1] - closes[0]) * 10000 / sum(closes[:-1])


def qualifies(bp, threshold):
    if threshold is None:
        return True
    return bp > 0 if threshold == 0 else bp >= threshold


def load_v3(root):
    with (root / "trades.csv").open(encoding="utf-8-sig", newline="") as f:
        rows = [r for r in csv.DictReader(f) if r["version"] == "V3"]
    bt.DATA = str(root)
    for market in bt.MARKETS:
        dates, series = bt.load_prices(market)
        index = {date: i for i, date in enumerate(dates)}
        for r in rows:
            if r["market"] != market:
                continue
            i = index[r["signal"]]
            bars = series[r["stock"]]
            h = int(r["hold"])
            net = bt.trade_return(bars, i, "next_open", h, 1) - timing.COST
            if net != float(r["net"]) or dates[i+1+h] != r["exit"] or dates[i+1] != r["entry"]:
                raise ValueError("Prices differ from trades.csv. Regenerate the timing study.")
            yield dict(r, hold=h, net=net, excess=float(r["excess"]),
                       complete=r["complete"] == "True", slope_bp=slope_bp(bars, i))


def summary(rows, *, intervals=False):
    groups = {}
    if intervals:
        for r in sorted(rows, key=lambda row: row["slope_bp"]):
            groups.setdefault(interval(r["slope_bp"]), []).append(r)
    else:
        for version, threshold in THRESHOLDS.items():
            groups[version] = [r for r in rows if qualifies(r["slope_bp"], threshold)]
    for version, group in groups.items():
        subset = [dict(r, version=version) for r in group]
        for result in timing.summarize(subset, (version,)):
            yield result
            if result["mode"] == "all":
                for label, early in (("before_july", True), ("from_july", False)):
                    part = [r for r in subset if (r["signal"] < "2026-07-01") == early
                            and r["hold"] == result["hold"]]
                    if part:
                        yield dict(next(timing.summarize(part, (version,))), mode=label)


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(bt.DATA) / "research"
    trades = list(load_v3(root))
    timing.save(root / "slope_trades.csv", trades)
    timing.save(root / "slope_summary.csv", list(summary(trades)))
    timing.save(root / "slope_intervals.csv", list(summary(trades, intervals=True)))
