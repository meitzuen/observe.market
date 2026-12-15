import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import strategy_signals as sg  # noqa: E402


def bars(closes, rng=0.01, vols=None, opens=None):
    out = []
    for i, c in enumerate(closes):
        o = opens[i] if opens else c * 0.995
        out.append({"date": f"d{i:03d}", "open": o, "high": max(o, c) * (1 + rng), "low": min(o, c) * (1 - rng),
                    "close": c, "volume": (vols[i] if vols else 1000)})
    return out


class NewHighTest(unittest.TestCase):
    def _series(self, last_close, last_vol=2000, high_at=100):
        closes = [80 + i * 0.1 for i in range(150)]
        closes[high_at] = 100  # 前高（距今 >= 20 日）
        closes.append(last_close)
        vols = [1000] * 150 + [last_vol]
        return bars(closes, vols=vols)

    def test_breakout_with_volume(self):
        r = sg.new_high_breakout(self._series(103))
        self.assertIsNotNone(r)
        self.assertEqual(r["days_since_high"], 50)
        self.assertEqual(r["vol_ratio"], 2.0)

    def test_needs_volume(self):
        self.assertIsNone(sg.new_high_breakout(self._series(103, last_vol=1200)))

    def test_high_too_recent(self):
        self.assertIsNone(sg.new_high_breakout(self._series(103, high_at=140)))

    def test_below_prior_high(self):
        self.assertIsNone(sg.new_high_breakout(self._series(99)))

    def test_too_short(self):
        self.assertIsNone(sg.new_high_breakout(bars([10 + i for i in range(50)])))


class RsiTest(unittest.TestCase):
    def test_wilder_extremes(self):
        self.assertEqual(sg.rsi_wilder([1, 2, 3, 4]), 100.0)
        self.assertEqual(sg.rsi_wilder([4, 3, 2, 1]), 0.0)
        self.assertIsNone(sg.rsi_wilder([1, 2]))

    def test_oversold_in_uptrend(self):
        closes = [50 + i * 0.5 for i in range(120)] + [105, 101, 98]
        r = sg.rsi2_oversold(bars(closes))
        self.assertIsNotNone(r)
        self.assertLess(r["rsi2"], 10)
        self.assertGreater(r["pct_above_ma100"], 0)

    def test_not_in_downtrend(self):
        closes = [200 - i * 0.5 for i in range(120)] + [138, 135, 132]
        self.assertIsNone(sg.rsi2_oversold(bars(closes)))


class Nr7Test(unittest.TestCase):
    def test_breakout_after_narrowest_day(self):
        closes = [100 + i * 0.2 for i in range(30)] + [106.5]
        b = bars(closes, rng=0.02)
        prev = b[-2]  # 讓昨天成為近 7 日最窄
        prev["high"], prev["low"] = prev["close"] * 1.002, prev["close"] * 0.998
        r = sg.nr7_breakout(b)
        self.assertIsNotNone(r)
        self.assertGreater(r["breakout_pct"], 0)

    def test_no_breakout_without_narrow_day(self):
        closes = [100 + i * 0.2 for i in range(30)] + [106.5]
        self.assertIsNone(sg.nr7_breakout(bars(closes, rng=0.02)))


if __name__ == "__main__":
    unittest.main()
