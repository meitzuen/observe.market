"""Rebuild and validate adjusted indicators, signals and backtest from one immutable price snapshot.

Only momentum-owned files are written. Other manifest entries and raw prices are preserved.
Publication is a separate workflow step, executed only after this program succeeds.
"""

import argparse
import json
from pathlib import Path

import build_adj_factor as af
import build_indicators as bi
import strategy_momentum as sm
import tool_momentum_backtest as bt
from validate_adjustments import validate


def rebuild(data_dir):
    validate(data_dir)
    tables = bi.compute_tables(data_dir, require_adjusted=True)
    cfg = sm.load_config()
    manifest_path = str(Path(data_dir) / "manifest.json")
    manifest = bi._load(manifest_path, {})
    for market, table in tables.items():
        names = bi.load_names(data_dir, market)
        previous = None
        for day in table.all_dates:
            rows = table.day(day)
            for sid, row in rows.items():
                row["name"] = names.get(sid, "")
            bi.write_day(data_dir, market, day, rows, names, True, table.factor_doc, table.first)
            for strategy in sm.STRATEGIES:
                path = str(Path(data_dir) / market / f"momentum_{strategy}" / f"{day}.json")
                af.save(path, sm.screen(strategy, rows, previous, cfg))
            previous = rows
        index = sm.build_signal_index(str(Path(data_dir) / market))
        print(f"[{market}] {len(table.all_dates)} indicator days; signal stocks: "
              + str({k: len(v) for k, v in index.items()}), flush=True)
        entry = manifest.setdefault(market, {})
        for category in ["indicators", *[f"momentum_{s}" for s in sm.STRATEGIES]]:
            entry[category] = list(reversed(table.all_dates))
    report = bt._clean(bt.run(tables))
    af.save(str(Path(data_dir) / "momentum_backtest.json"), report)
    quality = validate(data_dir, products=True)
    af.save(str(Path(data_dir) / "adjustment_quality.json"), quality)
    af.save(manifest_path, manifest)
    print(json.dumps(quality, ensure_ascii=False, indent=2), flush=True)
    return quality


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data-dir", default=bi.default_data_dir())
    args = p.parse_args()
    rebuild(args.data_dir)
