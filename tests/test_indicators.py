"""indicators.py 單元測試：每個指標用 5～30 筆小序列手算預期值。"""

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import indicators as ind  # noqa: E402


def bars(closes, highs=None, lows=None, opens=None, vols=None, start_day=1):
    out = []
    for i, c in enumerate(closes):
        out.append(
            {
                "date": f"2024-01-{start_day + i:02d}",
                "open": (opens or closes)[i],
                "high": (highs or closes)[i],
                "low": (lows or closes)[i],
                "close": c,
                "volume": (vols or [1000] * len(closes))[i],
            }
        )
    return out


class Approx(unittest.TestCase):
    def assertSeq(self, got, want, places=9):
        self.assertEqual(len(got), len(want))
        for i, (g, w) in enumerate(zip(got, want)):
            if w is None:
                self.assertIsNone(g, f"index {i}")
            else:
                self.assertIsNotNone(g, f"index {i}")
                self.assertAlmostEqual(g, w, places=places, msg=f"index {i}")


class PriceTest(Approx):
    def test_ma(self):
        b = bars([1, 2, 3, 4, 5])
        self.assertSeq(ind.ma(b, 3), [None, None, 2, 3, 4])
        self.assertSeq(ind.ma(b, 5), [None, None, None, None, 3])

    def test_ma_prev_lag(self):
        b = bars([1, 2, 3, 4, 5, 6, 7])
        # MA(3) = [-, -, 2, 3, 4, 5, 6]，往前 2 根
        self.assertSeq(ind.ma200_prev22(b, n=3, lag=2), [None, None, None, None, 2, 3, 4])

    def test_hhv_prev_excludes_today(self):
        b = bars([1] * 6, highs=[5, 3, 4, 6, 2, 7])
        self.assertSeq(ind.hhv_prev(b, 3), [None, None, None, 5, 6, 6])

    def test_high_low_52w_include_today(self):
        b = bars([1] * 5, highs=[5, 3, 4, 6, 2], lows=[1, 0.5, 2, 3, 1.5])
        self.assertSeq(ind.high_52w(b, 3), [None, None, 5, 6, 6])
        self.assertSeq(ind.low_52w(b, 3), [None, None, 0.5, 0.5, 1.5])

    def test_clv(self):
        b = bars([8, 7], highs=[10, 7], lows=[5, 7])
        self.assertSeq(ind.clv(b), [0.6, 1.0])


class VolumeTest(Approx):
    def test_vma_prev_and_vol_ratio(self):
        b = bars([1, 1, 1, 1, 1], vols=[10, 20, 30, 40, 0])
        self.assertSeq(ind.vma_prev(b, 3), [None, None, None, 20, 30])
        self.assertSeq(ind.vol_ratio(b, 3), [None, None, None, 2.0, 0.0])

    def test_vol_ratio_zero_average_is_null(self):
        b = bars([1, 1, 1, 1], vols=[0, 0, 0, 5])
        self.assertSeq(ind.vol_ratio(b, 3), [None, None, None, None])

    def test_turnover_ma_uses_raw_close(self):
        b = bars([10, 20, 30], vols=[1, 2, 3])
        self.assertSeq(ind.turnover_ma(b, 2), [None, 25, 65])
        b[2]["close_raw"] = 60  # 還原後收盤不同時，金額用原始價
        self.assertSeq(ind.turnover_ma(b, 2), [None, 25, 110])

    def test_obv(self):
        b = bars([10, 11, 11, 10, 12], vols=[5, 6, 7, 8, 9])
        self.assertSeq(ind.obv(b), [0, 6, 6, -2, 7])
        self.assertSeq(ind.obv_hhv_prev(b, 2), [None, None, 6, 6, 6])

    def test_udvr(self):
        b = bars([10, 11, 10, 12, 12, 11], vols=[1, 2, 3, 4, 5, 6])
        self.assertSeq(ind.udvr(b, 3), [None, None, None, 2.0, 4 / 3, 4 / 6])

    def test_udvr_no_down_days_is_null(self):
        b = bars([1, 2, 3, 4, 5])
        self.assertSeq(ind.udvr(b, 3), [None] * 5)


class ReturnTest(Approx):
    def test_chg_and_ret(self):
        b = bars([10, 11, 9.9, 9])
        self.assertSeq(ind.chg(b), [None, 0.1, -0.1, 9 / 9.9 - 1])
        b = bars([10, 12, 15, 9])
        self.assertSeq(ind.ret(b, 2), [None, None, 0.5, -0.25])

    def test_rs_raw_weights(self):
        b = bars([10, 11, 12, 13, 14, 15])
        # ns=(1,2,3,4) 在第 5 根：R1=15/14-1、R2=15/13-1、R3=15/12-1、R4=15/11-1
        want = 0.4 * (15 / 14 - 1) + 0.2 * (15 / 13 - 1) + 0.2 * (15 / 12 - 1) + 0.2 * (15 / 11 - 1)
        got = ind.rs_raw(b, ns=(1, 2, 3, 4))
        self.assertSeq(got, [None, None, None, None, 0.4 * (14 / 13 - 1) + 0.2 * (14 / 12 - 1) + 0.2 * (14 / 11 - 1) + 0.2 * (14 / 10 - 1), want])

    def test_rs_rank(self):
        r = ind.rs_rank({"a": 0.1, "b": 0.2, "c": 0.3, "d": None})
        self.assertEqual(set(r), {"a", "b", "c"})
        self.assertAlmostEqual(r["a"], 0)
        self.assertAlmostEqual(r["b"], 49.5)
        self.assertAlmostEqual(r["c"], 99)
        tie = ind.rs_rank({"a": 1, "b": 1, "c": 2})
        self.assertAlmostEqual(tie["a"], 24.75)
        self.assertAlmostEqual(tie["b"], 24.75)
        self.assertEqual(ind.rs_rank({"x": 5}), {"x": 99.0})
        self.assertEqual(ind.rs_rank({}), {})


class RsiTest(Approx):
    def test_rsi2_wilder_hand_computed(self):
        b = bars([10, 11, 10, 12, 12, 11])
        # 種子 avgU=avgD=0.5 → 50；+2 → (1.25, 0.25) → 83.33；0 → (0.625, 0.125) → 83.33；
        # −1 → (0.3125, 0.5625) → 100 − 100/(1+0.5556)
        self.assertSeq(ind.rsi(b, 2), [None, None, 50, 100 - 100 / 6, 100 - 100 / 6, 100 - 100 / (1 + 0.3125 / 0.5625)])
        _, au, ad = ind.rsi_state(b, 2)
        self.assertSeq(au, [None, None, 0.5, 1.25, 0.625, 0.3125])
        self.assertSeq(ad, [None, None, 0.5, 0.25, 0.125, 0.5625])

    def test_rsi_all_up_is_100(self):
        self.assertSeq(ind.rsi(bars([1, 2, 3, 4, 5]), 2), [None, None, 100, 100, 100])

    def test_rsi_step_continues_state(self):
        b = bars([10, 11, 10, 12, 12, 11])
        _, au, ad = ind.rsi_state(b[:5], 2)
        u, d = ind.rsi_step(au[-1], ad[-1], 11 - 12, 2)
        self.assertAlmostEqual(ind.rsi_value(u, d), ind.rsi(b, 2)[-1])


class AdjustTest(Approx):
    def test_ex_dividend_gap_is_removed(self):
        b = bars([100, 100, 100, 90, 90, 90])
        rows = ind.compute_all(b, factors=[("2024-01-04", 0.9)])
        self.assertSeq([r["cf"] for r in rows], [1, 1, 1, 0.9, 0.9, 0.9])
        self.assertSeq([r["chg"] for r in rows], [None, 0, 0, 0, 0, 0])
        self.assertAlmostEqual(rows[3]["chg_raw"], -0.1)
        # MA5 換回 T 日原始價尺度：還原序列全是 100 → 100 × 0.9
        self.assertAlmostEqual(rows[4]["ma5"], 90)
        self.assertEqual(rows[3]["close"], 90)  # 原始價保留
        # 除息日不算下跌：OBV 不變
        self.assertSeq([r["obv"] for r in rows], [0] * 6)

    def test_future_factor_does_not_change_past(self):
        b = bars([100, 101, 102, 91, 92])
        before = ind.compute_all(b[:3], factors=[("2024-01-04", 0.9)])
        after = ind.compute_all(b, factors=[("2024-01-04", 0.9)])
        self.assertEqual(before, after[:3])

    def test_limit_locked(self):
        self.assertTrue(ind.is_limit_locked({"open": 11, "high": 11, "low": 11, "close": 11, "chg_raw": 0.1}))
        self.assertFalse(ind.is_limit_locked({"open": 10.9, "high": 11, "low": 10.9, "close": 11, "chg_raw": 0.1}))
        self.assertFalse(ind.is_limit_locked({"open": 11, "high": 11, "low": 11, "close": 11, "chg_raw": 0.05}))


class LookAheadTest(unittest.TestCase):
    def test_appending_future_bars_keeps_past_values(self):
        rnd = random.Random(7)
        c, seq = 50.0, []
        for _ in range(320):
            c = max(1.0, c * (1 + rnd.uniform(-0.06, 0.06)))
            h, lo = c * (1 + rnd.uniform(0, 0.03)), c * (1 - rnd.uniform(0, 0.03))
            seq.append((round(c, 2), round(h, 2), round(lo, 2), rnd.randint(0, 5000)))
        b = bars([s[0] for s in seq], highs=[s[1] for s in seq], lows=[s[2] for s in seq], vols=[s[3] for s in seq])
        for i, x in enumerate(b):
            x["date"] = f"D{i:04d}"
        factors = [("D0100", 0.95), ("D0290", 0.9)]
        t = 270
        full = ind.compute_all(b, factors)
        cut = ind.compute_all(b[: t + 1], factors)
        self.assertEqual(cut, full[: t + 1])
        # 序列夠長時 250 日類指標都有值
        last = full[t]
        for k in ("ma200_prev22", "hhv250_prev", "high_52w", "rs_raw", "udvr50", "obv_hhv55_prev", "rsi2"):
            self.assertIsNotNone(last[k], k)


if __name__ == "__main__":
    unittest.main()
