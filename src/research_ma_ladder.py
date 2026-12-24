"""策略研究：跌破均線分批賣、續跌分批加回、站上就回補，會比一直放著好嗎？另外比較現金固定比率。

- 資料：``docs/data/leverage/timing.json``（fetch_timing_inputs.py 從證交所抓，平常放在 R2）。
- 訊號看加權指數收盤與它自己的均線，只用當天（含）以前的資料；隔一個交易日的開盤價成交（含息大盤用隔日收盤）。
- 部位以「滿倉 = 10 成」計算：
  - 指數收盤跌破月線賣 2 成、跌破季線再賣 3 成；
  - 從跌破季線那天的收盤起算，再跌 5% 加回 2 成，之後每再跌 10%（從上一個加碼價位算）加回 1 成，直到沒有現金；
  - 收盤站回月線補回月線那 2 成，站回季線補回季線那 3 成（已經加回的不重複買）。
- 開盤就鎖在漲跌停時當天不成交，順延到下一個交易日。
- 現金固定比率：現金占比偏離目標超過 5 個百分點，隔天開盤調回目標。
- 價格已還原配息與分割；成本含手續費與 ETF 證交稅；現金不計利息。

    python src/research_ma_ladder.py                     # 寫 docs/research/ma-ladder.json
"""

import argparse
import json
import os
from datetime import datetime, timezone

import numpy as np
from research_leverage_compare import _col, _r, drawdown, month_ends, stats, yearly, years_between

SLUG = "ma-ladder"
TITLE = "跌破均線分批賣、站上就回補，會比一直放著好嗎？"
INDEX = "TAIEX"
# 名稱、漲跌停幅度。含息大盤不能直接買賣，只用來涵蓋 2008 年；它沒有可成交的開盤價，改用隔日收盤價成交
ASSETS = {INDEX: ("含息大盤（模擬）", 1.0), "0050": ("0050", 0.10), "00631L": ("00631L 正二", 0.20)}
FEE, TAX = 0.001425, 0.001
FAST, SLOW = 20, 60
SELL_FAST, SELL_SLOW = 2, 3  # 成
FIRST_DROP, NEXT_DROP = 0.05, 0.10
FIRST_ADD, NEXT_ADD = 2, 1  # 成
BAND = 0.05
CASH = (0.2, 0.3, 0.5)
HOLD, RULE = "一直放著", "均線分批"
SIMS = 2000
SEED = 20261224
BEAR = 0.20


def root():
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def cash_name(c):
    return f"現金 {c:.0%}"


# --- 資料 ---------------------------------------------------------------------


class Market:
    """一檔 ETF 對齊到大盤交易日的還原價；沒有成交的日子 open 為 NaN、close 沿用前一天。"""

    def __init__(self, dates, bars, events, limit):
        self.dates = dates
        n = len(dates)
        self.open, self.close = np.full(n, np.nan), np.full(n, np.nan)
        self.locked_up, self.locked_down = np.zeros(n, bool), np.zeros(n, bool)
        events = sorted(events)
        scale, k, last = 1.0, 0, None
        for i, d in enumerate(dates):
            if d in bars:
                o, c = bars[d]
                while k < len(events) and events[k][0] <= d:
                    if last is not None:  # 起點以前的事件不影響報酬
                        scale *= events[k][2] / events[k][3]
                    k += 1
                self.open[i], self.close[i] = o * scale, c * scale
                if last is not None:
                    gap = self.open[i] / last - 1
                    # 漲跌停價會往內取整到跳動單位，留 0.5 個百分點
                    self.locked_up[i], self.locked_down[i] = gap >= limit - 0.005, gap <= -limit + 0.005
                last = self.close[i]
            elif last is not None:
                self.close[i] = last


def sma(x, n):
    out = np.full(len(x), np.nan)
    if len(x) >= n:
        cs = np.cumsum(np.insert(x, 0, 0.0))
        out[n - 1 :] = (cs[n:] - cs[:-n]) / n
    return out


# --- 規則 ---------------------------------------------------------------------


def ladder_targets(price, fast=FAST, slow=SLOW, refill="each", ladder=True, step="chain", confirm=1):
    """每天收盤後「應該空出幾成」。只用當天以前的收盤價。

    refill：each＝站回哪條補哪份；slow＝站回季線才一次補滿；none＝只靠續跌加回，不因站回而補。
    step：chain＝每再跌 10% 從上一個加碼價位算；entry＝從跌破季線的價位算 −5%、−15%、−25%…
    confirm：連續幾天收在均線另一側才算跌破或站回。
    """
    ma_f, ma_s = sma(price, fast), sma(price, slow)
    out_f = out_s = 0  # 月線、季線各賣掉還沒補回的成數
    below_f = below_s = False
    run_f = run_s = 0
    ref = None  # 下一次加碼的基準價
    adds = 0
    result = np.zeros(len(price), int)
    for t, p in enumerate(price):
        if np.isnan(ma_s[t]) or np.isnan(ma_f[t]):
            continue
        run_f = run_f + 1 if (p < ma_f[t]) != below_f else 0
        run_s = run_s + 1 if (p < ma_s[t]) != below_s else 0
        if run_f >= confirm:
            below_f, run_f = not below_f, 0
            if below_f:
                out_f = SELL_FAST
            elif refill == "each":
                out_f = 0
        if run_s >= confirm:
            below_s, run_s = not below_s, 0
            if below_s:
                out_s, ref, adds = SELL_SLOW, p, 0
            elif refill == "each":
                out_s = 0
            elif refill == "slow":
                out_s = out_f = 0
        if refill == "slow" and not below_s and not below_f:
            out_f = 0
        if ladder and below_s and ref is not None:
            while out_f + out_s > 0:
                if step == "chain":
                    level = ref * (1 - (FIRST_DROP if adds == 0 else NEXT_DROP))
                else:
                    level = ref * (1 - FIRST_DROP - NEXT_DROP * adds)
                if p > level:
                    break
                n = FIRST_ADD if adds == 0 else NEXT_ADD
                take = min(n, out_s)  # 先補季線那份，再補月線那份
                out_s -= take
                out_f -= min(n - take, out_f)
                adds += 1
                if step == "chain":
                    ref = level
        result[t] = out_f + out_s
    return result


def simulate(m, start, targets=None, cash=None, band=BAND, every=None, costs=True, interest=0.0):
    """從 start 那天收盤滿倉（或目標現金比率）開始。

    targets：每天收盤後該空出的成數（0～10）；cash：固定現金比率；every：改成每隔幾個月調一次。
    回傳淨值（start = 1）、現金占比、成交次數、每一輪（滿倉→賣出→再滿倉）的結果。
    """
    fee_buy, fee_sell = (FEE, FEE + TAX) if costs else (0.0, 0.0)
    n = len(m.dates)
    px = m.close[start]
    want_cash = cash or 0.0
    units, money = (1 - want_cash) / (px * (1 + fee_buy)), want_cash
    curve, weight = [units * px + money], [money / (units * px + money)]
    out = np.zeros(n - start, int)
    trades, rounds, turnover = 0, [], 0.0
    held, opened = 0, None  # held：目前實際空出幾成
    order = None
    for i in range(start + 1, n):
        o = m.open[i]
        if interest:
            money *= 1 + interest * (datetime.fromisoformat(m.dates[i]) - datetime.fromisoformat(m.dates[i - 1])).days / 365
        if not np.isnan(o):
            if targets is not None and targets[i - 1] != held:
                want = int(targets[i - 1])
                if want > held and not m.locked_down[i]:
                    if held == 0:
                        opened = (m.dates[i], units)
                    q = units * (want - held) / (10 - held)
                    units, money = units - q, money + q * o * (1 - fee_sell)
                    turnover += q * o / (units * o + money)
                    held, trades = want, trades + 1
                elif want < held and not m.locked_up[i]:
                    spend = money * (held - want) / held
                    units, money = units + spend / (o * (1 + fee_buy)), money - spend
                    turnover += spend / (units * o + money)
                    held, trades = want, trades + 1
                    if held == 0:
                        rounds.append((opened[0], m.dates[i], units / opened[1] - 1))
            elif order:
                total = units * o + money
                diff = total * (1 - cash) - units * o  # 正數要買
                if diff > 0 and not m.locked_up[i]:
                    units, money = units + diff / (o * (1 + fee_buy)), money - diff
                    trades, order = trades + 1, None
                elif diff < 0 and not m.locked_down[i]:
                    units, money = units + diff / o, money - diff * (1 - fee_sell)
                    trades, order = trades + 1, None
        value = units * m.close[i] + money
        curve.append(value)
        weight.append(money / value)
        out[i - start] = held
        if cash:
            if every:
                y0, m0 = int(m.dates[i][:4]), int(m.dates[i][5:7])
                last = i == n - 1 or m.dates[i + 1][:7] != m.dates[i][:7]
                if last and (y0 * 12 + m0) % every == 0:
                    order = True
            elif abs(money / value - cash) > band:
                order = True
    curve[-1] = units * m.close[-1] * (1 - fee_sell) + money
    return {"curve": np.array(curve) / curve[0], "cash": np.array(weight), "out": out, "trades": trades,
            "rounds": rounds, "turnover": turnover}  # fmt: skip


def shuffled(m, start, out, sims=SIMS, seed=SEED):
    """隨機對照：同一串「空出幾成」整段平移到隨機的起點（頭尾相接），持股比例與進出次數不變，只是時機沒有意義。

    用收盤對收盤近似，真實的那串也用同一個算法，才能互相比較。回傳 (真實終值, 隨機終值陣列)。
    """
    c = m.close[start:]
    r = c[1:] / c[:-1] - 1
    cost = FEE + TAX / 2

    def final(o):
        w = 1 - o / 10
        # 當天的部位是前一天收盤時的持股；換手在當天扣成本
        return float(np.prod(1 + w[:-1] * r) * np.prod(1 - cost * np.abs(np.diff(w))))

    rng = np.random.default_rng(seed)
    shifts = rng.integers(1, len(out), size=sims)
    return final(out), np.array([final(np.roll(out, s)) for s in shifts])


# --- 統計 ---------------------------------------------------------------------


def bears(tr, dates, depth=BEAR):
    """含息大盤從前高跌 depth 以上的波段：(高點, 低點, 回到前高或 None) 的位置。"""
    out, top, low = [], 0, 0
    for i in range(1, len(tr) + 1):
        if i == len(tr) or tr[i] >= tr[top]:
            if tr[low] / tr[top] - 1 <= -depth:
                out.append((top, low, i if i < len(tr) else None))
            top = low = i
        elif tr[i] < tr[low]:
            low = i
    return out


def round_stats(rounds):
    x = np.array([r[2] for r in rounds])
    if not x.size:
        return {"n": 0, "mean": None, "median": None, "win": None, "best": None, "worst": None}
    return {"n": int(x.size), "mean": _r(x.mean()), "median": _r(np.median(x)), "win": _r((x > 0).mean()),
            "best": _r(x.max()), "worst": _r(x.min())}  # fmt: skip


def beat_share(curve, base, days):
    """任一天開始、抱 days 個交易日，贏過一直放著的比例。"""
    if len(curve) <= days:
        return None
    return float(np.mean(curve[days:] / curve[:-days] > base[days:] / base[:-days]))


def run_asset(doc, sid, dates, price):
    name, limit = ASSETS[sid]
    if sid == INDEX:
        m = Market(dates, {d: [doc["taiex_tr"][d]] * 2 for d in dates}, [], limit)
    else:
        m = Market(dates, doc["bars"][sid], doc["events"][sid], limit)
    start = max(int(np.argmax(~np.isnan(m.close))), SLOW - 1)
    targets = ladder_targets(price)
    res = {HOLD: simulate(m, start), RULE: simulate(m, start, targets)}
    for c in CASH:
        res[cash_name(c)] = simulate(m, start, cash=c)
    return {"name": name, "m": m, "start": start, "dates": dates[start:], "res": res}


def variants(doc, sid, a, price):
    """換參數：回傳 [(說明, 模擬結果)]。"""
    m, start = a["m"], a["start"]
    own = np.where(np.isnan(m.close), m.close[start], m.close)
    cases = [
        ("主規則（月線 20 日、季線 60 日）", ladder_targets(price), {}),
        ("站回也不補，只靠續跌加回", ladder_targets(price, refill="none"), {}),
        ("站回季線才一次補滿", ladder_targets(price, refill="slow"), {}),
        ("拿掉續跌加回，只在站回時補", ladder_targets(price, ladder=False), {}),
        ("加碼價位都從季線跌破價算", ladder_targets(price, step="entry"), {}),
        ("連續 3 天才算跌破或站回", ladder_targets(price, confirm=3), {}),
        ("均線改 10 日／20 日", ladder_targets(price, 10, 20), {}),
        ("均線改 60 日／120 日", ladder_targets(price, 60, 120), {}),
        ("均線改 120 日／240 日", ladder_targets(price, 120, 240), {}),
        ("改看 ETF 自己的均線", ladder_targets(own), {}),
        ("現金年利率 1%", ladder_targets(price), {"interest": 0.01}),
        ("不計成本", ladder_targets(price), {"costs": False}),
    ]
    return [(label, simulate(m, start, t, **kw)) for label, t, kw in cases]


# --- 輸出 ---------------------------------------------------------------------


def build_report(doc, sims=SIMS):
    dates = sorted(d for d in doc["taiex"] if d in doc["taiex_tr"])
    price = np.array([doc["taiex"][d] for d in dates])
    tr = np.array([doc["taiex_tr"][d] for d in dates])
    runs = {sid: run_asset(doc, sid, dates, price) for sid in ASSETS}
    names = list(next(iter(runs.values()))["res"])
    tones = {HOLD: None, RULE: 1}

    def group(a):
        return f"{a['name']}（{a['dates'][0]} 起）"

    summary, rnds, luck, rolls, sens, bars = [], [], [], [], [], {}
    for sid, a in runs.items():
        d, base = a["dates"], a["res"][HOLD]["curve"]
        yrs = years_between(d[0], d[-1])
        bars[sid] = {
            "title": f"{a['name']}：100 萬變成多少",
            "note": f"{d[0]} 投入，算到 {d[-1]}（{yrs:.0f} 年），已扣成本。灰色是一直放著。",
            "chart": {"type": "bars", "rows": []},
        }
        for n in names:
            r = a["res"][n]
            s = stats(r["curve"], d)
            summary.append({
                "group": group(a), "g": n, **{k: _r(s[k], 6) for k in ("total", "cagr", "mdd", "vol")},
                "cash": _r(r["cash"].mean()), "eff": _r(s["cagr"] / -s["mdd"], 2), "tpy": _r(r["trades"] / yrs, 1),
            })  # fmt: skip
            bars[sid]["chart"]["rows"].append({
                "label": n, "value": _r(r["curve"][-1] * 100, 1), "text": f"{r['curve'][-1] * 100:,.0f} 萬",
                "tone": tones.get(n, 2), "note": f"年化 {s['cagr']:+.1%}，最多跌過 {-s['mdd']:.0%}",
            })  # fmt: skip
            if n != HOLD:
                rolls.append({"group": group(a), "g": n, **{f"y{y}": _r(beat_share(r["curve"], base, y * 244)) for y in (1, 3, 5)}})
        rnds.append({"g": a["name"], **round_stats(a["res"][RULE]["rounds"])})
        real, sim = shuffled(a["m"], a["start"], a["res"][RULE]["out"], sims)
        luck.append({"g": a["name"], "real": _r(real - 1), "med": _r(np.median(sim) - 1),
                     "lo": _r(np.percentile(sim, 5) - 1), "hi": _r(np.percentile(sim, 95) - 1),
                     "rank": _r((sim < real).mean())})  # fmt: skip
        for label, r in variants(doc, sid, a, price):
            s = stats(r["curve"], d)
            sens.append({"group": group(a), "g": label, "total": _r(s["total"]), "diff": _r(s["total"] - (base[-1] - 1)),
                         "cagr": _r(s["cagr"], 6), "mdd": _r(s["mdd"]), "tpy": _r(r["trades"] / yrs, 1)})  # fmt: skip

    bear_rows = []
    for top, low, back in bears(tr, dates):
        for a in runs.values():
            i, j = top - a["start"], low - a["start"]
            if i < 0:
                continue
            k = (back if back is not None else len(dates) - 1) - a["start"]
            h, r = a["res"][HOLD]["curve"], a["res"][RULE]["curve"]
            bear_rows.append({
                "group": f"{dates[top]} ～ {dates[low]}（含息大盤 {tr[low] / tr[top] - 1:.0%}）", "g": a["name"],
                "hd": _r(h[j] / h[i] - 1), "rd": _r(r[j] / r[i] - 1), "back": dates[back] if back is not None else "尚未",
                "hb": _r(h[k] / h[i] - 1), "rb": _r(r[k] / r[i] - 1),
            })  # fmt: skip

    long = runs[INDEX]
    ends = month_ends(long["dates"])

    def relative(a):
        shift = a["start"] - long["start"]
        c = a["res"][RULE]["curve"] / a["res"][HOLD]["curve"]
        return [_r(c[i - shift], 3) if i >= shift else None for i in ends]

    def worst(curve):
        dd = curve / np.maximum.accumulate(curve) - 1
        return [_r(dd[a : b + 1].min()) for a, b in zip([0, *[i + 1 for i in ends[:-1]]], ends)]

    labels = [long["dates"][i][:7] for i in ends]
    by_year = {(sid, n): yearly(a["res"][n]["curve"], a["dates"]) for sid, a in runs.items() for n in (HOLD, RULE)}
    end = dates[-1]
    year_rows = []
    for y in by_year[INDEX, HOLD]:
        part = y == long["dates"][0][:4] or (y == end[:4] and end[5:] < "12-28")
        row = {"g": f"{y}*" if part else y}
        for sid in ASSETS:
            h, r = by_year[sid, HOLD].get(y), by_year[sid, RULE].get(y)
            row |= {f"{sid}h": _r(h), f"{sid}r": _r(r), f"{sid}d": _r(r - h) if h is not None else None}
        year_rows.append(row)

    return {
        "slug": SLUG,
        "title": TITLE,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "data_range": {"start": long["dates"][0], "end": end, "trading_days": len(long["dates"]) - 1, "adjusted": True},
        "question": "大盤跌破月線、季線分批賣，續跌分批加回，站上均線就回補，長期會贏過一直放著嗎？固定留一部分現金呢？",
        "foldMethod": True,
        "method": [
            "滿倉算 10 成。加權指數收盤跌破月線（20 日）賣 2 成，跌破季線（60 日）再賣 3 成，最多空出 5 成。",
            "從跌破季線那天的收盤起算，指數再跌 5% 加回 2 成，之後每再跌 10%（從上一個加碼價位算）加回 1 成，直到現金用完。",
            "收盤站回月線，補回月線賣的 2 成；站回季線，補回季線賣的 3 成。續跌時已經加回的不重複買。這是對「站上就回補」的解讀。",
            "訊號只用當天收盤以前的資料，隔一個交易日用 ETF 開盤價成交。開盤就鎖漲跌停時順延一天。含息大盤沒有可成交的開盤價，改用隔日收盤價。",
            f"現金固定比率：現金占比偏離目標超過 {BAND:.0%}，隔天開盤調回目標。",
            f"成本：買賣手續費各 {FEE:.4%}，賣出證交稅 {TAX:.1%}。配息在除息日再投入，分割已還原。現金不計利息，所得稅不計。",
            f"隨機對照：把真實的「空出幾成」整段平移到隨機的起點，重複 {sims:,} 次。持股比例和進出次數都一樣，差別只剩時機。",
            f"資料來源：臺灣證券交易所，{doc['fetched']} 抓取。0050 從 2010 年起（證交所個股日資料只提供到這裡），00631L 從 2014 年上市後起。",
            (
                "限制：均線天數與賣買成數是看過行情後才訂的，不代表未來也有效；"
                "含息大盤是模擬，不能直接買到；0050 和 00631L 的資料都不包含 2008 年的空頭。"
            ),
        ],
        "sections": [
            *bars.values(),
            {
                "title": "報酬與風險總表",
                "note": "「年化 ÷ 最大回檔」越高，代表每承受 1% 的回檔換到越多報酬。平均現金是整段期間現金占比的平均。",
                "table": {
                    "columns": [_col("g", "做法", "text"), _col("cagr", "年化報酬", "pct0", True), _col("mdd", "最大回檔", "pct0", True),
                                _col("eff", "年化 ÷ 最大回檔"), _col("total", "總報酬", "pct0", True), _col("vol", "年化波動", "pct0"),
                                _col("cash", "平均現金", "pct0"), _col("tpy", "每年交易次數")],
                    "rows": summary,
                },
            },
            {
                "title": "均線分批和一直放著的差距",
                "note": "均線分批的淨值 ÷ 一直放著的淨值。1 代表打平，線往下代表落後變多。",
                "chart": {"type": "line", "fmt": "num", "labels": labels, "series": [
                    {"name": a["name"], "values": relative(a), "tone": tone} for a, tone in zip(runs.values(), (3, 2, 1))]},
            },
            {
                "title": "含息大盤：離前高跌了多少",
                "note": "每個月取跌最深的一天。",
                "chart": {"type": "line", "fmt": "pct0", "labels": labels, "series": [
                    {"name": RULE, "values": worst(long["res"][RULE]["curve"]), "tone": 1},
                    {"name": cash_name(0.3), "values": worst(long["res"][cash_name(0.3)]["curve"]), "tone": 2},
                    {"name": HOLD, "values": worst(long["res"][HOLD]["curve"]), "dash": True}]},
            },
            {
                "title": "每次大跌時，均線分批有沒有保護到",
                "note": f"含息大盤從前高跌 {BEAR:.0%} 以上的每一段。「回到前高時」是大盤回到前高那天；還沒回到的算到資料最後一天。",
                "table": {"columns": [_col("g", "標的", "text"), _col("hd", "高點到低點：放著", "pct0", True),
                                      _col("rd", "高點到低點：均線", "pct0", True), _col("back", "大盤回到前高", "text"),
                                      _col("hb", "回到前高時：放著", "pct0", True), _col("rb", "回到前高時：均線", "pct0", True)],
                          "rows": bear_rows},
            },
            {
                "title": "每一輪賣出再補滿，有沒有買得更便宜",
                "note": "從滿倉開始賣，到再次滿倉算一輪。數字是持有單位數的增減（已扣成本），大於 0 代表這一輪有賺到差價。",
                "table": {"columns": [_col("g", "標的", "text"), _col("n", "輪數", "int"), _col("win", "有賺到的比例", "pct0"),
                                      _col("mean", "平均", "pct", True), _col("median", "中位數", "pct", True),
                                      _col("best", "最好", "pct", True), _col("worst", "最差", "pct", True)],
                          "rows": rnds},
            },
            {
                "title": "是時機有用，還是只因為持股比較少",
                "note": "和同樣持股比例、同樣進出次數，但時機隨機的結果比。贏過隨機的比例接近 50% 代表時機沒有幫助。這張表兩邊都改用收盤價近似計算，所以均線分批的總報酬和上面的總表略有不同。",
                "table": {"columns": [_col("g", "標的", "text"), _col("real", "均線分批總報酬", "pct0", True),
                                      _col("med", "隨機中位數", "pct0", True), _col("lo", "隨機最差 5%", "pct0", True),
                                      _col("hi", "隨機最好 5%", "pct0", True), _col("rank", "贏過隨機的比例", "pct0")],
                          "rows": luck},
            },
            {
                "title": "換參數還成立嗎", "fold": True,
                "table": {"columns": [_col("g", "做法", "text"), _col("total", "總報酬", "pct0", True),
                                      _col("diff", "比一直放著", "pct0", True), _col("cagr", "年化報酬", "pct0", True),
                                      _col("mdd", "最大回檔", "pct0", True), _col("tpy", "每年交易次數")],
                          "rows": sens},
            },
            {
                "title": "任一天開始，贏過一直放著的比例", "fold": True,
                "note": "每個交易日都當一次起點。樣本彼此重疊。",
                "table": {"columns": [_col("g", "做法", "text"), _col("y1", "抱 1 年", "pct0"), _col("y3", "抱 3 年", "pct0"),
                                      _col("y5", "抱 5 年", "pct0")], "rows": rolls},
            },
            {
                "title": "每年報酬", "fold": True,
                "note": "* 不是完整年度。差距是均線分批減一直放著。",
                "table": {"columns": [_col("g", "年度", "text"),
                                      *[_col(f"{s}{k}", f"{'大盤' if s == INDEX else s} {t}", "pct0", True) for s in ASSETS
                                        for k, t in (("h", "放著"), ("r", "均線"), ("d", "差距"))]],
                          "rows": year_rows},
            },
        ],
    }  # fmt: skip


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--inputs", default=os.path.join(root(), "docs", "data", "leverage", "timing.json"))
    p.add_argument("--out", default=os.path.join(root(), "docs", "research", f"{SLUG}.json"))
    a = p.parse_args(argv)
    with open(a.inputs, encoding="utf-8") as f:
        report = build_report(json.load(f))
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(report["data_range"])
    for s in report["sections"]:
        if "table" in s and s["title"].startswith("報酬"):
            for r in s["table"]["rows"]:
                print(f"{r['group']} {r['g']} {r['total']:+.1%} 年化 {r['cagr']:.1%} 最大回檔 {r['mdd']:.1%}")


if __name__ == "__main__":
    main()
