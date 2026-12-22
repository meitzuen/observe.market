import os
import random
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import build_indicators as bi  # noqa: E402
import strategy_momentum as sm  # noqa: E402
import tool_momentum_backtest as tb  # noqa: E402

COST = tb.COST


def day(i):
    return f"2024-{1 + i // 28:02d}-{1 + i % 28:02d}"


def make_rows(n, closes=None, opens=None, highs=None, rsi=None, ma5=None, extra=None):
    rows = []
    for i in range(n):
        c = closes[i] if closes else 100.0
        o = opens[i] if opens else c
        h = highs[i] if highs else max(o, c)
        r = {f: None for f in bi.FIELDS}
        r.update({"date": day(i), "open": o, "high": h, "low": min(o, c), "close": c, "volume": 1000.0,
                  "cf": 1.0, "turnover_ma20": 1e8, "ma200": 50.0, "rsi2": (rsi or [50] * n)[i],
                  "ma5": (ma5 or [1e9] * n)[i]})
        if extra:
            r.update(extra(i))
        rows.append(r)
    return rows


def table(stocks, market="twse"):
    t = bi.MarketTable(market, True)
    for sid, rows in stocks.items():
        t.add(sid, rows)
    t.finish()
    return t


def meanrev_horizon(report):
    return report["strategies"]["meanrev"]["horizons"]["exit"]


class MaskParityTest(unittest.TestCase):
    def test_vector_mask_matches_row_evaluate(self):
        rnd = random.Random(3)
        cfg = sm.load_config()
        n = 400
        a = np.full((n, len(bi.FIELDS)), np.nan)
        for i in range(n):
            for f in bi.FIELDS:
                if rnd.random() < 0.05:
                    continue  # 偶爾為空
                a[i, bi.FI[f]] = {
                    "rs": rnd.uniform(0, 99), "rsi2": rnd.uniform(0, 100), "clv": rnd.random(),
                    "vol_ratio": rnd.uniform(0, 4), "chg": rnd.uniform(-0.1, 0.1), "udvr50": rnd.uniform(0, 3),
                    "turnover_ma20": rnd.choice([4e7, 5e7, 9e7]), "volume": rnd.choice([0, 1000]),
                    "obv": rnd.uniform(0, 100), "obv_hhv55_prev": rnd.uniform(0, 100),
                }.get(f, rnd.uniform(8, 130))
        for s in sm.STRATEGIES:
            for ov in (None, {"n": 20, "ma50_filter": False}):
                p = sm.params_for(cfg, s, ov)
                m = tb.strategy_mask(s, a, p)
                for i in range(n):
                    row = {f: (None if np.isnan(a[i, j]) else float(a[i, j])) for j, f in enumerate(bi.FIELDS)}
                    self.assertEqual(bool(m[i]), sm.passes(s, row, p), (s, ov, i))
                self.assertTrue(m.any() or s == "trend", s)


class MeanRevBacktestTest(unittest.TestCase):
    def setUp(self):
        self.cfg = sm.load_config()

    def run_one(self, stocks, market_last=None):
        if market_last:
            stocks = dict(stocks, ZZZZ=make_rows(market_last))  # 讓全市場最後日期更晚（判斷下市）
        return tb.run({"twse": table(stocks)}, self.cfg)

    def test_exit_on_first_close_above_ma5(self):
        n = 30
        rsi = [50] * n
        rsi[5] = 5  # T=5 訊號
        closes = [100.0] * n
        opens = [100.0] * n
        opens[6] = 98.0  # T+1 開盤進場
        ma5 = [1e9] * n
        ma5[8] = 0  # T+3 收盤 > MA5 → 出場
        closes[8] = 105.0
        rep = self.run_one({"1101": make_rows(n, closes, opens, rsi=rsi, ma5=ma5)})
        h = meanrev_horizon(rep)
        self.assertEqual(h["n"], 1)
        self.assertAlmostEqual(h["mean"], 105 / 98 - 1 - COST, places=5)
        self.assertEqual(h["unfilled"], 0)

    def test_max_hold_ten_days_and_dedupe(self):
        n = 40
        rsi = [50] * n
        rsi[5] = rsi[8] = 5  # 第二個訊號在持有期間內，不計
        closes = [100.0] * n
        closes[15] = 110.0  # 進場日 6 起第 10 天 = 15
        rep = self.run_one({"1101": make_rows(n, closes, rsi=rsi)})
        h = meanrev_horizon(rep)
        self.assertEqual(h["n"], 1)
        self.assertAlmostEqual(h["mean"], 110 / 100 - 1 - COST, places=5)

    def test_limit_up_open_is_unfilled(self):
        n = 30
        rsi = [50] * n
        rsi[5] = 5
        opens = [100.0] * n
        highs = [100.0] * n
        opens[6] = highs[6] = 110.0  # T+1 開盤即漲停
        rep = self.run_one({"1101": make_rows(n, opens=opens, highs=highs, rsi=rsi)})
        h = meanrev_horizon(rep)
        self.assertEqual((h["n"], h["unfilled"]), (0, 1))

    def test_recent_signal_without_future_is_skipped_but_delisted_exits_at_last_bar(self):
        rsi = [50] * 10
        rsi[7] = 5  # 第 8 根進場，資料只到第 9 根
        live = make_rows(10, rsi=rsi)
        rep = self.run_one({"1101": live})
        self.assertEqual(meanrev_horizon(rep)["n"], 0)
        dead = make_rows(10, closes=[100.0] * 9 + [90.0], rsi=rsi)
        rep = self.run_one({"1101": dead}, market_last=20)
        h = meanrev_horizon(rep)
        self.assertEqual(h["n"], 1)
        self.assertAlmostEqual(h["mean"], 0.9 - 1 - COST, places=5)
        self.assertTrue(rep["includes_delisted"])


class FixedHorizonTest(unittest.TestCase):
    def test_ex_dividend_during_hold_and_entry_day_entitlement(self):
        rows = make_rows(8, closes=[100, 100, 95, 95, 95, 95, 95, 95],
                         extra=lambda i: {"cf": 1.0 if i < 2 else 0.95})
        t = table({"2330": rows})
        rets, _, _ = tb.trade_paths(t.arr["2330"], False, 3)
        self.assertAlmostEqual(rets[0], 0)  # hold across ex date: no artificial loss
        self.assertAlmostEqual(rets[1], 0)  # buy on ex date: no extra dividend credit

    def test_reduction_is_not_a_limit_up_but_ex_day_limit_up_is_unfilled(self):
        rows = make_rows(8, closes=[100] + [200] * 7, extra=lambda i: {"cf": 1 if i == 0 else 2})
        t = table({"2330": rows})
        rets, status, _ = tb.trade_paths(t.arr["2330"], False, 3)
        self.assertEqual(status[0], 0)
        self.assertAlmostEqual(rets[0], 0)
        rows = make_rows(8, closes=[100] + [99] * 7, extra=lambda i: {"cf": 1 if i == 0 else 0.9})
        t = table({"2330": rows})
        _, status, _ = tb.trade_paths(t.arr["2330"], False, 3)
        self.assertEqual(status[0], 1)  # 99 / 90 - 1 = 10%, despite falling versus yesterday

    def test_returns_and_benchmark(self):
        cfg = sm.load_config()
        n = 80

        def strong(i):  # 爆量長紅只在第 10 根成立
            on = i == 10
            return {"vol_ratio": 3.0 if on else 1.0, "chg": 0.05 if on else 0.0, "ma50": 90.0,
                    "open": 95.0 if on else None}

        closes = [100.0] * n
        closes[15] = 120.0  # T+5
        a = make_rows(n, closes, extra=strong)
        for i, r in enumerate(a):
            if r["open"] is None:
                r["open"] = r["close"]
        other = make_rows(n, [100.0] * 15 + [110.0] * (n - 15))  # 只當基準
        rep = tb.run({"twse": table({"2330": a, "1101": other})}, cfg)
        h5 = rep["strategies"]["volume_a"]["horizons"]["5"]
        self.assertEqual(h5["n"], 1)
        self.assertAlmostEqual(h5["mean"], 120 / 100 - 1 - COST, places=5)
        # 基準：同一天兩檔通過共同過濾，(+20% + +10%) / 2
        self.assertAlmostEqual(h5["benchmark"]["mean"], (0.2 + 0.1) / 2 - COST, places=5)
        self.assertAlmostEqual(h5["excess"], h5["mean"] - h5["benchmark"]["mean"], places=5)
        self.assertEqual(set(rep["strategies"]["trend"]["horizons"]), {"5", "20", "60"})
        self.assertEqual(rep["strategies"]["volume_a"]["horizons"]["60"]["n"], 1)
        self.assertFalse(rep["includes_delisted"])


if __name__ == "__main__":
    unittest.main()
