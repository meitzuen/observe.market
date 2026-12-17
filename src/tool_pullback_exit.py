"""Compare matched Q4/Q5 trades from tool_pullback_volume.py at two horizons."""

import csv
import sys
from pathlib import Path
from statistics import mean, median

import tool_backtest as bt
import tool_pullback_timing as timing


def atr14(bars, signal):
    ranges = []
    for i in range(signal - 13, signal + 1):
        _, high, low, _, _ = bars[i]
        prev = bars[i-1][3]
        ranges.append(max(high, prev) - min(low, prev))
    return mean(ranges)


def exits(bars, signal, cap):
    start = signal + 1
    entry = bars[start][0]
    distance = 2 * atr14(bars, signal)
    peak = entry
    result = {f"fixed_{h}": (start+h, "close", None) for h in timing.HOLDS if h <= cap}
    for j in range(start, start + cap):
        peak = max(peak, bars[j][1])
        close = bars[j][3]
        levels = {
            "ma20": mean(bars[k][3] for k in range(j-19, j+1)),
            "signal_low": bars[signal][2],
            "atr_stop": entry - distance,
            "trailing": peak - distance if peak >= entry + distance else None,
        }
        for rule, level in levels.items():
            if level is not None and close < level:
                result.setdefault(rule, (j+1, "open", level))
    for rule in levels:
        result.setdefault(rule, (start+cap, "cap_close", None))
    return result


def simulate(root):
    bt.DATA = str(root)
    with (root / "volume_trades.csv").open(encoding="utf-8-sig", newline="") as f:
        trades = [r for r in csv.DictReader(f) if r["candidate"] == r["M1"] == "True"
                  and float(r["volume_pct"]) <= 60]
    baseline = {(r["market"], r["stock"], r["signal"], int(r["hold"])): float(r["net"])
                for r in trades}
    for market in bt.MARKETS:
        dates, series = bt.load_prices(market)
        index = {d: i for i, d in enumerate(dates)}
        for r in trades:
            cap = int(r["hold"])
            if cap not in (20, 40) or r["market"] != market:
                continue
            code = r["stock"]
            bars = series[code]
            i = index[r["signal"]]
            start = i+1
            entry = bars[start][0]
            for rule, (end, fill, level) in exits(bars, i, cap).items():
                price = bars[end][0 if fill == "open" else 3]
                net = price/entry - 1 - timing.COST
                if rule.startswith("fixed") and net != baseline[market, code, dates[i], end-start]:
                    raise ValueError("Fixed returns differ from the volume study")
                yield dict(cap=cap, rule=rule, market=market, stock=code, signal=dates[i],
                           entry=dates[start], entry_price=entry, volume_pct=r["volume_pct"],
                           atr14=atr14(bars, i), trigger=dates[end-1] if fill == "open" else None,
                           level=level, exit=dates[end], fill=fill, price=price, days=end-start,
                           net=net, complete=r["complete"],
                           limit_gap=fill == "open" and price/bars[end-1][3]-1 <= -bt.LIMIT_PCT)


def report(rows):
    for pool, limit in (("Q4", 60), ("Q5", 40)):
        for cap, rule in sorted({(r["cap"], r["rule"]) for r in rows}):
            sample = [r for r in rows if r["cap"] == cap and r["rule"] == rule
                      and float(r["volume_pct"]) <= limit]
            if not sample:
                continue
            net = sorted(r["net"] for r in sample)
            clean = [r["net"] for r in sample if r["complete"] == "True"]
            yield dict(pool=pool, cap=cap, rule=rule, n=len(net), ev=mean(net), median=median(net),
                       win=mean(x > 0 for x in net), worst=min(net), avg_days=mean(r["days"] for r in sample),
                       triggered=sum(r["fill"] == "open" for r in sample),
                       drop_top2=mean(net[:-2]) if len(net)>2 else None,
                       complete_ev=mean(clean) if clean else None)


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(bt.DATA) / "research"
    rows = list(simulate(root))
    timing.save(root / "exit_trades.csv", rows)
    timing.save(root / "exit_summary.csv", list(report(rows)))
