import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import research_ma_ladder as r  # noqa: E402

WARM = [100.0] * 60


def day(i):
    return f"{2020 + i // 336}-{1 + i % 336 // 28:02d}-{1 + i % 28:02d}"


def market(opens, closes=None, events=(), limit=0.1):
    closes = closes or opens
    dates = [day(i) for i in range(len(opens))]
    return r.Market(dates, {d: [o, c] for d, o, c in zip(dates, opens, closes) if o}, list(events), limit)


class TargetTest(unittest.TestCase):
    def last(self, tail, **kw):
        return list(r.ladder_targets(np.array(WARM + tail), **kw)[60:])

    def test_break_both_then_ladder_until_no_cash(self):
        # 99 同時跌破兩條線；99×0.95=94.05，之後每次 ×0.9：84.6、76.2、68.6
        self.assertEqual(self.last([99, 94, 90, 84, 76, 68, 60]), [5, 3, 3, 2, 1, 0, 0])

    def test_gap_down_crosses_several_levels_at_once(self):
        self.assertEqual(self.last([99, 80]), [5, 2])

    def test_reclaim_refills_everything(self):
        self.assertEqual(self.last([99, 101]), [5, 0])

    def test_refill_none_waits_for_the_ladder(self):
        self.assertEqual(self.last([99, 101, 102], refill="none"), [5, 5, 5])

    def test_reclaiming_only_the_fast_line_refills_two(self):
        tail = [90.0] + [85 - 0.01 * i for i in range(24)] + [92.0]  # 月線降到 85 附近，季線還在 93 以上
        out = self.last(tail)
        self.assertEqual(out[-2], 3)  # 85 < 90×0.95，加回 2 成
        self.assertEqual(out[-1], 1)  # 站回月線補 2 成，季線那份還差 1 成

    def test_no_lookahead(self):
        rng = np.random.default_rng(1)
        p = 100 * np.cumprod(1 + rng.normal(0, 0.02, 300))
        full = r.ladder_targets(p)
        for n in (100, 180, 250):
            np.testing.assert_array_equal(r.ladder_targets(p[:n]), full[:n])

    def test_confirm_ignores_one_day_dips(self):
        self.assertEqual(self.last([99, 101, 99, 98.9, 98.8], confirm=3), [0, 0, 0, 0, 5])


class SimulateTest(unittest.TestCase):
    def test_trades_at_next_open_not_signal_close(self):
        m = market([100, 100, 90, 90], [100, 95, 90, 90])
        s = r.simulate(m, 0, np.array([0, 5, 5, 5]), costs=False)
        # 第 2 天收盤訊號，第 3 天開盤 90 賣一半
        np.testing.assert_allclose(s["curve"], [1, 0.95, 0.9, 0.9])
        self.assertAlmostEqual(s["cash"][-1], 0.5)

    def test_round_counts_extra_units(self):
        m = market([100, 100, 80, 80], limit=0.5)
        s = r.simulate(m, 0, np.array([5, 0, 0, 0]), costs=False)
        self.assertAlmostEqual(s["rounds"][0][2], 0.5 + 0.5 * 100 / 80 - 1)
        self.assertAlmostEqual(s["curve"][-1], 0.8 * 1.125)

    def test_locked_limit_down_defers_the_sale(self):
        m = market([100, 90, 88, 88], [100, 90, 88, 88])
        s = r.simulate(m, 0, np.array([5, 5, 5, 5]), costs=False)
        self.assertEqual(list(s["out"]), [0, 0, 5, 5])

    def test_no_bar_means_no_trade(self):
        s = r.simulate(market([100, None, 100, 100]), 0, np.array([5, 5, 5, 5]), costs=False)
        self.assertEqual(list(s["out"]), [0, 0, 5, 5])

    def test_dividend_is_reinvested(self):
        m = market([100, 98], events=[[day(1), "除息", 100.0, 98.0]])
        np.testing.assert_allclose(m.close, [100, 100])

    def test_fixed_cash_rebalances_only_outside_band(self):
        m = market([100, 105, 160, 160], limit=1)
        s = r.simulate(m, 0, cash=0.5, costs=False)
        self.assertEqual(s["trades"], 1)
        self.assertAlmostEqual(s["cash"][-1], 0.5)

    def test_shuffle_of_constant_exposure_equals_real(self):
        rng = np.random.default_rng(2)
        m = market(list(100 * np.cumprod(1 + rng.normal(0, 0.01, 50))))
        real, sim = r.shuffled(m, 0, np.full(50, 3), sims=20)
        np.testing.assert_allclose(sim, real)


class BearTest(unittest.TestCase):
    def test_finds_drop_and_recovery(self):
        d = list(range(7))
        self.assertEqual(r.bears(np.array([1, 1.2, 0.9, 1.0, 1.3, 1.25, 0.8]), d), [(1, 2, 4), (4, 6, None)])


if __name__ == "__main__":
    unittest.main()
