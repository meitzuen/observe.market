"""選股策略共用：資料讀取、流動性門檻、輸出與執行（單日／全歷史回補）。

每支策略模組提供：

- ``TYPES``：輸出的訊號類型（也是 ``docs/data/{market}/{type}/`` 的資料夾名）
- ``scan(md, date, ctx) -> {type: [row, ...]}``：只能用 ``date`` 當天（含）以前的資料

``MarketData`` 一次把某市場的 stock_history 全部讀進記憶體，所有策略共用，
不必每支策略各讀一遍約兩千個檔案；回補（``--backfill``）時同一份資料可以
跑完每個歷史日期。
"""

import json
import os

MARKETS = ("twse", "tpex")

# 流動性門檻：訊號日成交金額（收盤價 × 成交股數）至少 5 千萬元，
# 並排除 ETF／ETN（代號 00 開頭）。與 tool_backtest.py 的建議參數一致。
MIN_AMOUNT = 50_000_000


def default_data_dir():
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "data")


def load_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def is_common_stock(stock_id):
    """四碼、非 00 開頭（排除 ETF／ETN、權證等）。"""
    return len(stock_id) == 4 and stock_id.isdigit() and not stock_id.startswith("00")


def amount(row):
    c, v = row.get("close"), row.get("volume")
    if not isinstance(c, (int, float)) or not isinstance(v, (int, float)):
        return 0
    return c * v


def is_liquid(row, min_amount=MIN_AMOUNT):
    """普通股且當日成交金額達門檻。``row`` 需有 id、close、volume。"""
    return is_common_stock(str(row.get("id", ""))) and amount(row) >= min_amount


def _valid(p):
    return all(isinstance(p.get(k), (int, float)) and p[k] > 0 for k in ("open", "high", "low", "close"))


class MarketData:
    """單一市場的日 K。

    - ``dates``：daily_price 的日期（升冪）
    - ``day_rows(date)``：當天 daily_price 原始列（含 change、change_percent）
    - ``history(id, date)``：該股到 ``date``（含）為止的有效日 K（升冪），
      ``date`` 當天沒有成交則回傳 None
    """

    def __init__(self, market, data_dir=None):
        self.market = market
        self.data_dir = data_dir or default_data_dir()
        self.market_dir = os.path.join(self.data_dir, market)
        price_dir = os.path.join(self.market_dir, "daily_price")
        self.price_dir = price_dir
        self.dates = (
            sorted(f[:-5] for f in os.listdir(price_dir) if f.endswith(".json"))
            if os.path.isdir(price_dir)
            else []
        )
        self._rows_cache = {}
        self.series = {}
        self.pos = {}
        hist_dir = os.path.join(self.market_dir, "stock_history")
        if os.path.isdir(hist_dir):
            for fn in os.listdir(hist_dir):
                if not fn.endswith(".json") or fn.startswith("_"):
                    continue
                pts = [p for p in load_json(os.path.join(hist_dir, fn), []) if _valid(p)]
                pts.sort(key=lambda p: p["date"])
                sid = fn[:-5]
                self.series[sid] = pts
                self.pos[sid] = {p["date"]: i for i, p in enumerate(pts)}

    def day_rows(self, date):
        rows = self._rows_cache.get(date)
        if rows is None:
            rows = load_json(os.path.join(self.price_dir, f"{date}.json"), []) or []
            # 回補時依日期往前走，只留最近幾天
            if len(self._rows_cache) > 70:
                self._rows_cache.pop(next(iter(self._rows_cache)))
            self._rows_cache[date] = rows
        return rows

    def prev_dates(self, date, n):
        """``date`` 之前（不含）最多 n 個交易日，升冪。"""
        if date not in self.dates:
            return []
        i = self.dates.index(date)
        return self.dates[max(0, i - n) : i]

    def history(self, stock_id, date, n=None):
        i = self.pos.get(stock_id, {}).get(date)
        if i is None:
            return None
        start = 0 if n is None else max(0, i + 1 - n)
        return self.series[stock_id][start : i + 1]


def write_rows(market_dir, sig_type, date, rows):
    out_dir = os.path.join(market_dir, sig_type)
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, f"{date}.json"), "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))


def run(modules, date_str=None, backfill=False, data_dir=None, markets=MARKETS, ctx_factory=None):
    """對每個市場執行策略模組並寫檔。

    - 單日：``date_str``（預設最新一天）
    - 回補：daily_price 的每個日期都重算（只用當天以前的資料，結果與逐日執行相同）

    ``ctx_factory(mds, date)`` 可提供跨市場資料（例如小哥策略的族群統計）。
    回傳 {market: {type: 已寫入的日期數}}。
    """
    data_dir = data_dir or default_data_dir()
    mds = {m: MarketData(m, data_dir) for m in markets}
    summary = {}
    for m, md in mds.items():
        if not md.dates:
            print(f"No daily price data available for {m}, skipping.")
            continue
        if backfill:
            dates = md.dates
        else:
            d = date_str or md.dates[-1]
            if d not in md.dates:
                print(f"Data for {d} not found in {m} price data.")
                continue
            dates = [d]
        counts = summary.setdefault(m, {})
        for d in dates:
            ctx = ctx_factory(mds, d) if ctx_factory else {}
            for mod in modules:
                out = mod.scan(md, d, ctx)
                if out is None:  # 資料不足，不寫檔
                    continue
                for sig_type, rows in out.items():
                    write_rows(md.market_dir, sig_type, d, rows)
                    counts[sig_type] = counts.get(sig_type, 0) + 1
                    if not backfill:
                        print(f"[{m}] {d}: {len(rows)} {sig_type}")
        if backfill:
            print(f"[{m}] backfilled: {counts}")
    return summary
