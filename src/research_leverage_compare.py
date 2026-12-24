"""策略研究：0050、三檔正二 ETF 與台指期無限轉倉，2020～2025 年放著不動各賺多少、要忍受多大回檔？

- 資料：``docs/research/inputs/leverage-compare.json``（fetch_leverage_inputs.py 從證交所、期交所抓的每日資料），
  只讀這個檔，不讀 R2。
- 起點是 2019-12-31 收盤，終點是 2025-12-31 收盤，兩端都用收盤價；六個完整年度。
- ETF：配息在除息日用參考價還原（等於配息再投入），分割同樣用參考價還原。
- 台指期：永遠持有近月 TX，結算日前一個交易日用當天兩個契約的結算價平倉近月、建立次月。
  槓桿在每次轉倉時調回 1 倍或 2 倍，兩次轉倉之間口數不變。口數可以是小數，保證金以外的現金不計利息。
- 成本：ETF 買賣各一次；台指期每次進出計手續費、期交稅與滑價。
- 基準：加權報酬指數（含息），不計成本。

    python src/research_leverage_compare.py                # 寫 docs/research/leverage-compare.json
"""

import argparse
import json
import os
from datetime import datetime, timezone

import numpy as np

SLUG = "leverage-compare"
TITLE = "0050、正二與台指期無限轉倉比較（2020～2025）"
BASE, END = "2019-12-31", "2025-12-31"
ETFS = {"0050": "0050", "00631L": "00631L 元大台灣50正2", "00663L": "00663L 國泰臺灣加權正2",
        "00685L": "00685L 群益臺灣加權正2"}  # fmt: skip
F1, F2, TR = "台指期 1 倍", "台指期 2 倍", "加權報酬指數（含息大盤）"
ETF_FEE = 0.001425
ETF_TAX = 0.001
FUT_TAX = 0.00002  # 股價指數類期貨交易稅，單邊，按契約金額
FUT_POINTS = 1.25  # 單邊手續費 50 元（大台一點 200 元，等於 0.25 點）＋滑價 1 點，假設值
ROLL_DAYS = 1  # 結算日前幾個交易日轉倉
HOLD = 244  # 持有一年約 244 個交易日


def root():
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# --- 報酬序列 -----------------------------------------------------------------


def etf_curve(closes, events, dates):
    """還原配息與分割的淨值，第一天 = 1；停止買賣的日子沿用前一天。"""
    factor = {}
    for d, _, prev, ref in events:
        factor[d] = factor.get(d, 1.0) * ref / prev
    out, last, value = [], None, 1.0
    for d in dates:
        c = closes.get(d)
        if last is None and c is None:
            raise ValueError(f"no close on base date {d}")
        if d in factor and c is None:
            raise ValueError(f"corporate action on a day without a close: {d}")
        if c is not None:
            if last is not None:
                value *= c / (last * factor.get(d, 1.0))
            last = c
        out.append(value)
    return np.array(out)


class Futures:
    """近月契約的價格查詢；結算日當天到期契約用最後結算價。"""

    def __init__(self, rows, settlement, dates):
        self.dates = dates
        self.pos = {d: i for i, d in enumerate(dates)}
        self.expiry = {m: v[0] for m, v in settlement.items()}
        self.price = {}
        for d, contracts in rows.items():
            for m, close, settle in contracts:
                self.price[d, m] = settle if settle is not None else close
        for m, (d, p) in settlement.items():
            if p is not None:
                self.price[d, m] = p
        self.months = sorted(self.expiry)

    def next_month(self, m):
        return self.months[self.months.index(m) + 1]

    def front(self, i, offset):
        """第 i 天收盤後該持有的契約：轉倉日（結算日前 offset 個交易日）當天就換成次月。"""
        for m in self.months:
            e = self.expiry[m]
            if e < self.dates[i]:
                continue
            if e > self.dates[-1] or self.pos[e] - offset > i:
                return m
        raise ValueError(f"no contract for {self.dates[i]}")


def futures_curve(fut, lev, offset=ROLL_DAYS, rebalance="roll", costs=True):
    """無限轉倉的淨值與每天收盤的實際槓桿。

    rebalance：roll＝轉倉時調回 lev 倍；daily＝每天收盤調回；none＝口數固定不變。
    """
    points = FUT_POINTS if costs else 0.0
    tax = FUT_TAX if costs else 0.0

    def fee(units, price):
        return abs(units) * (points + tax * price)

    m = fut.front(0, offset)
    p = fut.price[fut.dates[0], m]
    units, equity = lev / p, 1.0
    equity -= fee(units, p)
    curve, leverage = [1.0], [lev]
    for i in range(1, len(fut.dates)):
        d = fut.dates[i]
        now = fut.price[d, m]
        equity += units * (now - p)
        p = now
        target = fut.front(i, offset)
        if target != m:
            equity -= fee(units, p)
            m, p = target, fut.price[d, target]
            if rebalance != "none":
                units = lev * equity / p
            equity -= fee(units, p)
        elif rebalance == "daily":
            new = lev * equity / p
            equity -= fee(new - units, p)
            units = new
        if equity <= 0:
            raise ValueError(f"account wiped out on {d}")
        curve.append(equity)
        leverage.append(units * p / equity)
    curve[-1] -= fee(units, p)
    return np.array(curve), np.array(leverage)


def roll_spreads(fut, offset=ROLL_DAYS):
    """每次轉倉：[日期, 近月價, 次月價]。次月較低（逆價差）時，多單轉倉有利。"""
    out = []
    for i in range(1, len(fut.dates)):
        a, b = fut.front(i - 1, offset), fut.front(i, offset)
        if a != b:
            d = fut.dates[i]
            out.append((d, fut.price[d, a], fut.price[d, b]))
    return out


# --- 統計 ---------------------------------------------------------------------


def net_etf(curve):
    """買賣各一次的成本：買進手續費、賣出手續費與證交稅。"""
    return curve[-1] * (1 - ETF_FEE - ETF_TAX) / (1 + ETF_FEE)


def years_between(a, b):
    return (datetime.fromisoformat(b) - datetime.fromisoformat(a)).days / 365.25


def drawdown(curve, dates):
    """最大回檔與高點、低點、回到前高的日期（還沒回到前高為 None）。"""
    peak = np.maximum.accumulate(curve)
    dd = curve / peak - 1
    low = int(np.argmin(dd))
    top = int(np.argmax(curve[: low + 1]))
    back = np.nonzero(curve[low:] >= curve[top])[0]
    return float(dd[low]), dates[top], dates[low], dates[low + int(back[0])] if back.size else None


def stats(curve, dates, final=None):
    final = curve[-1] if final is None else final
    r = curve[1:] / curve[:-1] - 1
    yrs = years_between(dates[0], dates[-1])
    dd, top, low, back = drawdown(curve, dates)
    worst = int(np.argmin(r))
    return {
        "total": float(final - 1), "cagr": float(final ** (1 / yrs) - 1),
        "vol": float(np.std(r, ddof=1) * np.sqrt(len(r) / yrs)),
        "mdd": dd, "top": top, "low": low, "back": back,
        "worst": float(r[worst]), "worst_date": dates[worst + 1],
    }  # fmt: skip


def yearly(curve, dates):
    out, start = {}, 0
    for i in range(1, len(dates)):
        if i == len(dates) - 1 or dates[i + 1][:4] != dates[i][:4]:
            out[dates[i][:4]] = float(curve[i] / curve[start] - 1)
            start = i
    return out


def rolling(curve, bench, hold=HOLD):
    """每個交易日收盤買進、抱 hold 個交易日的報酬分布（未扣成本）。"""
    r = curve[hold:] / curve[:-hold] - 1
    b = bench[hold:] / bench[:-hold] - 1
    return {"n": int(r.size), "mean": float(r.mean()), "median": float(np.median(r)), "win": float((r > 0).mean()),
            "worst": float(r.min()), "best": float(r.max()), "beat": float((r > b).mean())}  # fmt: skip


def month_ends(dates):
    return [i for i in range(len(dates)) if i == len(dates) - 1 or dates[i + 1][:7] != dates[i][:7]]


# --- 輸出 ---------------------------------------------------------------------


def _r(v, nd=4):
    return None if v is None else round(float(v), nd)


def _col(key, label, fmt="num", signed=False):
    c = {"key": key, "label": label, "fmt": fmt}
    return {**c, "signed": True} if signed else c


def build_report(doc):
    dates = sorted(d for d in doc["taiex"] if BASE <= d <= END)
    if dates[0] != BASE or dates[-1] != END:
        raise ValueError(f"inputs cover {dates[0]}~{dates[-1]}")
    fut = Futures(doc["futures"], doc["settlement"], dates)
    curves = {name: etf_curve(doc["etf"][sid], doc["events"][sid], dates) for sid, name in ETFS.items()}
    final = {name: net_etf(c) for name, c in curves.items()}
    lev = {}
    for name, k in ((F1, 1), (F2, 2)):
        curves[name], lev[name] = futures_curve(fut, k)
        final[name] = curves[name][-1]
    tr = np.array([doc["taiex_tr"][d] for d in dates])
    curves[TR] = tr / tr[0]
    final[TR] = curves[TR][-1]
    st = {n: stats(c, dates, final[n]) for n, c in curves.items()}
    names = list(curves)

    ends = month_ends(dates)

    def line(title, note, items):
        return {"title": title, "note": note, "chart": {
            "type": "line", "fmt": "num", "labels": [dates[i][:7] for i in ends],
            "series": [{"name": n, "values": [_r(curves[n][i] * 100, 1) for i in ends], **opt} for n, opt in items],
        }}  # fmt: skip

    e50, e631, e663, e685 = ETFS.values()
    by_year = {n: yearly(c, dates) for n, c in curves.items()}
    years = list(by_year[TR])

    spreads = roll_spreads(fut)
    roll_rows = []
    for y in [*years, "全期"]:
        s = [(a, b) for d, a, b in spreads if y == "全期" or d[:4] == y]
        roll_rows.append({
            "g": y, "n": len(s), "back": sum(b < a for a, b in s),
            "pts": _r(sum(a - b for a, b in s), 0), "pct": _r(sum((a - b) / a for a, b in s)),
        })  # fmt: skip

    variants = [("轉倉時調回目標倍數（主結果）", {})]
    variants += [("每天收盤調回目標倍數", {"rebalance": "daily"}), ("口數固定，一直不調整", {"rebalance": "none"}),
                 ("提早到結算前 5 個交易日轉倉", {"offset": 5}), ("抱到結算日當天才轉倉", {"offset": 0}),
                 ("不計成本", {"costs": False})]  # fmt: skip
    var_rows = []
    for label, kw in variants:
        row = {"g": label}
        for k in (1, 2):
            c, used = futures_curve(fut, k, **kw)
            row[f"t{k}"], row[f"d{k}"] = _r(c[-1] - 1), _r(drawdown(c, dates)[0])
            row[f"l{k}"] = _r(used.max(), 2)
        var_rows.append(row)

    halted = {sid: sum(d not in doc["etf"][sid] for d in dates) for sid in ETFS}
    no_trade = "沒有成交或停止買賣的日子（" + "、".join(f"{s} {n} 天" for s, n in halted.items() if n) + "）"
    base = f"{BASE} 收盤 = 100，每月底一點，未扣 ETF 買賣成本。"
    return {
        "slug": SLUG,
        "title": TITLE,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "data_range": {"start": BASE, "end": END, "trading_days": len(dates) - 1, "adjusted": True},
        "question": "2020～2025 年放著不動，0050、三檔正二和台指期無限轉倉各賺多少？中間要忍受多大的回檔？",
        "method": [
            f"期間：{BASE} 收盤進場、{END} 收盤出場。資料來源：臺灣證券交易所、臺灣期貨交易所，{doc['fetched']} 抓取。",
            "ETF：配息在除息日再投入，分割已還原（00663L 2025-06-11、0050 2025-06-18），不計股利所得稅。",
            "00631L 追蹤臺灣 50 指數的單日 2 倍，00663L 和 00685L 追蹤加權指數的單日 2 倍，標的不同，差距不全是操作造成的。",
            f"{no_trade}，淨值沿用前一次成交價，那幾天的波動與回檔會略微失真。",
            f"台指期：一直持有近月 TX，結算日前 {ROLL_DAYS} 個交易日用當天的結算價平掉近月、買進次月，同時把曝險調回 1 倍或 2 倍。",
            "1 倍是「契約總值 = 帳戶資金」，2 倍是「契約總值 = 帳戶資金的兩倍」。口數可以是小數，沒用到的現金不計利息。",
            (
                f"成本：ETF 買賣各一次，手續費 {ETF_FEE:.4%}、賣出證交稅 {ETF_TAX:.1%}（內扣費用已反映在市價裡）。"
                f"台指期每邊計期交稅 {FUT_TAX:.3%}，另假設手續費 50 元加滑價 1 點。"
            ),
            "基準是加權報酬指數（含息大盤），不計成本，不能直接買到。",
            (
                "限制：只有一段六年、整體上漲的行情，不能代表空頭或長期盤整時的結果；"
                "期貨以日結算價計算，和 ETF 收盤差約 15 分鐘，也沒有模擬盤中保證金追繳。"
            ),
        ],
        "kpis": [
            {"label": f"{n}：總報酬", "value": _r(st[n]["total"]), "fmt": "pct0", "signed": True} for n in names
        ],
        "sections": [
            {
                "title": "六年總結（已扣成本）",
                "note": "最大回檔用每日收盤計算，從最高點到之後的最低點。",
                "table": {
                    "columns": [_col("g", "標的", "text"), _col("x", "100 萬變成（萬）", "num"),
                                _col("total", "總報酬", "pct0", True), _col("cagr", "年化報酬", "pct0", True),
                                _col("vol", "年化波動", "pct0"), _col("mdd", "最大回檔", "pct0", True),
                                _col("worst", "最差單日", "pct0", True), _col("wd", "最差單日日期", "text")],
                    "rows": [{"g": n, "x": _r(final[n] * 100, 1), "wd": s["worst_date"],
                              **{k: _r(s[k]) for k in ("total", "cagr", "vol", "mdd", "worst")}} for n, s in st.items()],
                },
            },
            line("1 倍組：0050、台指期 1 倍、含息大盤", base, [(e50, {}), (F1, {}), (TR, {"dash": True})]),
            line("2 倍組：三檔正二、台指期 2 倍", base, [(e631, {}), (e663, {}), (e685, {}), (F2, {"dash": True})]),
            {
                "title": "每年報酬",
                "note": "各年度最後一個交易日收盤對收盤。",
                "table": {"columns": [_col("g", "標的", "text"), *[_col(y, y, "pct0", True) for y in years]],
                          "rows": [{"g": n, **{y: _r(v) for y, v in by_year[n].items()}} for n in names]},
            },
            {
                "title": "最大回檔與回到前高",
                "table": {"columns": [_col("g", "標的", "text"), _col("mdd", "最大回檔", "pct0", True),
                                      _col("top", "高點", "text"), _col("low", "低點", "text"),
                                      _col("back", "回到前高", "text"), _col("mo", "高點到回到前高（月）")],
                          "rows": [{"g": n, "mdd": _r(s["mdd"]), "top": s["top"], "low": s["low"],
                                    "back": s["back"] or "尚未",
                                    "mo": _r(years_between(s["top"], s["back"]) * 12, 1) if s["back"] else None}
                                   for n, s in st.items()]},
            },
            {
                "title": "任一天買進、抱一年",
                "note": f"每個交易日收盤買進、抱 {HOLD} 個交易日，未扣 ETF 買賣成本。樣本彼此重疊，獨立的一年只有六段。",
                "table": {"columns": [_col("g", "標的", "text"), _col("n", "樣本數", "int"),
                                      _col("mean", "平均", "pct0", True), _col("median", "中位數", "pct0", True),
                                      _col("win", "賺錢的比例", "pct0"), _col("beat", "贏含息大盤的比例", "pct0"),
                                      _col("worst", "最差", "pct0", True), _col("best", "最好", "pct0", True)],
                          "rows": [{"g": n, **{k: v if k == "n" else _r(v) for k, v in rolling(c, curves[TR]).items()},
                                    **({"beat": None} if n == TR else {})} for n, c in curves.items()]},
            },
            {
                "title": "台指期轉倉價差",
                "note": "近月減次月的點數。正數代表次月比較便宜（逆價差），多單轉倉時有利；負數是正價差，轉倉要多付。",
                "table": {"columns": [_col("g", "年度", "text"), _col("n", "轉倉次數", "int"),
                                      _col("back", "逆價差次數", "int"), _col("pts", "價差合計（點）", "int", True),
                                      _col("pct", "占指數合計", "pct", True)],
                          "rows": roll_rows},
            },
            {
                "title": "換一種轉倉或調整方式",
                "note": "最高槓桿是每日收盤時契約總值除以帳戶資金的最大值。口數固定時，2 倍會隨獲利慢慢變成低於 2 倍。",
                "table": {"columns": [_col("g", "做法", "text"), _col("t1", "1 倍總報酬", "pct0", True),
                                      _col("d1", "1 倍最大回檔", "pct0", True), _col("t2", "2 倍總報酬", "pct0", True),
                                      _col("d2", "2 倍最大回檔", "pct0", True), _col("l2", "2 倍的最高槓桿")],
                          "rows": var_rows},
            },
        ],
    }  # fmt: skip


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--inputs", default=os.path.join(root(), "docs", "research", "inputs", f"{SLUG}.json"))
    p.add_argument("--out", default=os.path.join(root(), "docs", "research", f"{SLUG}.json"))
    a = p.parse_args(argv)
    with open(a.inputs, encoding="utf-8") as f:
        report = build_report(json.load(f))
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    for k in report["kpis"]:
        print(f"{k['label']} {k['value']:+.1%}")


if __name__ == "__main__":
    main()
