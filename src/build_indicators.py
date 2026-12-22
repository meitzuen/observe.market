"""預先計算動能策略的技術指標表：``{market}/indicators/{date}.json``（每檔股票每個交易日一列）。

K 棒來源（唯讀）：``stock_history/{id}.json`` ＋ 回補的 ``ohlcv_archive/{id}.json``（只有
stock_history 沒有的日子）。只算普通股（四碼、非 00 開頭）。還原因子讀 ``adj_factor.json``，
沒有時視為未還原（檔案裡 ``adjusted: false``，頁面顯示警語）。

    python src/build_indicators.py --backfill                 # 全部歷史
    python src/build_indicators.py --backfill --since 2026-01-01
    python src/build_indicators.py --date_str 2026-12-17      # 每日增量

每日增量：每檔只讀最近 ``WINDOW`` 根 K 棒算視窗型指標；OBV 與 RSI 的平滑平均從前一個交易日
（該股自己的前一根）的指標列接續。前一列找不到時改用該股全部 K 棒重算。RS 在上市＋上櫃當天的
rs_raw 都算完後一起排名。同一天重跑結果相同（冪等）。

檔案格式::

    {"date": "...", "market": "twse", "adjusted": true, "fields": ["id", "name", ...FIELDS], "rows": [[...], ...]}
"""

import argparse
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

import build_adj_factor  # noqa: E402
import indicators as ind  # noqa: E402
from backfill_ohlcv import ARCHIVE_DIR  # noqa: E402

MARKETS = ("twse", "tpex")
DIR = "indicators"
WINDOW = 300

FIELDS = (
    "open", "high", "low", "close", "volume", "chg_raw", "cf",
    "chg", "ma5", "ma50", "ma150", "ma200", "ma200_prev22",
    "hhv20_prev", "hhv55_prev", "hhv250_prev", "high_52w", "low_52w",
    "vma20_prev", "vol_ratio", "turnover_ma20",
    "r63", "r126", "r189", "r252", "rs_raw", "rs",
    "rsi2", "rsi_au", "rsi_ad", "obv", "obv_hhv55_prev", "udvr50", "clv",
)  # fmt: skip
FI = {f: i for i, f in enumerate(FIELDS)}

# 輸出小數位；None 表示不四捨五入（接續用的狀態要保留全精度）
_ROUND = {
    "open": 4, "high": 4, "low": 4, "close": 4, "volume": 0, "cf": 10,
    "turnover_ma20": 0, "vma20_prev": 2, "rs": 2, "obv": 0, "obv_hhv55_prev": 0,
    "rsi_au": None, "rsi_ad": None,
}  # fmt: skip
_PRICE = {"ma5", "ma50", "ma150", "ma200", "ma200_prev22", "hhv20_prev", "hhv55_prev",
          "hhv250_prev", "high_52w", "low_52w"}  # fmt: skip


def default_data_dir():
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "data")


def _load(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def is_common_stock(sid):
    return len(sid) == 4 and sid.isdigit() and not sid.startswith("00")


def _valid(p):
    return all(isinstance(p.get(k), (int, float)) and p[k] > 0 for k in ("open", "high", "low", "close")) and (
        isinstance(p.get("volume"), (int, float)) and p["volume"] >= 0
    )


def load_bars(data_dir, market):
    """{id: [bar, ...]}：stock_history 為主，ohlcv_archive 補它沒有的日子。只讀不寫。"""
    out = {}
    hist = os.path.join(data_dir, market, "stock_history")
    arc = os.path.join(data_dir, market, ARCHIVE_DIR)
    ids = set()
    for d in (hist, arc):
        if os.path.isdir(d):
            ids.update(f[:-5] for f in os.listdir(d) if f.endswith(".json") and not f.startswith("_"))
    for sid in sorted(ids):
        if not is_common_stock(sid):
            continue
        by_date = {}
        doc = _load(os.path.join(arc, f"{sid}.json"), {}) or {}
        flds = doc.get("fields") or []
        for r in doc.get("rows", []):
            p = dict(zip(flds, r))
            if _valid(p):
                by_date[p["date"]] = {k: p[k] for k in ("date", "open", "high", "low", "close", "volume")}
        for p in _load(os.path.join(hist, f"{sid}.json"), []) or []:
            if _valid(p):
                by_date[p["date"]] = {k: p[k] for k in ("date", "open", "high", "low", "close", "volume")}
        if by_date:
            out[sid] = [by_date[d] for d in sorted(by_date)]
    return out


def load_names(data_dir, market):
    names = {}
    info = _load(os.path.join(data_dir, "stock_info.json"), {}) or {}
    for sid, v in info.items():
        if isinstance(v, dict) and v.get("name"):
            names[sid] = v["name"]
    price_dir = os.path.join(data_dir, market, "daily_price")
    if os.path.isdir(price_dir):
        files = sorted(f for f in os.listdir(price_dir) if f.endswith(".json"))
        for f in files[-5:]:
            for r in _load(os.path.join(price_dir, f), []) or []:
                if r.get("id") and r.get("name"):
                    names[r["id"]] = r["name"]
    return names


def load_factors(data_dir, market):
    doc = _load(os.path.join(data_dir, market, build_adj_factor.FILE))
    return build_adj_factor.factors_for(doc), doc


def is_adjusted(doc, first_bar_date, last_bar_date=None):
    return build_adj_factor.coverage(doc, first_bar_date, last_bar_date or first_bar_date)["complete"]


def require_coverage(doc, first, last, market):
    status = build_adj_factor.coverage(doc, first, last)
    if not status["complete"]:
        raise ValueError(f"{market}: incomplete company-action coverage: {status['missing']}")
    return status


def _round(field, v):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    nd = _ROUND.get(field, 6 if field not in _PRICE else 4)
    if nd is None:
        return float(v)
    if nd == 0:
        return int(round(v))
    return round(float(v), nd)


def row_out(sid, name, r):
    return [sid, name] + [_round(f, r.get(f)) for f in FIELDS]


def compute_stock(bars, factors):
    """compute_all 的結果（每根一個 dict，rs 先留空）。"""
    rows = ind.compute_all(bars, factors)
    for r in rows:
        r["rs"] = None
    return rows


class MarketTable:
    """一個市場全部歷史的指標（記憶體內）。每檔一個 numpy 陣列（K 棒數 × FIELDS），省記憶體。

    - ``ids``：股票代號；``dates[sid]``：該股的交易日（升冪）；``arr[sid]``：指標陣列（NaN 為空）
    - ``all_dates``：所有交易日（升冪）
    - ``day(date)``：{id: row dict}（含 rs）
    """

    def __init__(self, market, adjusted):
        self.market = market
        self.adjusted = adjusted
        self.ids = []
        self.dates = {}
        self.pos = {}
        self.arr = {}
        self.all_dates = []

    def add(self, sid, rows):
        # None 會轉成 NaN
        a = np.array([[r.get(f) for f in FIELDS] for r in rows], dtype=float).reshape(len(rows), len(FIELDS))
        self.ids.append(sid)
        self.dates[sid] = [r["date"] for r in rows]
        self.pos[sid] = {d: i for i, d in enumerate(self.dates[sid])}
        self.arr[sid] = a

    def finish(self):
        self.all_dates = sorted({d for ds in self.dates.values() for d in ds})

    def row(self, sid, i):
        a = self.arr[sid][i]
        r = {f: (None if np.isnan(a[j]) else float(a[j])) for j, f in enumerate(FIELDS)}
        r["date"] = self.dates[sid][i]
        return r

    def day(self, date):
        out = {}
        for sid in self.ids:
            i = self.pos[sid].get(date)
            if i is not None:
                out[sid] = self.row(sid, i)
        return out


def rank_rs(tables):
    """RS：同一天、所有市場 rs_raw 非空的股票一起排名（百分位 × 99），寫回各表的 rs 欄。"""
    stocks = [(t, sid) for t in tables for sid in t.ids]
    all_dates = sorted({d for t in tables for d in t.all_dates})
    di = {d: i for i, d in enumerate(all_dates)}
    mat = np.full((len(all_dates), len(stocks)), np.nan)
    j_raw, j_rs = FI["rs_raw"], FI["rs"]
    rows_of = []
    for k, (t, sid) in enumerate(stocks):
        rows = [di[d] for d in t.dates[sid]]
        rows_of.append(rows)
        mat[rows, k] = t.arr[sid][:, j_raw]
    df = pd.DataFrame(mat)
    rank = df.rank(axis=1, method="average")
    cnt = df.notna().sum(axis=1)
    pv = (rank.sub(1)).div((cnt - 1).where(cnt > 1), axis=0).to_numpy() * 99
    # 當天只有一檔有 rs_raw：排名定為 99（與 indicators.rs_rank 相同）
    single = (cnt == 1).to_numpy()
    pv[single] = np.where(np.isnan(mat[single]), np.nan, 99.0)
    for k, (t, sid) in enumerate(stocks):
        t.arr[sid][:, j_rs] = pv[rows_of[k], k]


def compute_tables(data_dir, markets=MARKETS, require_adjusted=False):
    """全部歷史一次算完，RS 跨市場排名。回傳 {market: MarketTable}。"""
    tables = {}
    for market in markets:
        bars = load_bars(data_dir, market)
        factors, fdoc = load_factors(data_dir, market)
        first = min((b[0]["date"] for b in bars.values()), default=None)
        last = max((b[-1]["date"] for b in bars.values()), default=None)
        if require_adjusted:
            require_coverage(fdoc, first, last, market)
        tbl = MarketTable(market, is_adjusted(fdoc, first, last))
        tbl.factor_doc, tbl.first = fdoc, first
        for sid, b in bars.items():
            tbl.add(sid, compute_stock(b, factors.get(sid)))
        tbl.finish()
        tables[market] = tbl
    rank_rs(list(tables.values()))
    return tables


def write_day(data_dir, market, date, rows, names, adjusted, factor_doc=None, first=None):
    out_dir = os.path.join(data_dir, market, DIR)
    os.makedirs(out_dir, exist_ok=True)
    doc = {
        "date": date,
        "market": market,
        "adjusted": adjusted,
        "fields": ["id", "name", *FIELDS],
        "rows": [row_out(sid, names.get(sid, ""), rows[sid]) for sid in sorted(rows)],
    }
    if factor_doc is not None:
        doc["adjustment"] = build_adj_factor.coverage(factor_doc, first, date)
        doc["factor_revision"] = build_adj_factor.revision(factor_doc, date)
    path = os.path.join(out_dir, f"{date}.json")
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(path + ".tmp", path)
    return path


def read_day(data_dir, market, date):
    """{id: row dict}；檔案不存在回 None。"""
    doc = _load(os.path.join(data_dir, market, DIR, f"{date}.json"))
    if not doc:
        return None
    flds = doc["fields"]
    return {r[0]: dict(zip(flds, r)) for r in doc["rows"]}


def history_needs_rebuild(data_dir, markets=MARKETS):
    """Detect changed past events against the most recent saved state, including legacy data."""
    for market in markets:
        directory = os.path.join(data_dir, market, DIR)
        files = sorted(f for f in os.listdir(directory) if f.endswith(".json")) if os.path.isdir(directory) else []
        if not files:
            continue
        last = files[-1][:-5]
        saved = _load(os.path.join(directory, files[-1])) or {}
        _, doc = load_factors(data_dir, market)
        if saved.get("factor_revision") != build_adj_factor.revision(doc, last):
            return True
    return False


def backfill(data_dir, markets=MARKETS, since=None, require_adjusted=False):
    tables = compute_tables(data_dir, markets, require_adjusted)
    total = 0
    for m, tbl in tables.items():
        names = load_names(data_dir, m)
        days = [d for d in tbl.all_dates if not since or d >= since]
        for d in days:
            write_day(data_dir, m, d, tbl.day(d), names, is_adjusted(tbl.factor_doc, tbl.first, d), tbl.factor_doc, tbl.first)
        print(f"[{m}] indicators backfilled: {len(days)} day(s), adjusted={tbl.adjusted}")
        total += len(days)
    return total


def incremental_row(bars, factors, prev_row):
    """最後一根 K 棒的指標：視窗型指標用最近 WINDOW 根，OBV／RSI 從 ``prev_row`` 接續。

    ``prev_row`` 必須是該股前一根 K 棒那天的指標列；None 時用全部 K 棒重算。
    """
    if prev_row is None or len(bars) < 2 or prev_row.get("obv") is None:
        return compute_stock(bars, factors)[-1]
    win = bars[-WINDOW:]
    r = compute_stock(win, factors)[-1]
    # 還原價（P = 原始 ÷ C_t）的日變動；C_t 用完整因子表，跟視窗起點無關
    cf_t, cf_p = r["cf"], prev_row["cf"] or 1.0
    p_t = float(bars[-1]["close"]) / cf_t
    p_p = float(bars[-2]["close"]) / cf_p
    delta = p_t - p_p
    sv = float(bars[-1]["volume"]) if delta > 0 else (-float(bars[-1]["volume"]) if delta < 0 else 0.0)
    # 視窗內 OBV 以視窗第一根為 0 起算；整段平移成接續值
    obv_t = float(prev_row["obv"]) + sv
    shift = obv_t - r["obv"]
    r["obv"] = obv_t
    if r["obv_hhv55_prev"] is not None:
        r["obv_hhv55_prev"] += shift
    au, ad = prev_row.get("rsi_au"), prev_row.get("rsi_ad")
    if au is not None and ad is not None:
        u, d = ind.rsi_step(float(au), float(ad), delta, ind.RSI_N)
        r["rsi_au"], r["rsi_ad"], r["rsi2"] = u, d, ind.rsi_value(u, d)
    else:
        full = compute_stock(bars, factors)[-1]
        r["rsi_au"], r["rsi_ad"], r["rsi2"] = full["rsi_au"], full["rsi_ad"], full["rsi2"]
    return r


def incremental(data_dir, date, markets=MARKETS, require_adjusted=False):
    """算 ``date`` 一天：各市場先算完 rs_raw，再跨市場排名後寫檔。回傳寫出的路徑。"""
    computed = {}
    for market in markets:
        bars = load_bars(data_dir, market)
        factors, fdoc = load_factors(data_dir, market)
        first = min((b[0]["date"] for b in bars.values()), default=None)
        if require_adjusted and any(any(r["date"] == date for r in b) for b in bars.values()):
            require_coverage(fdoc, first, date, market)
        prev_cache, rows, fallback = {}, {}, 0
        for sid, b in bars.items():
            idx = next((i for i in range(len(b) - 1, -1, -1) if b[i]["date"] == date), None)
            if idx is None:
                continue  # 當天沒成交：不建列
            upto = b[: idx + 1]
            prev = None
            if idx > 0:
                pd_ = upto[-2]["date"]
                if pd_ not in prev_cache:
                    prev_doc = _load(os.path.join(data_dir, market, DIR, f"{pd_}.json")) or {}
                    # Backfilled/corrected factors change RSI/OBV history. Never resume old state.
                    valid = prev_doc.get("factor_revision") == build_adj_factor.revision(fdoc, pd_)
                    prev_cache[pd_] = read_day(data_dir, market, pd_) if valid else None
                prev = (prev_cache[pd_] or {}).get(sid)
            if prev is None:
                fallback += 1
            rows[sid] = incremental_row(upto, factors.get(sid), prev)
        if rows:
            computed[market] = (rows, is_adjusted(fdoc, first, date), fallback, fdoc, first)
        else:
            print(f"[{market}] {date}: no bars, nothing written")
    rank = ind.rs_rank({(m, sid): r["rs_raw"] for m, (rows, *_) in computed.items() for sid, r in rows.items()})
    paths = []
    for m, (rows, adjusted, fallback, fdoc, first) in computed.items():
        for sid, r in rows.items():
            r["rs"] = rank.get((m, sid))
        paths.append(write_day(data_dir, m, date, rows, load_names(data_dir, m), adjusted, fdoc, first))
        print(f"[{m}] {date}: {len(rows)} stocks ({fallback} recomputed from full history), adjusted={adjusted}")
    return paths


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--date_str", help="YYYY-MM-DD；預設各市場最新一天")
    ap.add_argument("--backfill", action="store_true")
    ap.add_argument("--since", help="回補只寫這天（含）以後")
    ap.add_argument("--markets", nargs="+", default=list(MARKETS), choices=MARKETS)
    ap.add_argument("--data_dir", default=None)
    ap.add_argument("--require-adjusted", action="store_true", help="不完整的公司事件資料不得產生指標")
    ap.add_argument("--rebuild-on-factor-change", action="store_true", help="歷史因子更正時連同訊號及回測完整重算")
    a = ap.parse_args(argv)
    data_dir = a.data_dir or default_data_dir()
    if a.rebuild_on_factor_change and history_needs_rebuild(data_dir, a.markets):
        from rebuild_momentum import rebuild
        print("Historical factors changed; rebuilding all momentum products", flush=True)
        rebuild(data_dir)
        return
    if a.backfill:
        backfill(data_dir, a.markets, a.since, a.require_adjusted)
        return
    d = a.date_str
    if not d:
        latest = []
        for m in a.markets:
            price_dir = os.path.join(data_dir, m, "daily_price")
            if os.path.isdir(price_dir):
                latest += [f[:-5] for f in os.listdir(price_dir) if f.endswith(".json")]
        if not latest:
            print("no daily_price, skip")
            return
        d = max(latest)
    incremental(data_dir, d, a.markets, a.require_adjusted)


if __name__ == "__main__":
    main()
