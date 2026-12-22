"""動能策略（docs/momentum.html）：趨勢、突破、量能（爆量長紅／吸籌）、均值回歸。

條件與門檻全部在 ``docs/assets/momentum-config.json``（前端 ``docs/assets/momentum.js`` 讀同一份，
兩邊用 ``tests/fixtures/momentum_cases.json`` 做對照測試）。這裡是正本：每日產生預設參數的結果、
回測都用這支。

輸入是指標表（``build_indicators.py``）的一天：{id: row}。訊號依 T 日收盤產生，只用 T 日（含）
以前的資料；最早 T+1 開盤進場。

- ``screen(strategy, today, prev, cfg, overrides)``：回傳符合的清單（已排序），每列含代號、名稱、
  收盤、漲跌幅（原始價）、關鍵數值、排序欄位、新進榜（前一交易日不符合）、一字漲停註記。
- ``scan(md, date, ctx)``：給 run_strategies，輸出 ``momentum_{strategy}/{date}.json``。
- ``build_signal_index(market_dir)``：個股 K 線圖標訊號日用的 ``momentum_signal_index.json``。
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import build_indicators as bi  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.path.join(ROOT, "docs", "assets", "momentum-config.json")
STRATEGIES = ("trend", "breakout", "volume_a", "volume_b", "meanrev")
TYPES = tuple(f"momentum_{s}" for s in STRATEGIES)
INDEX_FILE = "momentum_signal_index.json"

_cfg_cache = None


def load_config(path=None):
    global _cfg_cache
    if path is None and _cfg_cache is not None:
        return _cfg_cache
    with open(path or CONFIG_PATH, encoding="utf-8") as f:
        cfg = json.load(f)
    if path is None:
        _cfg_cache = cfg
    return cfg


def params_for(cfg, strategy, overrides=None):
    """共同過濾與策略參數合併後再套用覆寫（未知的鍵忽略）。"""
    p = dict(cfg["common"]["params"])
    p.update(cfg["strategies"][strategy]["params"])
    for k, v in (overrides or {}).items():
        if k in p:
            p[k] = v
    return p


def _n(row, k):
    v = row.get(k)
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def common_ok(row, p):
    c, t, v = _n(row, "close"), _n(row, "turnover_ma20"), _n(row, "volume")
    return c is not None and t is not None and v is not None and v > 0 and c >= p["min_close"] and t >= p["min_turnover_ma20"]


def evaluate(strategy, row, p):
    """回傳 (是否符合, 關鍵數值 dict)。任一需要的指標為空就不符合。"""
    g = lambda k: _n(row, k)  # noqa: E731
    c = g("close")
    if strategy == "trend":
        ma50, ma150, ma200, prev22 = g("ma50"), g("ma150"), g("ma200"), g("ma200_prev22")
        lo, hi, rs = g("low_52w"), g("high_52w"), g("rs")
        vals = {"ma50": ma50, "ma150": ma150, "ma200": ma200, "ma200_prev22": prev22,
                "low_52w": lo, "high_52w": hi, "rs": rs,
                "from_low": c / lo - 1 if c and lo else None,
                "from_high": c / hi - 1 if c and hi else None}  # fmt: skip
        if None in (c, ma50, ma150, ma200, prev22, lo, hi, rs):
            return False, vals
        ok = (
            c > ma50 > ma150 > ma200
            and ma200 > prev22
            and c >= lo * (1 + p["x"])
            and c >= hi * (1 - p["y"])
            and rs >= p["rs_min"]
        )
        return ok, vals
    if strategy == "breakout":
        n = int(p["n"])
        hhv, vr, clv, ma50 = g(f"hhv{n}_prev"), g("vol_ratio"), g("clv"), g("ma50")
        vals = {"hhv": hhv, "n": n, "vol_ratio": vr, "clv": clv, "ma50": ma50}
        if None in (c, hhv, vr, clv) or (p["ma50_filter"] and ma50 is None):
            return False, vals
        ok = c > hhv and vr >= p["vol_ratio_min"] and clv >= p["clv_min"] and (not p["ma50_filter"] or c > ma50)
        return ok, vals
    if strategy == "volume_a":
        vr, chg, ma50, o = g("vol_ratio"), g("chg"), g("ma50"), g("open")
        vals = {"vol_ratio": vr, "chg": chg, "ma50": ma50}
        if None in (c, o, vr, chg, ma50):
            return False, vals
        return vr >= p["vol_ratio_min"] and c > o and chg >= p["chg_min"] and c > ma50, vals
    if strategy == "volume_b":
        obv, obvh, hhv, udvr, ma50 = g("obv"), g("obv_hhv55_prev"), g("hhv55_prev"), g("udvr50"), g("ma50")
        vals = {"obv": obv, "obv_hhv55_prev": obvh, "hhv55_prev": hhv, "udvr50": udvr, "ma50": ma50}
        if None in (c, obv, obvh, hhv, udvr, ma50):
            return False, vals
        return obv > obvh and c <= hhv and udvr >= p["udvr_min"] and c > ma50, vals
    if strategy == "meanrev":
        ma200, rsi, ma5 = g("ma200"), g("rsi2"), g("ma5")
        vals = {"ma200": ma200, "rsi2": rsi, "ma5": ma5}
        if None in (c, ma200, rsi):
            return False, vals
        return c > ma200 and rsi < p["rsi_max"], vals
    raise ValueError(f"unknown strategy {strategy}")


def passes(strategy, row, p):
    return common_ok(row, p) and evaluate(strategy, row, p)[0]


def limit_locked(row, threshold):
    o, h, lo, c = (_n(row, k) for k in ("open", "high", "low", "close"))
    cr = _n(row, "chg") if _n(row, "chg") is not None else _n(row, "chg_raw")
    return cr is not None and o == h == lo == c and cr >= threshold


def screen(strategy, today, prev=None, cfg=None, overrides=None):
    """today／prev：{id: 指標列}。回傳符合條件的清單，依設定的排序欄位排好。"""
    cfg = cfg or load_config()
    p = params_for(cfg, strategy, overrides)
    sort = cfg["strategies"][strategy]["sort"]
    out = []
    for sid in sorted(today):
        row = today[sid]
        if not common_ok(row, p):
            continue
        ok, vals = evaluate(strategy, row, p)
        if not ok:
            continue
        was = prev is not None and sid in prev and passes(strategy, prev[sid], p)
        out.append(
            {
                "id": sid,
                "name": row.get("name") or "",
                "close": row.get("close"),
                "chg": row.get("chg") if row.get("chg") is not None else row.get("chg_raw"),
                "values": vals,
                "sort": vals.get(sort["field"], row.get(sort["field"])),
                "new": prev is not None and not was,
                "limit_locked": limit_locked(row, cfg["limit_locked_chg"]),
                "turnover_ma20": row.get("turnover_ma20"),
            }
        )
    desc = sort["desc"]
    out.sort(key=lambda r: (r["sort"] is None, -(r["sort"] or 0) if desc else (r["sort"] or 0), r["id"]))
    return out


# --- run_strategies 介面 ----------------------------------------------------


def scan(md, date, ctx):
    today = bi.read_day(md.data_dir, md.market, date)
    if today is None:
        return None  # 指標表還沒算，不寫檔
    prev_dates = md.prev_dates(date, 1)
    prev = bi.read_day(md.data_dir, md.market, prev_dates[-1]) if prev_dates else None
    return {f"momentum_{s}": screen(s, today, prev) for s in STRATEGIES}


def build_signal_index(market_dir):
    """{strategy: {id: [新進榜日期, ...]}}，從 momentum_*/ 的每日結果整理（預設參數）。"""
    idx = {s: {} for s in STRATEGIES}
    for s in STRATEGIES:
        d = os.path.join(market_dir, f"momentum_{s}")
        if not os.path.isdir(d):
            continue
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".json"):
                continue
            date = fn[:-5]
            for r in bi._load(os.path.join(d, fn), []) or []:
                if r.get("new"):
                    idx[s].setdefault(r["id"], []).append(date)
    path = os.path.join(market_dir, INDEX_FILE)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False, separators=(",", ":"))
    return idx


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--index", action="store_true", help="重建 momentum_signal_index.json")
    ap.add_argument("--data_dir", default=None)
    a = ap.parse_args(argv)
    data_dir = a.data_dir or bi.default_data_dir()
    if a.index:
        for m in bi.MARKETS:
            md = os.path.join(data_dir, m)
            if os.path.isdir(md):
                idx = build_signal_index(md)
                print(f"[{m}] signal index: " + ", ".join(f"{s} {len(v)}" for s, v in idx.items()))


if __name__ == "__main__":
    main()
