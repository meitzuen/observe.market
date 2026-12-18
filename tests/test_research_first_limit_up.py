import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import research_first_limit_up as r  # noqa: E402


def day(i):
    return f"2024-{1 + i // 28:02d}-{1 + i % 28:02d}"


def bars_from(closes, opens=None, highs=None, lows=None, vol=1e7):
    out = []
    for i, c in enumerate(closes):
        o = opens[i] if opens else c
        h = highs[i] if highs else max(o, c)
        lo = lows[i] if lows else min(o, c)
        out.append({"date": day(i), "open": o, "high": h, "low": lo, "close": c, "volume": vol})
    return out


def flat(n, price=100.0):
    return [price] * n


class FirstLimitUpTest(unittest.TestCase):
    def test_limit_up_and_locked(self):
        closes = flat(30)
        closes[25] = 110.0  # 漲停（收最高）
        opens = list(closes)
        opens[25] = 103.0  # 非一字
        p = r.Panel([("twse", "1111", bars_from(closes, opens=opens), [])])
        lu, locked = r.limit_up_matrix(p)
        self.assertTrue(lu[25, 0])
        self.assertFalse(locked[25, 0])
        self.assertEqual(int(lu.sum()), 1)

    def test_close_below_high_is_not_limit_up(self):
        closes = flat(30)
        closes[25] = 110.0
        highs = list(closes)
        highs[25] = 110.5
        p = r.Panel([("twse", "1111", bars_from(closes, highs=highs), [])])
        lu, _ = r.limit_up_matrix(p)
        self.assertFalse(lu.any())

    def test_ex_dividend_not_confused(self):
        # 除息日原始收盤看起來沒漲，還原後漲 10%：要算漲停
        closes = flat(30)
        for i in range(25, 30):
            closes[i] = 105.0
        # f = 參考價 / 前收；參考價 95.45 → 收 105 ≈ +10%
        p2 = r.Panel([("twse", "1111", bars_from(closes), [(day(25), 95.45 / 100)])])
        lu2, _ = r.limit_up_matrix(p2)
        self.assertTrue(lu2[25, 0])

    def test_first_mask_lookback(self):
        lu = np.zeros((40, 1), bool)
        lu[22, 0] = True
        lu[30, 0] = True  # 距上一根 8 天：不是第一根
        f = r.first_mask(lu, 20)
        self.assertTrue(f[22, 0])
        self.assertFalse(f[30, 0])
        self.assertTrue(r.first_mask(lu, 5)[30, 0])
        # 歷史不足 lookback 天不算
        lu2 = np.zeros((40, 1), bool)
        lu2[10, 0] = True
        self.assertFalse(r.first_mask(lu2, 20)[10, 0])

    def test_forward_returns_and_report(self):
        n = 60
        closes = flat(n)
        closes[25] = 110.0
        opens = list(closes)
        opens[25] = 104.0
        closes[26] = 115.0
        opens[26] = 112.0
        for i in range(27, n):
            closes[i] = opens[i] = 121.0
        bench = flat(n, 50.0)
        p = r.Panel([
            ("twse", "1111", bars_from(closes, opens=opens), []),
            ("tpex", "2222", bars_from(bench), []),
        ])
        a1, b1 = r.forward_returns(p, 1)
        self.assertAlmostEqual(a1[25, 0], 115 / 112 - 1)
        self.assertAlmostEqual(b1[25, 0], 115 / 110 - 1)
        res = r.analyze(p)
        self.assertEqual(res["n_signals"], 1)
        s5 = res["A"][5]
        self.assertEqual(s5["n"], 1)
        self.assertAlmostEqual(s5["mean"], 121 / 112 - 1)
        self.assertAlmostEqual(s5["net"], 121 / 112 - 1 - r.COST)
        # 基準是兩檔等權：(121/112-1 + 0)/2
        self.assertAlmostEqual(s5["excess"], (121 / 112 - 1) / 2)
        self.assertEqual(res["next_day"]["全部"]["n"], 1)
        self.assertAlmostEqual(res["next_day"]["全部"]["gap"], 112 / 110 - 1)
        rep = r.build_report(res, {"start": day(0), "end": day(n - 1)})
        self.assertEqual(rep["slug"], r.SLUG)
        self.assertEqual(len(rep["sections"][0]["table"]["rows"]), len(r.HOLDS))

    def test_illiquid_excluded(self):
        closes = flat(40)
        closes[25] = 110.0
        p = r.Panel([("twse", "1111", bars_from(closes, vol=1000), [])])
        self.assertEqual(r.analyze(p)["n_signals"], 0)


if __name__ == "__main__":
    unittest.main()
