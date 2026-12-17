"""Run python src/tool_pullback_timing.py [root containing twse,tpex daily_price dirs]."""

import csv
import statistics
import sys
from pathlib import Path

import strategy_bollinger as bb
import strategy_common as sc
import tool_backtest as bt

HOLDS = (5, 10, 20, 40)
COST = bt.round_trip_cost(1, "next_open", 0.001425, 0.003, 0.001, 0.0015)


def variants(r, date):
    if not r or r["zone"] != "upper" or r["inZoneRatio"] < bb.DEFAULTS["minInZone"]:
        return []
    versions = ["V0"] if r["qualified"] else []
    tests = r["supportDates"]
    if tests and tests[-1] == date:
        if len(tests) == 1:
            versions.append("V3")
        else:
            versions.append("V1")
            if len(tests) == 2:
                versions.append("V2")
    return versions


def signals(dates, bars):
    pending = None
    for i in range(38, len(dates)):
        if i not in bars:
            pending = None
            continue
        _, high, _, close, vol = bars[i]
        liquid = close * vol >= sc.MIN_AMOUNT
        if pending:
            start, level = pending
            if i - start > 20:
                pending = None
            elif close > level:
                if liquid:
                    yield "V4", i, start
                pending = None
        if not liquid or not all(j in bars for j in range(i - 38, i + 1)):
            continue
        window = [
            dict(date=dates[j], high=bars[j][1], low=bars[j][2], close=bars[j][3])
            for j in range(i - 38, i + 1)
        ]
        r = bb.analyze(window, include_dates=True)
        for version in variants(r, dates[i]):
            if version == "V1":
                pending = i, high
            yield version, i, i


def trades(data, calendar):
    for market, (dates, series) in data.items():
        pos = [calendar[d] for d in dates]
        baseline = {}
        for stock, bars in series.items():
            if not sc.is_common_stock(stock):
                continue
            for version, i, origin in signals(dates, bars):
                for h in HOLDS:
                    end = i + 1 + h
                    ret = bt.trade_return(bars, i, "next_open", h, 1)
                    if ret is None:
                        continue
                    if (i, h) not in baseline:
                        baseline[i, h] = bt.baseline(series, i, "next_open", h, sc.MIN_AMOUNT)
                    first = origin - 38
                    complete = pos[end] - pos[first] == end - first
                    yield dict(market=market, stock=stock, version=version, hold=h,
                               setup=dates[origin], signal=dates[i], entry=dates[i+1],
                               exit=dates[end], net=ret-COST, excess=ret-COST-baseline[i, h],
                               complete=complete)


def independent(rows):
    exits = {}
    for r in sorted(rows, key=lambda x: x["entry"]):
        key = r["market"], r["stock"]
        if r["entry"] > exits.get(key, ""):
            exits[key] = r["exit"]
            yield r


def summarize(rows, versions=("V0", "V1", "V2", "V3", "V4")):
    for h in HOLDS:
        for version in versions:
            group = [r for r in rows if r["hold"] == h and r["version"] == version]
            for mode, sample in (("all", group), ("single", list(independent(group))),
                                 ("complete", [r for r in group if r["complete"]])):
                net = [r["net"] for r in sample]
                if not net:
                    continue
                wins = [x for x in net if x > 0]
                losses = [-x for x in net if x < 0]
                ratio = statistics.mean(wins)/statistics.mean(losses) if wins and losses else None
                yield dict(mode=mode, hold=h, version=version, n=len(net),
                           days=len({r["signal"] for r in sample}),
                           mean=statistics.mean(net), median=statistics.median(net),
                           win=len(wins)/len(net), payoff=ratio,
                           excess=statistics.mean(r["excess"] for r in sample))


def save(path, rows):
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(bt.DATA) / "research"
    bt.DATA = str(root)
    data = {m: bt.load_prices(m) for m in bt.MARKETS}
    calendar = sorted({d for dates, _ in data.values() for d in dates})
    rows = list(trades(data, {d: i for i, d in enumerate(calendar)}))
    save(root / "trades.csv", rows)
    save(root / "summary.csv", list(summarize(rows)))
