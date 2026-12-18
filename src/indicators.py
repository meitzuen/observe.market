"""動能策略用的技術指標（docs/momentum.html）。

每個指標函式的輸入都是**單一股票、依日期升冪排序的 K 棒 list**（dict，需有 open、high、low、
close、volume），回傳與輸入等長的 list；資料筆數不夠時該位置為 ``None``。第 i 個值只用到
第 0..i 根 K 棒，所以在序列尾端加入之後的資料不會改變既有的值（沒有前視偏差）。

「n 日」一律指 n 根 K 棒（只算實際有成交的日子）。「含 T」視窗包含當天，「不含 T」視窗是
T−1 往前 n 根。

除權息還原（``compute_all``）：以除權息日 E 的因子 f_E = 除權息參考價 ÷ 前日收盤，累積
C_t = ∏_{E≤t} f_E，指標用 P_t = 原始價 ÷ C_t 計算（只用 t 以前的因子），價格類輸出再乘回 C_T，
換成 T 日原始價的尺度，可以直接跟 T 日收盤比較。成交量不調整；成交金額用原始收盤 × 股數。
"""

import math

import numpy as np
import pandas as pd

MA_NS = (5, 50, 150, 200)
HHV_NS = (20, 55, 250)
R_NS = (63, 126, 189, 252)
YEAR = 250
RSI_N = 2


def _out(series):
    return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else float(v) for v in series]


def _col(bars, key):
    return pd.Series([float(b[key]) for b in bars], dtype="float64")


# --- 價格均線 -------------------------------------------------------------


def ma(bars, n):
    """MA(n)：含 T，最近 n 日收盤價的簡單平均。"""
    return _out(_col(bars, "close").rolling(n, min_periods=n).mean())


def ma200_prev22(bars, n=200, lag=22):
    """MA200_prev22：22 個交易日前的 MA200（n、lag 只為了測試可調）。"""
    m = ma(bars, n)
    return [m[i - lag] if i >= lag else None for i in range(len(m))]


# --- 高低點 ---------------------------------------------------------------


def hhv_prev(bars, n):
    """HHV_prev(n)：不含 T，最近 n 日最高價的最大值。"""
    return _out(_col(bars, "high").rolling(n, min_periods=n).max().shift(1))


def high_52w(bars, window=YEAR):
    """HIGH_52W：含 T，最近 250 日最高價的最大值。"""
    return _out(_col(bars, "high").rolling(window, min_periods=window).max())


def low_52w(bars, window=YEAR):
    """LOW_52W：含 T，最近 250 日最低價的最小值。"""
    return _out(_col(bars, "low").rolling(window, min_periods=window).min())


# --- 量能 -----------------------------------------------------------------


def vma_prev(bars, n=20):
    """VMA_prev(n)：不含 T，最近 n 日成交量的平均。"""
    return _out(_col(bars, "volume").rolling(n, min_periods=n).mean().shift(1))


def vol_ratio(bars, n=20):
    """VOL_RATIO：T 日成交量 ÷ VMA_prev(20)；均量為 0 時為空。"""
    v = vma_prev(bars, n)
    return [None if v[i] is None or v[i] <= 0 else float(b["volume"]) / v[i] for i, b in enumerate(bars)]


def turnover_ma(bars, n=20):
    """TURNOVER_MA(n)：含 T，最近 n 日成交金額（原始收盤 × 股數）的平均。"""
    amt = pd.Series([float(b.get("close_raw", b["close"])) * float(b["volume"]) for b in bars], dtype="float64")
    return _out(amt.rolling(n, min_periods=n).mean())


# --- 報酬 -----------------------------------------------------------------


def chg(bars):
    """CHG：close_T ÷ close_{T−1} − 1。"""
    c = [float(b["close"]) for b in bars]
    return [None] + [c[i] / c[i - 1] - 1 for i in range(1, len(c))] if c else []


def ret(bars, n):
    """R(n)：close_T ÷ close_{T−n} − 1。"""
    c = [float(b["close"]) for b in bars]
    return [c[i] / c[i - n] - 1 if i >= n else None for i in range(len(c))]


def rs_raw(bars, ns=R_NS):
    """rs_raw = 0.4·R(63) + 0.2·R(126) + 0.2·R(189) + 0.2·R(252)；任一為空則為空。

    ``ns`` 只為了測試可調，權重依位置固定為 0.4、0.2、0.2、0.2。
    """
    weights = (0.4, 0.2, 0.2, 0.2)
    rs = [ret(bars, n) for n in ns]
    out = []
    for i in range(len(bars)):
        vals = [r[i] for r in rs]
        out.append(None if any(v is None for v in vals) else sum(w * v for w, v in zip(weights, vals)))
    return out


def rs_rank(raw_by_id):
    """RS：同一天 rs_raw 非空的股票中算百分位排名 × 99（0～99）。

    百分位 = (名次 − 1) ÷ (家數 − 1)，名次由小到大、同值取平均名次；只有一檔時為 99。
    回傳 {id: rs}，rs_raw 為空的股票不在結果中。
    """
    items = {k: v for k, v in raw_by_id.items() if v is not None}
    if not items:
        return {}
    if len(items) == 1:
        return {k: 99.0 for k in items}
    s = pd.Series(items, dtype="float64")
    rank = s.rank(method="average")
    pct = (rank - 1) / (len(s) - 1) * 99
    return {k: float(v) for k, v in pct.items()}


# --- RSI（Wilder）---------------------------------------------------------


def rsi_value(avg_u, avg_d):
    if avg_d == 0:
        return 100.0
    return 100.0 - 100.0 / (1.0 + avg_u / avg_d)


def rsi_step(avg_u, avg_d, delta, n=RSI_N):
    """以前一日的平滑平均接續一天：avg_t = avg_{t−1} + (x_t − avg_{t−1}) / n。"""
    u, d = max(delta, 0.0), max(-delta, 0.0)
    return avg_u + (u - avg_u) / n, avg_d + (d - avg_d) / n


def rsi_state(bars, n=RSI_N):
    """回傳 (rsi, avgU, avgD) 三個 list。前 n 個漲跌幅的簡單平均為種子（第 n 根才有值）。"""
    c = [float(b["close"]) for b in bars]
    size = len(c)
    rsi, au, ad = [None] * size, [None] * size, [None] * size
    if size <= n:
        return rsi, au, ad
    deltas = [c[i] - c[i - 1] for i in range(1, size)]
    u = sum(max(x, 0.0) for x in deltas[:n]) / n
    d = sum(max(-x, 0.0) for x in deltas[:n]) / n
    au[n], ad[n], rsi[n] = u, d, rsi_value(u, d)
    for i in range(n + 1, size):
        u, d = rsi_step(u, d, deltas[i - 1], n)
        au[i], ad[i], rsi[i] = u, d, rsi_value(u, d)
    return rsi, au, ad


def rsi(bars, n=RSI_N):
    """RSI(n)：Wilder 版本；avgD = 0 時為 100。"""
    return rsi_state(bars, n)[0]


# --- OBV、UDVR、CLV --------------------------------------------------------


def signed_volume(bars):
    """每日 OBV 增量：收盤 > 前收 +量、< 前收 −量、相等 0；第一筆為 0。"""
    out = [0.0] * len(bars)
    for i in range(1, len(bars)):
        c, p = float(bars[i]["close"]), float(bars[i - 1]["close"])
        out[i] = float(bars[i]["volume"]) if c > p else (-float(bars[i]["volume"]) if c < p else 0.0)
    return out


def obv(bars, start=0.0):
    """OBV：從第一筆開始累加（第一筆為 ``start``）。"""
    out, acc = [], start
    for sv in signed_volume(bars):
        acc += sv
        out.append(acc)
    return out


def obv_hhv_prev(bars, n=55, obv_values=None):
    """OBV_HHV_prev(n)：不含 T，最近 n 日 OBV 的最大值。"""
    o = obv_values if obv_values is not None else obv(bars)
    return _out(pd.Series(o, dtype="float64").rolling(n, min_periods=n).max().shift(1))


def udvr(bars, n=50):
    """UDVR(n)：含 T 的最近 n 日中，上漲日量總和 ÷ 下跌日量總和；分母為 0 時為空。

    每一天都要和前一日比，所以第 n 根（索引 n）起才有值。
    """
    size = len(bars)
    up = [0.0] * size
    dn = [0.0] * size
    for i in range(1, size):
        c, p, v = float(bars[i]["close"]), float(bars[i - 1]["close"]), float(bars[i]["volume"])
        if c > p:
            up[i] = v
        elif c < p:
            dn[i] = v
    us = pd.Series(up).rolling(n, min_periods=n).sum()
    ds = pd.Series(dn).rolling(n, min_periods=n).sum()
    out = []
    for i in range(size):
        if i < n or ds[i] <= 0:
            out.append(None)
        else:
            out.append(float(us[i] / ds[i]))
    return out


def clv(bars):
    """CLV：(close − low) ÷ (high − low)；high = low 時為 1。"""
    out = []
    for b in bars:
        h, lo, c = float(b["high"]), float(b["low"]), float(b["close"])
        out.append(1.0 if h == lo else (c - lo) / (h - lo))
    return out


# --- 還原與彙總 -------------------------------------------------------------


def cum_factors(bars, factors):
    """每根 K 棒的累積還原因子 C_t = ∏_{E ≤ date_t} f_E。``factors``：[(date, f), ...]。"""
    ev = sorted((d, f) for d, f in (factors or []) if f and f > 0)
    out, acc, j = [], 1.0, 0
    for b in bars:
        while j < len(ev) and ev[j][0] <= b["date"]:
            acc *= ev[j][1]
            j += 1
        out.append(acc)
    return out


def adjust(bars, factors):
    """回傳 (還原後 K 棒, C_t)。還原後價格 = 原始 ÷ C_t；保留 close_raw 等原始值。"""
    cf = cum_factors(bars, factors)
    adj = []
    for b, c in zip(bars, cf):
        a = dict(b)
        for k in ("open", "high", "low", "close"):
            a[k + "_raw"] = float(b[k])
            a[k] = float(b[k]) / c
        adj.append(a)
    return adj, cf


PRICE_FIELDS = (
    "ma5", "ma50", "ma150", "ma200", "ma200_prev22",
    "hhv20_prev", "hhv55_prev", "hhv250_prev", "high_52w", "low_52w",
)


def compute_all(bars, factors=None):
    """單一股票全部指標，回傳每根 K 棒一個 dict（價格類已換回當日原始價尺度）。

    另含接續用的狀態：``cf``（累積還原因子）、``obv``、``rsi_au``／``rsi_ad``，以及原始 OHLCV。
    rs 需跨股票排名，這裡只給 ``rs_raw``。
    """
    if not bars:
        return []
    adj, cf = adjust(bars, factors)
    cols = {
        "ma5": ma(adj, 5),
        "ma50": ma(adj, 50),
        "ma150": ma(adj, 150),
        "ma200": ma(adj, 200),
        "ma200_prev22": ma200_prev22(adj),
        "hhv20_prev": hhv_prev(adj, 20),
        "hhv55_prev": hhv_prev(adj, 55),
        "hhv250_prev": hhv_prev(adj, 250),
        "high_52w": high_52w(adj),
        "low_52w": low_52w(adj),
        "vma20_prev": vma_prev(adj, 20),
        "vol_ratio": vol_ratio(adj, 20),
        "turnover_ma20": turnover_ma(adj, 20),
        "chg": chg(adj),
        "r63": ret(adj, 63),
        "r126": ret(adj, 126),
        "r189": ret(adj, 189),
        "r252": ret(adj, 252),
        "rs_raw": rs_raw(adj),
        "udvr50": udvr(adj, 50),
        "clv": clv(adj),
    }
    rsi_v, au, ad = rsi_state(adj, RSI_N)
    obv_v = obv(adj)
    cols["rsi2"], cols["rsi_au"], cols["rsi_ad"] = rsi_v, au, ad
    cols["obv"] = obv_v
    cols["obv_hhv55_prev"] = obv_hhv_prev(adj, 55, obv_v)
    rows = []
    for i, b in enumerate(bars):
        prev = float(bars[i - 1]["close"]) if i else None
        r = {
            "date": b["date"],
            "open": float(b["open"]),
            "high": float(b["high"]),
            "low": float(b["low"]),
            "close": float(b["close"]),
            "volume": float(b["volume"]),
            "cf": cf[i],
            # 原始價漲跌幅（交易所實際價格），用於一字漲停判斷
            "chg_raw": float(b["close"]) / prev - 1 if prev else None,
        }
        for k, v in cols.items():
            x = v[i]
            if x is not None and k in PRICE_FIELDS:
                x *= cf[i]
            r[k] = x
        rows.append(r)
    return rows


def is_limit_locked(row, threshold=0.095):
    """一字漲停：開 = 高 = 低 = 收，且漲幅（原始價）≥ 9.5%。``row`` 需有 chg_raw。"""
    o, h, lo, c = row.get("open"), row.get("high"), row.get("low"), row.get("close")
    cr = row.get("chg_raw")
    return cr is not None and o == h == lo == c and cr >= threshold


def finite(x):
    return x is not None and not (isinstance(x, float) and (math.isnan(x) or math.isinf(x)))


__all__ = [n for n in dir() if not n.startswith("_") and n not in ("math", "np", "pd")]
