"""策略研究：追「第一根漲停」的平均報酬。

題目：某檔普通股出現漲停，而且之前 ``lookback`` 個交易日都沒有漲停（＝這一波的第一根），
如果去追它，持有 1／3／5／10／20 個交易日的報酬是多少？

- 資料：``stock_history`` ＋ ``ohlcv_archive``（build_indicators.load_bars，只讀），
  報酬用 ``adj_factor.json`` 還原（除權息日不會被當成大跌）。
- 漲停：還原後收盤漲幅 ≥ 9.5%（≈ 相對參考價漲 10%，跳動單位使實際漲停落在 9.5%～10%），
  且收盤 = 最高價（收在漲停）。一字漲停：開 = 高 = 低 = 收。
- 進場：A. 隔日開盤（實際追得到的價格，主結果）；B. 漲停當日收盤（理想情況，鎖死時多半買不到）。
- 出場：訊號日後第 k 個交易日收盤（k = 1 就是隔日開盤買、隔日收盤賣）。
- 成本：手續費 0.1425% ×2 ＋ 證交稅 0.3% = 0.585%（淨報酬已扣）。
- 超額：同一進出場日，全市場普通股等權平均報酬（同樣的開盤進、收盤出）。
- 過濾：普通股（四碼、非 00 開頭）、訊號日收盤 ≥ 10 元、成交金額 ≥ 5 千萬。

    python src/research_first_limit_up.py                     # 寫 docs/research/first-limit-up.json
    python src/research_first_limit_up.py --data-dir docs/data --out /tmp/x.json
"""

import argparse
import json
import os
import sys
import warnings
from datetime import datetime, timezone

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_indicators as bi  # noqa: E402
import indicators as ind  # noqa: E402

SLUG = "first-limit-up"
TITLE = "追第一根漲停的平均報酬"
HOLDS = (1, 3, 5, 10, 20)
HOLD_LABELS = {1: "1 天", 3: "3 天", 5: "5 天（一週）", 10: "10 天（兩週）", 20: "20 天（一個月）"}
LIMIT_CHG = 0.095
LOOKBACK = 20
MIN_CLOSE = 10.0
MIN_AMOUNT = 50_000_000
COST = 0.001425 * 2 + 0.003
MARKET_LABELS = {"twse": "上市", "tpex": "上櫃"}


def default_out():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(root, "docs", "research", f"{SLUG}.json")


class Panel:
    """全部股票對齊到同一個交易日曆的矩陣（日期 × 股票），沒成交為 NaN。

    ``o h l c``：還原價；``c_raw``、``vol``：原始收盤與成交股數（算成交金額）。
    """

    def __init__(self, stocks):
        """stocks：[(market, sid, bars, factors), ...]"""
        dates = sorted({b["date"] for _, _, bars, _ in stocks for b in bars})
        self.dates = dates
        idx = {d: i for i, d in enumerate(dates)}
        n, m = len(dates), len(stocks)
        self.ids = [s[1] for s in stocks]
        self.markets = np.array([s[0] for s in stocks])
        shape = (n, m)
        self.o, self.h, self.l, self.c = (np.full(shape, np.nan) for _ in range(4))
        self.o_raw, self.h_raw, self.l_raw, self.c_raw, self.vol = (np.full(shape, np.nan) for _ in range(5))
        for j, (_, _, bars, factors) in enumerate(stocks):
            if not bars:
                continue
            rows = [idx[b["date"]] for b in bars]
            adj, _ = ind.adjust(bars, factors)
            self.o[rows, j] = [a["open"] for a in adj]
            self.h[rows, j] = [a["high"] for a in adj]
            self.l[rows, j] = [a["low"] for a in adj]
            self.c[rows, j] = [a["close"] for a in adj]
            self.o_raw[rows, j] = [float(b["open"]) for b in bars]
            self.h_raw[rows, j] = [float(b["high"]) for b in bars]
            self.l_raw[rows, j] = [float(b["low"]) for b in bars]
            self.c_raw[rows, j] = [float(b["close"]) for b in bars]
            self.vol[rows, j] = [float(b["volume"]) for b in bars]


def limit_up_matrix(p):
    """(漲停, 一字漲停) 布林矩陣。前一個交易日沒成交（停牌）的那天不算。"""
    prev = np.vstack([np.full((1, p.c.shape[1]), np.nan), p.c[:-1]])
    with np.errstate(invalid="ignore", divide="ignore"):
        chg = p.c / prev - 1
        lu = (chg >= LIMIT_CHG) & (p.c_raw == p.h_raw)
        locked = lu & (p.o_raw == p.h_raw) & (p.l_raw == p.h_raw)
    return lu, locked


def first_mask(lu, lookback):
    """漲停且前 ``lookback`` 個交易日（日曆列）都沒有漲停；前面歷史不足 lookback 天的不算。"""
    n = lu.shape[0]
    x = lu.astype(np.int32)
    cs = np.vstack([np.zeros((1, x.shape[1]), np.int32), np.cumsum(x, axis=0)])
    out = np.zeros_like(lu)
    if n <= lookback:
        return out
    # 前 lookback 天的漲停數 = cs[i] - cs[i - lookback]
    prior = cs[lookback:n] - cs[0 : n - lookback]
    out[lookback:] = lu[lookback:] & (prior == 0)
    return out


def forward_returns(p, k):
    """以第 i 天為訊號日：(A 隔日開盤進, B 當日收盤進) 到第 i+k 天收盤的報酬矩陣。"""
    n = p.c.shape[0]
    a = np.full(p.c.shape, np.nan)
    b = np.full(p.c.shape, np.nan)
    if n > k:
        exit_c = p.c[k:]
        with np.errstate(invalid="ignore", divide="ignore"):
            a[: n - k] = exit_c / p.o[1 : n - k + 1] - 1
            b[: n - k] = exit_c / p.c[: n - k] - 1
    return a, b


def summarize(gross, excess=None):
    g = np.asarray(gross, float)
    g = g[~np.isnan(g)]
    if g.size == 0:
        return {"n": 0, "mean": None, "net": None, "median": None, "win": None, "excess": None}
    net = g - COST
    out = {
        "n": int(g.size),
        "mean": float(np.mean(g)),
        "net": float(np.mean(net)),
        "median": float(np.median(net)),
        "win": float(np.mean(net > 0)),
        "excess": None,
    }
    if excess is not None:
        e = np.asarray(excess, float)
        e = e[~np.isnan(e)]
        out["excess"] = float(np.mean(e)) if e.size else None
    return out


def analyze(panel, lookback=LOOKBACK, min_close=MIN_CLOSE, min_amount=MIN_AMOUNT):
    lu, locked = limit_up_matrix(panel)
    first = first_mask(lu, lookback)
    with np.errstate(invalid="ignore"):
        liquid = (panel.c_raw >= min_close) & (panel.c_raw * panel.vol >= min_amount)
    sig = first & liquid
    rows_i, cols_j = np.nonzero(sig)
    years = np.array([panel.dates[i][:4] for i in rows_i])
    sig_locked = locked[rows_i, cols_j]
    sig_mkt = panel.markets[cols_j]

    fwd, bench = {}, {}
    for k in HOLDS:
        a, b = forward_returns(panel, k)
        fwd[k] = (a, b)
        with np.errstate(invalid="ignore"), warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # 最後幾天整列都是 NaN
            bench[k] = np.nanmean(a, axis=1)

    def stats(mask, entry="A", k=None):
        res = {}
        for kk in [k] if k else HOLDS:
            a, b = fwd[kk]
            r = (a if entry == "A" else b)[rows_i[mask], cols_j[mask]]
            ex = r - bench[kk][rows_i[mask]] if entry == "A" else None
            res[kk] = summarize(r, ex)
        return res

    all_m = np.ones(rows_i.size, bool)

    # 隔日表現：隔日開盤跳空、隔日再漲停（連板）比例
    nxt = np.minimum(rows_i + 1, panel.c.shape[0] - 1)
    has_next = (rows_i + 1 < panel.c.shape[0]) & ~np.isnan(panel.o[nxt, cols_j])
    gap = panel.o[nxt, cols_j] / panel.c[rows_i, cols_j] - 1
    next_lu = lu[nxt, cols_j]
    next_locked = locked[nxt, cols_j]

    def next_day(mask):
        m = mask & has_next
        if not m.any():
            return {"n": 0, "gap": None, "gap_up": None, "next_lu": None, "next_locked": None}
        return {
            "n": int(m.sum()),
            "gap": float(np.mean(gap[m])),
            "gap_up": float(np.mean(gap[m] > 0)),
            "next_lu": float(np.mean(next_lu[m])),
            "next_locked": float(np.mean(next_locked[m])),
        }

    sens = {}
    for lb in (1, 5, 20, 60):
        f2 = first_mask(lu, lb) & liquid
        ri, cj = np.nonzero(f2)
        a, _ = fwd[5]
        sens[lb] = summarize(a[ri, cj], a[ri, cj] - bench[5][ri])
    # 不設流動性門檻（只要普通股、收盤 ≥ 10 元）
    with np.errstate(invalid="ignore"):
        loose = first & (panel.c_raw >= min_close)
    ri, cj = np.nonzero(loose)
    loose_stats = {k: summarize(fwd[k][0][ri, cj], fwd[k][0][ri, cj] - bench[k][ri]) for k in HOLDS}

    return {
        "n_signals": int(rows_i.size),
        "A": stats(all_m, "A"),
        "B": stats(all_m, "B"),
        "locked": {"一字漲停": stats(sig_locked, "A"), "非一字漲停": stats(~sig_locked, "A")},
        "locked_B": {"一字漲停": stats(sig_locked, "B"), "非一字漲停": stats(~sig_locked, "B")},
        "market": {MARKET_LABELS.get(m, m): stats(sig_mkt == m, "A") for m in sorted(set(sig_mkt.tolist()))},
        "year": {y: stats(years == y, "A") for y in sorted(set(years.tolist()))},
        "next_day": {
            "全部": next_day(all_m),
            "一字漲停": next_day(sig_locked),
            "非一字漲停": next_day(~sig_locked),
        },
        "sensitivity": sens,
        "loose": loose_stats,
    }


# --- 輸出成研究頁的通用格式 ---------------------------------------------------

STAT_COLS = [
    {"key": "hold", "label": "持有", "fmt": "text"},
    {"key": "n", "label": "樣本數", "fmt": "int"},
    {"key": "mean", "label": "平均報酬（未扣成本）", "fmt": "pct"},
    {"key": "net", "label": "平均報酬（扣成本）", "fmt": "pct", "signed": True},
    {"key": "median", "label": "中位數（扣成本）", "fmt": "pct", "signed": True},
    {"key": "win", "label": "勝率（扣成本）", "fmt": "pct0"},
    {"key": "excess", "label": "超額報酬 vs 大盤等權", "fmt": "pct", "signed": True},
]


def _r(v, nd=5):
    return None if v is None else round(v, nd)


def stat_rows(by_hold, drop_excess=False):
    rows = []
    for k in HOLDS:
        s = by_hold[k]
        row = {"hold": HOLD_LABELS[k], **{f: _r(s[f]) for f in ("mean", "net", "median", "win", "excess")}, "n": s["n"]}
        if drop_excess:
            row.pop("excess")
        rows.append(row)
    return rows


def group_table(groups, field="net"):
    cols = [{"key": "group", "label": "分組", "fmt": "text"}, {"key": "n", "label": "樣本數", "fmt": "int"}]
    cols += [{"key": f"h{k}", "label": HOLD_LABELS[k], "fmt": "pct", "signed": True} for k in HOLDS]
    rows = []
    for name, by_hold in groups.items():
        r = {"group": name, "n": by_hold[HOLDS[0]]["n"]}
        for k in HOLDS:
            r[f"h{k}"] = _r(by_hold[k][field])
        rows.append(r)
    return {"columns": cols, "rows": rows}


def build_report(res, coverage):
    A, B = res["A"], res["B"]
    nd = res["next_day"]
    b_cols = [c for c in STAT_COLS if c["key"] != "excess"]
    return {
        "slug": SLUG,
        "title": TITLE,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "data_range": coverage,
        "question": "某檔股票出現「這一波的第一根漲停」時去追，持有 1 天、3 天、一週、兩週、一個月的平均報酬是多少？",
        "method": [
            f"第一根漲停：當天漲停，且前 {LOOKBACK} 個交易日都沒有漲停。",
            "漲停：還原後收盤漲幅 ≥ 9.5%，且收盤價 = 最高價（收在漲停）。一字漲停＝開高低收同價。",
            f"範圍：上市＋上櫃普通股（排除 ETF／ETN），訊號日收盤 ≥ {MIN_CLOSE:g} 元、成交金額 ≥ {MIN_AMOUNT / 1e8:g} 億元。",
            "進場 A（主結果）：隔日開盤買進，這是實際追得到的價格。進場 B：漲停當天收盤買進（理想情況，鎖死時多半排不到）。",
            "出場：訊號日後第 k 個交易日收盤賣出；5 天＝一週、10 天＝兩週、20 天＝一個月（都是交易日）。",
            f"成本：手續費 0.1425% × 2 ＋ 證交稅 0.3% ＝ {COST * 100:.3f}%。價格用證交所／櫃買中心公布的除權息參考價還原。",
            "超額報酬：同一天開盤買、同一天收盤賣，全市場普通股等權平均報酬當基準。",
        ],
        "kpis": [
            {"label": "訊號數", "value": res["n_signals"], "fmt": "int"},
            {"label": "隔日開盤平均跳空", "value": _r(nd["全部"]["gap"]), "fmt": "pct", "signed": True},
            {"label": "隔日再漲停比例", "value": _r(nd["全部"]["next_lu"]), "fmt": "pct0"},
            {"label": "持有 5 天平均（扣成本）", "value": _r(A[5]["net"]), "fmt": "pct", "signed": True},
            {"label": "持有 20 天平均（扣成本）", "value": _r(A[20]["net"]), "fmt": "pct", "signed": True},
        ],
        "sections": [
            {
                "title": "主結果：隔日開盤追進",
                "chart": {
                    "type": "bar",
                    "fmt": "pct",
                    "labels": [HOLD_LABELS[k] for k in HOLDS],
                    "series": [
                        {"name": "平均報酬（扣成本）", "values": [_r(A[k]["net"]) for k in HOLDS]},
                        {"name": "超額報酬", "values": [_r(A[k]["excess"]) for k in HOLDS]},
                    ],
                },
                "table": {"columns": STAT_COLS, "rows": stat_rows(A)},
            },
            {
                "title": "對照：漲停當天收盤就買到（理想情況）",
                "note": "一字或早早鎖死的漲停多半排不到，這組數字是上限，不是實際可得的報酬。",
                "table": {"columns": b_cols, "rows": stat_rows(B, drop_excess=True)},
            },
            {
                "title": "隔日表現",
                "table": {
                    "columns": [
                        {"key": "group", "label": "分組", "fmt": "text"},
                        {"key": "n", "label": "樣本數", "fmt": "int"},
                        {"key": "gap", "label": "隔日開盤平均跳空", "fmt": "pct", "signed": True},
                        {"key": "gap_up", "label": "隔日開高比例", "fmt": "pct0"},
                        {"key": "next_lu", "label": "隔日再漲停", "fmt": "pct0"},
                        {"key": "next_locked", "label": "隔日一字漲停", "fmt": "pct0"},
                    ],
                    "rows": [{"group": g, **{k: (v if k == "n" else _r(v)) for k, v in s.items()}} for g, s in nd.items()],
                },
            },
            {
                "title": "一字漲停 vs 非一字漲停（隔日開盤進，扣成本平均報酬）",
                "table": group_table(res["locked"]),
            },
            {
                "title": "一字漲停 vs 非一字漲停（當天收盤進，扣成本平均報酬）",
                "note": "非一字漲停盤中有打開過，比較有機會在收盤前買到。",
                "table": group_table(res["locked_B"]),
            },
            {"title": "上市 vs 上櫃（隔日開盤進，扣成本平均報酬）", "table": group_table(res["market"])},
            {
                "title": "逐年（隔日開盤進，扣成本平均報酬）",
                "note": "看結果是不是只靠某一年撐起來。",
                "table": group_table(res["year"]),
            },
            {
                "title": "「第一根」的定義換一下（持有 5 天）",
                "note": "前 N 個交易日沒有漲停才算第一根；N = 1 就是只要前一天沒漲停。",
                "table": {
                    "columns": [{"key": "def", "label": "定義", "fmt": "text"}] + STAT_COLS[1:],
                    "rows": [
                        {"def": f"前 {lb} 日無漲停", "n": s["n"], **{f: _r(s[f]) for f in ("mean", "net", "median", "win", "excess")}}
                        for lb, s in res["sensitivity"].items()
                    ],
                },
            },
            {
                "title": "不設成交金額門檻（收盤 ≥ 10 元即可）",
                "note": "小型股也算進來；成交量小的股票實際進出的滑價會更大。",
                "table": {"columns": STAT_COLS, "rows": stat_rows(res["loose"])},
            },
        ],
    }


def load_panel(data_dir, markets=bi.MARKETS):
    stocks = []
    adjusted = {}
    for m in markets:
        bars = bi.load_bars(data_dir, m)
        factors, doc = bi.load_factors(data_dir, m)
        first_bar = min((b[0]["date"] for b in bars.values() if b), default=None)
        last_bar = max((b[-1]["date"] for b in bars.values() if b), default=None)
        adjusted[m] = bi.is_adjusted(doc, first_bar, last_bar)
        for sid, b in bars.items():
            stocks.append((m, sid, b, factors.get(sid, [])))
    return Panel(stocks), adjusted


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", default=bi.default_data_dir())
    ap.add_argument("--out", default=default_out())
    a = ap.parse_args(argv)
    panel, adjusted = load_panel(a.data_dir)
    if not panel.dates:
        sys.exit("沒有日 K 資料")
    res = analyze(panel)
    coverage = {
        "start": panel.dates[0],
        "end": panel.dates[-1],
        "trading_days": len(panel.dates),
        "stocks": len(panel.ids),
        "adjusted": adjusted,
    }
    report = build_report(res, coverage)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(f"{coverage}  訊號 {res['n_signals']}")
    for k in HOLDS:
        s = res["A"][k]
        print(f"  持有 {k:>2} 天：n={s['n']}  淨 {s['net']}  勝率 {s['win']}  超額 {s['excess']}")


if __name__ == "__main__":
    main()
