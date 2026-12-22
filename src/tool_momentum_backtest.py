"""動能策略的歷史績效統計 → ``docs/data/momentum_backtest.json``（docs/momentum.html 顯示）。

規則（參考 D）：

- 訊號：股票由「不符合」轉為「符合」的那一天（與該股前一根 K 棒比；預設參數）。同一檔持有期間內
  （進場到出場那天之前）的新訊號不計。
- 進場：T+1 開盤。T+1 開盤就漲停（開 = 高，且還原開盤相對 T 日還原收盤漲幅 ≥ 9.5%）視為無法成交，
  不列入統計、另外計數。
- 出場：趨勢、突破、量能各算持有到 T+5、T+20、T+60 收盤；均值回歸：收盤 > MA5 當天收盤出場，
  最多持有 10 個交易日（進場日算第 1 天）。
- 報酬用還原價（原始 ÷ 累積還原因子）計算，避免除權息日的假跌；每筆扣往返成本 0.585%。
- 下市股票：出場日前就沒有 K 棒時，以最後一根收盤出場；還在交易但未來資料不足的訊號（最近幾天）不計。
- 基準：同一訊號日、所有通過共同前置過濾的股票，用同樣進出場規則的平均報酬；每筆訊號配對當天的
  基準值，再對這些基準值算同樣的統計。

指標在記憶體內用 build_indicators.compute_tables 重算，不必下載指標表。

    python src/tool_momentum_backtest.py            # 寫 docs/data/momentum_backtest.json
"""

import argparse
import json
import math
import os
import sys
from datetime import datetime, timezone

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import build_indicators as bi  # noqa: E402
import strategy_momentum as sm  # noqa: E402

FI = bi.FI
COST = 0.001425 * 2 + 0.003  # 0.585%
HORIZONS = (5, 20, 60)
LIMIT = 0.095


def col(a, name):
    return a[:, FI[name]]


def _gt(x, y):
    with np.errstate(invalid="ignore"):
        return np.nan_to_num(x, nan=-np.inf) > np.nan_to_num(y, nan=np.inf)


def _ge(x, y):
    with np.errstate(invalid="ignore"):
        return np.where(np.isnan(x) | np.isnan(y), False, x >= y)


def _le(x, y):
    with np.errstate(invalid="ignore"):
        return np.where(np.isnan(x) | np.isnan(y), False, x <= y)


def _lt(x, y):
    with np.errstate(invalid="ignore"):
        return np.where(np.isnan(x) | np.isnan(y), False, x < y)


def common_mask(a, p):
    c = col(a, "close")
    return _ge(c, np.full_like(c, p["min_close"])) & _ge(col(a, "turnover_ma20"), np.full_like(c, p["min_turnover_ma20"])) & _gt(
        col(a, "volume"), np.zeros_like(c)
    )


def strategy_mask(strategy, a, p):
    """向量化的 strategy_momentum.evaluate（含共同過濾）；測試會對照逐列的結果。"""
    c = col(a, "close")
    k = lambda v: np.full_like(c, v)  # noqa: E731
    if strategy == "trend":
        ma50, ma150, ma200 = col(a, "ma50"), col(a, "ma150"), col(a, "ma200")
        m = (
            _gt(c, ma50) & _gt(ma50, ma150) & _gt(ma150, ma200) & _gt(ma200, col(a, "ma200_prev22"))
            & _ge(c, col(a, "low_52w") * (1 + p["x"])) & _ge(c, col(a, "high_52w") * (1 - p["y"]))
            & _ge(col(a, "rs"), k(p["rs_min"]))
        )  # fmt: skip
    elif strategy == "breakout":
        n = int(p["n"])
        m = _gt(c, col(a, f"hhv{n}_prev")) & _ge(col(a, "vol_ratio"), k(p["vol_ratio_min"])) & _ge(col(a, "clv"), k(p["clv_min"]))
        if p["ma50_filter"]:
            m &= _gt(c, col(a, "ma50"))
    elif strategy == "volume_a":
        m = (
            _ge(col(a, "vol_ratio"), k(p["vol_ratio_min"])) & _gt(c, col(a, "open"))
            & _ge(col(a, "chg"), k(p["chg_min"])) & _gt(c, col(a, "ma50"))
        )  # fmt: skip
    elif strategy == "volume_b":
        m = (
            _gt(col(a, "obv"), col(a, "obv_hhv55_prev")) & _le(c, col(a, "hhv55_prev"))
            & _ge(col(a, "udvr50"), k(p["udvr_min"])) & _gt(c, col(a, "ma50"))
        )  # fmt: skip
    elif strategy == "meanrev":
        m = _gt(c, col(a, "ma200")) & _lt(col(a, "rsi2"), k(p["rsi_max"]))
    else:
        raise ValueError(strategy)
    return m & common_mask(a, p)


def trade_paths(a, delisted, exit_rule, max_hold=10, exit_ma="ma5"):
    """每個訊號位置 i 的 (報酬, 狀態)。狀態：0 可用、1 無法成交（T+1 開盤漲停）、2 資料不足。

    ``exit_rule``：int h（持有到 T+h 收盤）或 "meanrev"。回傳 (ret, status, exit_idx) 三個陣列（毛報酬）。
    """
    n = len(a)
    o_raw, h_raw, c_raw, cf = col(a, "open"), col(a, "high"), col(a, "close"), col(a, "cf")
    po, pc = o_raw / cf, c_raw / cf
    ret = np.full(n, np.nan)
    status = np.full(n, 2, dtype=np.int8)
    exit_idx = np.full(n, -1, dtype=np.int64)
    if exit_rule == "meanrev":
        above = _gt(c_raw, col(a, exit_ma))
        nxt = np.full(n + 1, n, dtype=np.int64)  # nxt[k] = 第一個 ≥k 且收盤 > MA5 的位置
        for k in range(n - 1, -1, -1):
            nxt[k] = k if above[k] else nxt[k + 1]
    for i in range(n - 1):
        e = i + 1
        if o_raw[e] == h_raw[e] and po[e] / pc[i] - 1 >= LIMIT:
            status[i] = 1
            continue
        if exit_rule == "meanrev":
            cap = e + max_hold - 1
            x = min(nxt[e], cap)
        else:
            x = i + exit_rule
        if x >= n:
            if not delisted:
                continue  # 還在交易，未來資料還沒出來
            x = n - 1
        ret[i] = pc[x] / po[e] - 1
        status[i] = 0
        exit_idx[i] = x
    return ret, status, exit_idx


def stats(rets):
    r = np.asarray(rets, dtype=float)
    if not len(r):
        return {"n": 0, "win_rate": None, "mean": None, "median": None, "worst5": None}
    return {
        "n": int(len(r)),
        "win_rate": round(float((r > 0).mean()), 4),
        "mean": round(float(r.mean()), 5),
        "median": round(float(np.median(r)), 5),
        "worst5": round(float(np.percentile(r, 5)), 5),
    }


def run(tables, cfg=None, cost=COST):
    cfg = cfg or sm.load_config()
    stocks = [(m, sid, t.arr[sid], t.dates[sid]) for m, t in tables.items() for sid in t.ids]
    last_date = max((d[-1] for *_, d in stocks if d), default=None)
    delisted = {(m, sid): bool(d) and d[-1] < last_date for m, sid, _, d in stocks}
    common_p = dict(cfg["common"]["params"])
    rules = {"meanrev": ["exit"]}
    out = {}
    path_cache = {}

    def paths(key, a, rule):
        k = (key, rule)
        if k not in path_cache:
            ex = cfg["strategies"]["meanrev"]["exit"]
            path_cache[k] = trade_paths(
                a, delisted[key], "meanrev" if rule == "exit" else rule, ex["max_hold"], f"ma{ex['ma']}"
            )
        return path_cache[k]

    # 基準：每個日期、每種出場規則，通過共同過濾的股票平均淨報酬
    bench = {}
    for rule in [*HORIZONS, "exit"]:
        acc = {}
        for m, sid, a, dates in stocks:
            cm = common_mask(a, common_p)
            ret, st, _ = paths((m, sid), a, rule)
            for i in np.nonzero(cm & (st == 0))[0]:
                s = acc.setdefault(dates[i], [0.0, 0])
                s[0] += ret[i] - cost
                s[1] += 1
        bench[rule] = {d: s[0] / s[1] for d, s in acc.items()}

    for strat in sm.STRATEGIES:
        p = sm.params_for(cfg, strat)
        res = {"label": cfg["strategies"][strat]["label"], "horizons": {}}
        for rule in rules.get(strat, HORIZONS):
            trades, bvals, unfilled, first, last = [], [], 0, None, None
            for m, sid, a, dates in stocks:
                mask = strategy_mask(strat, a, p)
                if not mask.any():
                    continue
                ret, st, xi = paths((m, sid), a, rule)
                busy_until = -1
                for i in np.nonzero(mask)[0]:
                    if i > 0 and mask[i - 1]:
                        continue  # 不是「由不符合轉為符合」
                    if i < busy_until:
                        continue  # 持有期間內的新訊號不計
                    if st[i] == 1:
                        unfilled += 1
                        continue
                    if st[i] == 2:
                        continue
                    trades.append(ret[i] - cost)
                    b = bench[rule].get(dates[i])
                    if b is not None:
                        bvals.append(b)
                    busy_until = int(xi[i])
                    first = dates[i] if first is None or dates[i] < first else first
                    last = dates[i] if last is None or dates[i] > last else last
            s = stats(trades)
            s["unfilled"] = unfilled
            s["first_signal"], s["last_signal"] = first, last
            bs = stats(bvals)
            s["benchmark"] = bs
            s["excess"] = None if s["mean"] is None or bs["mean"] is None else round(s["mean"] - bs["mean"], 5)
            res["horizons"][str(rule)] = s
        out[strat] = res

    all_dates = sorted({d for *_, ds in stocks for d in ds})
    return {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "period": {"start": all_dates[0] if all_dates else None, "end": last_date},
        "cost": cost,
        "markets": list(tables),
        "adjusted": all(t.adjusted for t in tables.values()) if tables else False,
        "return_basis": "adjusted_price",
        "factor_revisions": {
            m: bi.build_adj_factor.revision(getattr(t, "factor_doc", None), t.all_dates[-1])
            for m, t in tables.items() if t.all_dates
        },
        "adjustment": {
            m: bi.build_adj_factor.coverage(getattr(t, "factor_doc", None), getattr(t, "first", None),
                                           t.all_dates[-1] if t.all_dates else None)
            for m, t in tables.items()
        },
        "delisted_count": sum(delisted.values()),
        "includes_delisted": any(delisted.values()),
        "strategies": out,
    }


def _clean(o):
    if isinstance(o, float) and (math.isnan(o) or math.isinf(o)):
        return None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_clean(v) for v in o]
    return o


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data_dir", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--require-adjusted", action="store_true")
    a = ap.parse_args(argv)
    data_dir = a.data_dir or bi.default_data_dir()
    tables = bi.compute_tables(data_dir, require_adjusted=a.require_adjusted)
    report = _clean(run(tables))
    path = a.out or os.path.join(data_dir, "momentum_backtest.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, separators=(",", ":"))
    for s, r in report["strategies"].items():
        for h, v in r["horizons"].items():
            b = v["benchmark"]
            print(f"{s:9} {h:>4}  n={v['n']:>5}  win={v['win_rate']}  mean={v['mean']}  bench={b['mean']}  excess={v['excess']}  unfilled={v['unfilled']}")
    print(f"wrote {path}; period {report['period']}; delisted {report['delisted_count']}")


if __name__ == "__main__":
    main()
