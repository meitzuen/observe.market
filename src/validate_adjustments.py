"""Fail closed before publishing adjusted momentum data (coverage + source + output consistency)."""

import argparse
from bisect import bisect_left, bisect_right
from collections import Counter
from copy import deepcopy
import json
import math
from pathlib import Path

import build_adj_factor as af
import build_indicators as bi


def validate(data_dir, products=False):
    report = {"complete": True, "markets": {}}
    for market in bi.MARKETS:
        bars = bi.load_bars(data_dir, market)
        if not bars:
            raise ValueError(f"{market}: no price histories")
        first = min(b[0]["date"] for b in bars.values())
        last = max(b[-1]["date"] for b in bars.values())
        _, doc = bi.load_factors(data_dir, market)
        status = bi.require_coverage(doc, first, last, market)
        if set(doc.get("source_events", {})) != set(af.KINDS):
            raise ValueError(f"{market}: missing event sources")
        for kind, stocks in doc["source_events"].items():
            for sid, events in stocks.items():
                dates = [e[0] for e in events]
                if dates != sorted(set(dates)):
                    raise ValueError(f"{market}/{sid}: duplicate/unsorted {kind} events")
                for d, factor, prev, ref in events:
                    if not all(math.isfinite(v) and v > 0 for v in (factor, prev, ref)):
                        raise ValueError(f"{market}/{sid}/{d}: invalid prices")
                    if not math.isclose(factor, ref / prev, rel_tol=1e-10):
                        raise ValueError(f"{market}/{sid}/{d}: inconsistent factor")
                    if af.gaps(doc["coverage"][kind], d, d):
                        raise ValueError(f"{market}/{sid}/{d}: event outside verified coverage")
        rebuilt = deepcopy(doc)
        af.rebuild_events(rebuilt)
        if rebuilt["events"] != doc["events"]:
            raise ValueError(f"{market}: combined factors disagree with source events")
        entry = {**status, "stocks": len(bars), "event_counts": {
            k: sum(len(v) for v in doc["source_events"][k].values()) for k in af.KINDS
        }}
        if products:
            days = sorted({b["date"] for bs in bars.values() for b in bs})
            bar_dates = {sid: [b["date"] for b in bs] for sid, bs in bars.items()}
            counts = Counter(b["date"] for bs in bars.values() for b in bs)
            factor_dates, cumulative = {}, {}
            for sid in bars:
                events = doc["events"].get(sid, [])
                factor_dates[sid], cumulative[sid] = [e[0] for e in events], [1.0]
                for event in events:
                    cumulative[sid].append(cumulative[sid][-1] * event[1])
            count = 0
            for day in days:
                p = bi._load(str(Path(data_dir) / market / "indicators" / f"{day}.json")) or {}
                if not p.get("adjusted") or p.get("date") != day or not p.get("rows"):
                    raise ValueError(f"{market}/{day}: missing/unadjusted indicator output")
                if p.get("factor_revision") != af.revision(doc, day):
                    raise ValueError(f"{market}/{day}: stale indicator factors")
                if p.get("adjustment") != af.coverage(doc, first, day):
                    raise ValueError(f"{market}/{day}: incorrect coverage metadata")
                if len(p["rows"]) != counts[day] or len({r[0] for r in p["rows"]}) != counts[day]:
                    raise ValueError(f"{market}/{day}: missing or duplicate indicator rows")
                ci, fi = p["fields"].index("close"), p["fields"].index("cf")
                for row in p["rows"]:
                    sid = row[0]
                    if sid not in bars:
                        raise ValueError(f"{market}/{day}: unknown stock {sid}")
                    pos = bisect_left(bar_dates[sid], day)
                    if pos >= len(bars[sid]) or bar_dates[sid][pos] != day:
                        raise ValueError(f"{market}/{day}/{sid}: no source price")
                    expected = cumulative[sid][bisect_right(factor_dates[sid], day)]
                    if not math.isclose(row[fi], expected, rel_tol=1e-8, abs_tol=1e-10):
                        raise ValueError(f"{market}/{day}/{sid}: wrong cumulative factor")
                    if not math.isclose(row[ci], bars[sid][pos]["close"], abs_tol=0.000051):
                        raise ValueError(f"{market}/{day}/{sid}: original price changed")
                count += 1
            entry["indicator_days"] = count
        report["markets"][market] = entry
    if products:
        bt = bi._load(str(Path(data_dir) / "momentum_backtest.json")) or {}
        if not bt.get("adjusted") or bt.get("return_basis") != "adjusted_price":
            raise ValueError("missing/unadjusted backtest")
        if bt.get("period") != {
            "start": min(v["start"] for v in report["markets"].values()),
            "end": max(v["end"] for v in report["markets"].values()),
        }:
            raise ValueError("backtest period differs from price histories")
        for market in bi.MARKETS:
            _, doc = bi.load_factors(data_dir, market)
            end = report["markets"][market]["end"]
            if bt.get("factor_revisions", {}).get(market) != af.revision(doc, end):
                raise ValueError(f"{market}: stale backtest factors")
    return report


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data-dir", default=bi.default_data_dir())
    p.add_argument("--products", action="store_true")
    p.add_argument("--out")
    a = p.parse_args()
    report = validate(a.data_dir, a.products)
    if a.out:
        af.save(a.out, report)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
