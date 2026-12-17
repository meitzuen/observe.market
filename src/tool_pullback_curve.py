"""Matched holding-period curves. Run after tool_pullback_exit.py."""

import csv
import sys
from pathlib import Path
from statistics import mean, median

import tool_backtest as bt
import tool_pullback_timing as timing


def path_metrics(bars, start, cap):
    entry = bars[start][0]
    high = low = entry
    for day in range(cap + 1):
        _, h, l, close, _ = bars[start + day]
        high, low = max(high, h), min(low, l)
        if day:
            yield dict(day=day, net=close / entry - 1 - timing.COST,
                       mfe=high / entry - 1, mae=low / entry - 1,
                       giveback=(high - close) / entry)


def paths(root):
    bt.DATA = str(root)
    with (root / "exit_trades.csv").open(encoding="utf-8-sig", newline="") as f:
        refs = [r for r in csv.DictReader(f) if r["rule"].startswith("fixed_")]
    for market in bt.MARKETS:
        dates, series = bt.load_prices(market)
        idx = {d: i for i, d in enumerate(dates)}
        for r in refs:
            if r["market"] != market or r["days"] != r["cap"]:
                continue
            start = idx[r["entry"]]
            bars = series[r["stock"]]
            caps = [int(r["cap"])]
            if caps == [20] and bt.trade_return(bars, start-1, "next_open", 23, 1) is not None:
                caps.append(23)
            for cap in caps:
                yield from make_path(r, refs, market, dates, bars, start, cap)


def make_path(r, refs, market, dates, bars, start, cap):
    for metrics in path_metrics(bars, start, cap):
        day = metrics["day"]
        if day in timing.HOLDS:
            ref = next(x for x in refs if x["market"] == market and x["stock"] == r["stock"]
                       and x["entry"] == r["entry"] and x["cap"] == r["cap"]
                       and int(x["days"]) == day)
            if metrics["net"] != float(ref["net"]) or dates[start+day] != ref["exit"]:
                raise ValueError("Price history differs from exit_trades.csv")
        yield dict(cap=cap, market=market, stock=r["stock"], signal=r["signal"],
                   entry=r["entry"], exit=dates[start+day], q5=float(r["volume_pct"]) <= 40,
                   complete=r["complete"] == "True" if cap != 23 else None, **metrics)


def summarize(rows):
    for cap in (40, 23, 20):
        for pool in ("Q4", "Q5"):
            sample = [r for r in rows if r["cap"] == cap and (pool == "Q4" or r["q5"])]
            curve = []
            for day in range(1, cap + 1):
                group = [r for r in sample if r["day"] == day]
                net = sorted(r["net"] for r in group)
                clean = [r["net"] for r in group if r["complete"]]
                curve.append(dict(pool=pool, cap=cap, day=day, n=len(net), ev=mean(net),
                                  win=mean(x > 0 for x in net), median=median(net),
                                  mfe=mean(r["mfe"] for r in group), mae=mean(r["mae"] for r in group),
                                  giveback=mean(r["giveback"] for r in group),
                                  drop_top2=mean(net[:-2]) if len(net)>2 else None,
                                  complete_ev=mean(clean) if clean else None,
                                  worst=min(net), daily=mean(net)/day))
            for i, row in enumerate(curve):
                yield dict(row, ev5=mean(x["ev"] for x in curve[i-4:i+1]) if i>=4 else None)


def chart(rows):
    series = [[r for r in rows if r["pool"] == pool and r["cap"] == 40] for pool in ("Q4", "Q5")]
    colors = ("#00766f", "#c3501c")
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 1050" width="1120" height="1050">',
           '<rect width="100%" height="100%" fill="#f6f8fa"/>',
           '<g font-family="Microsoft JhengHei, sans-serif" fill="#182e43">',
           '<text x="40" y="49" font-size="30" font-weight="bold">首次回踩月線｜持有 1–40 日</text>',
           '<text x="40" y="83" font-size="17">進場日為第 0 日　·　陰影標示第 19–23 日　·　逐筆等權</text>']
    for i, label in enumerate(("Q4 一般版 · 23 筆", "Q5 精選版 · 10 筆")):
        svg.append(f'<text x="{685+i*210}" y="55" font-size="20" font-weight="bold" fill="{colors[i]}">{label}</text>')
    panels = [("ev", "平均淨報酬", -10, 30, 10), ("median", "淨報酬中位數", -20, 30, 10),
              ("win", "勝率", 0, 100, 25), ("giveback", "平均回吐幅度", 0, 50, 10),
              ("mfe", "平均最大有利變動 MFE", 0, 50, 10), ("mae", "平均最大不利變動 MAE", -25, 0, 5)]
    for k, (key, title, lo, hi, step) in enumerate(panels):
        x, y = 89 + k%2*542, 169 + k//2*287
        svg.append(f'<text x="{x-49}" y="{y-26}" font-size="20" font-weight="bold">{title}</text>')
        svg.append(f'<rect x="{x+17.5*11.5}" y="{y}" width="57.5" height="193" fill="#dce7f5"/>')
        for tick in range(lo, hi+1, step):
            ty = y + 193*(hi-tick)/(hi-lo)
            color = "#8497aa" if tick == 0 else "#d5dfe7"
            svg.append(f'<path d="M{x},{ty}h448.5" stroke="{color}"/>')
            svg.append(f'<text x="{x-8}" y="{ty+5}" text-anchor="end" font-size="14">{tick}%</text>')
        for day in (1, 5, 10, 15, 20, 25, 30, 35, 40):
            svg.append(f'<text x="{x+(day-1)*11.5}" y="{y+215}" font-size="14" text-anchor="middle">{day}</text>')
        for group, color in zip(series, colors):
            pts = [(x+(r["day"]-1)*11.5, y+193*(hi-r[key]*100)/(hi-lo)) for r in group]
            line = " ".join(f"{a},{b:.2f}" for a,b in pts)
            svg.append(f'<polyline points="{line}" fill="none" stroke="{color}" stroke-width="3" stroke-linejoin="round"/>')
            for r, (a,b) in zip(group, pts):
                svg.append(f'<circle cx="{a}" cy="{b}" r="4" fill="transparent"><title>{r["pool"]} 第 {r["day"]} 日 {r[key]:.2%}</title></circle>')
    svg.append('<text x="40" y="1011" font-size="16">淨報酬已扣 0.785% 成本。MFE、MAE、回吐以進場價為分母，含進場日盤中高低價。Q5 是 Q4 的子集。</text></g></svg>')
    return "\n".join(svg)


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv)>1 else Path(bt.DATA) / "research"
    trades = list(paths(root))
    timing.save(root / "curve_trades.csv", trades)
    summary = list(summarize(trades))
    timing.save(root / "curve_summary.csv", summary)
    (root / "curve.svg").write_text(chart(summary), encoding="utf-8")
