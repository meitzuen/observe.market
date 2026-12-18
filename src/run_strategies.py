"""一次跑完所有選股策略（共用同一份日 K，不必每支各讀一遍）。

用法：
    python src/run_strategies.py --date_str 2026-12-15   # 每日（update_data.yml）
    python src/run_strategies.py --backfill              # 依目前規則重算所有歷史日期（回測前）
    python src/run_strategies.py --only vcp gap          # 只跑部分策略
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import strategy_bollinger  # noqa: E402
import strategy_common as sc  # noqa: E402
import strategy_gap  # noqa: E402
import strategy_head_shoulders  # noqa: E402
import strategy_momentum  # noqa: E402
import strategy_signals  # noqa: E402
import strategy_vcp  # noqa: E402
import strategy_volume_candle  # noqa: E402
import strategy_xiaoge  # noqa: E402

MODULES = {
    "gap": strategy_gap,
    "vcp": strategy_vcp,
    "head_shoulders": strategy_head_shoulders,
    "volume_candle": strategy_volume_candle,
    "xiaoge": strategy_xiaoge,
    "bollinger": strategy_bollinger,
    "signals": strategy_signals,
    # 讀 build_indicators.py 的指標表；當天指標表還沒算就不寫檔
    "momentum": strategy_momentum,
}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--date_str", type=str, help="YYYY-MM-DD；預設最新一天")
    ap.add_argument("--backfill", action="store_true", help="重算 daily_price 的所有日期")
    ap.add_argument("--only", nargs="+", choices=list(MODULES), help="只跑這些策略")
    ap.add_argument("--data_dir", type=str, help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    mods = [MODULES[k] for k in (a.only or MODULES)]
    return sc.run(mods, a.date_str, a.backfill, a.data_dir, ctx_factory=strategy_xiaoge.make_ctx)


if __name__ == "__main__":
    main()
