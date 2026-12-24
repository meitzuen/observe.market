import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import fetch_leverage_inputs as f  # noqa: E402
import research_leverage_compare as r  # noqa: E402

DATES = ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-08"]


def futures(near, far, fsp=None):
    """近月 202401 在 01-05 結算；near／far 是每天的結算價。"""
    rows = {}
    for d, a, b in zip(DATES, near, far):
        rows[d] = ([["202401", a, a]] if a is not None else []) + [["202402", b, b]]
    settlement = {"202401": ["2024-01-05", fsp], "202402": ["2024-02-21", None]}
    return r.Futures(rows, settlement, DATES)


class CurveTest(unittest.TestCase):
    def test_dividend_and_split_are_not_losses(self):
        closes = {"2024-01-02": 100.0, "2024-01-03": 98.0, "2024-01-08": 24.5}
        events = [["2024-01-03", "除息", 100.0, 98.0], ["2024-01-08", "分割", 98.0, 24.5]]
        np.testing.assert_allclose(r.etf_curve(closes, events, DATES), [1, 1, 1, 1, 1])

    def test_event_without_close_is_an_error(self):
        with self.assertRaises(ValueError):
            r.etf_curve({"2024-01-02": 100.0}, [["2024-01-04", "除息", 100.0, 98.0]], DATES)

    def test_roll_gap_is_not_profit(self):
        # 兩個契約都沒漲跌，只差 5 點價差：轉倉本身不能產生損益
        c, lev = r.futures_curve(futures([100] * 5, [95] * 5), 2, costs=False)
        np.testing.assert_allclose(c, 1)
        np.testing.assert_allclose(lev, 2)

    def test_backwardation_converges_into_gain(self):
        # 01-04 用 95 轉到次月，次月之後漲到 100：多單賺到收斂的 5 點
        c, _ = r.futures_curve(futures([100] * 5, [95, 95, 95, 97, 100]), 1, costs=False)
        self.assertAlmostEqual(c[-1], 100 / 95)

    def test_rolls_the_day_before_settlement(self):
        fut = futures([100] * 5, [95] * 5)
        self.assertEqual([fut.front(i, 1) for i in range(5)], ["202401"] * 2 + ["202402"] * 3)
        self.assertEqual(r.roll_spreads(fut), [("2024-01-04", 100, 95)])

    def test_settlement_day_uses_final_settlement_price(self):
        fut = futures([100, 100, 100, None, None], [100] * 5, fsp=110.0)
        c, _ = r.futures_curve(fut, 1, offset=0, costs=False)
        self.assertAlmostEqual(c[3], 1.10)

    def test_rebalance_modes_and_costs(self):
        fut = futures([100, 110, 121, 121, 121], [100, 110, 121, 121, 121])
        fixed, _ = r.futures_curve(fut, 2, rebalance="none", costs=False)
        daily, _ = r.futures_curve(fut, 2, rebalance="daily", costs=False)
        self.assertAlmostEqual(fixed[-1], 1.42)  # 2 × 21 點
        self.assertAlmostEqual(daily[-1], 1.44)  # 每天 +20%
        self.assertLess(r.futures_curve(fut, 2)[0][-1], r.futures_curve(fut, 2, costs=False)[0][-1])


    def test_unsettled_contract_uses_third_wednesday(self):
        self.assertEqual(r.third_wednesday("202701"), "2027-01-20")
        self.assertEqual(r.third_wednesday("202704"), "2027-04-21")
        fut = r.Futures({d: [["202401", 100, 100], ["202402", 95, 95]] for d in DATES}, {}, DATES)
        self.assertEqual(fut.front(4, 1), "202401")


class StatsTest(unittest.TestCase):
    def test_drawdown_and_recovery(self):
        dd, top, low, back = r.drawdown(np.array([1, 1.2, 0.9, 1.0, 1.3]), DATES)
        self.assertAlmostEqual(dd, -0.25)
        self.assertEqual((top, low, back), (DATES[1], DATES[2], DATES[4]))
        self.assertIsNone(r.drawdown(np.array([1, 1.2, 0.9, 1.0, 1.1]), DATES)[3])

    def test_yearly_compounds_to_total(self):
        dates = ["2019-12-31", "2020-06-30", "2020-12-31", "2021-12-30"]
        y = r.yearly(np.array([1, 0.8, 1.1, 1.21]), dates)
        self.assertEqual(list(y), ["2020", "2021"])
        self.assertAlmostEqual((1 + y["2020"]) * (1 + y["2021"]), 1.21)


class ParseTest(unittest.TestCase):
    def test_futures_keeps_regular_session_monthly_contracts(self):
        tail = ",1,1,1,1,,{s},,"
        head = "交易日期,契約,到期月份(週別),開,高,低,收,漲跌價,漲跌%,量,結算價,oi,b,a,h,l,暫停,交易時段,\n"
        text = head + "".join(
            f"2024/01/02,TX,{m},1,1,1,{c},0,0%,5,{s},9{tail.format(s=ses)}\n"
            for m, c, s, ses in (("202402  ", 95, 96, "一般"), ("202401  ", 100, "-", "一般"), ("202401W1", 1, 1, "一般"),
                                 ("202401/202402", 1, 1, "一般"), ("202401  ", 7, "-", "盤後"), ("202403", 90, 90, "一般"))
        )  # fmt: skip
        self.assertEqual(f.parse_futures(text), {"2024-01-02": [["202401", 100.0, None], ["202402", 95.0, 96.0]]})

    def test_merge_keeps_old_days_and_prefers_new(self):
        def doc(day, price):
            return {**{k: {day: price} for k in ("taiex", "taiex_tr", "futures", "settlement")},
                    "etf": {"0050": {day: price}}, "events": {"0050": [["2024-01-03", "除息", 100, price]]}}  # fmt: skip

        m = f.merge(doc("2024-01-02", 1), doc("2024-01-04", 2))
        self.assertEqual(m["etf"]["0050"], {"2024-01-02": 1, "2024-01-04": 2})
        self.assertEqual(m["events"]["0050"], [["2024-01-03", "除息", 100, 2]])
        self.assertEqual(f.merge(None, {"a": 1}), {"a": 1})

    def test_final_settlement_price_skips_weeklies(self):
        html = "<td>2020/09/23</td> <td>202009W4</td><td>12577</td><td>2020/09/16</td><td>202009 </td><td>12,969</td>"
        self.assertEqual(f.parse_fsp(html), {"202009": ["2020-09-16", 12969.0]})


if __name__ == "__main__":
    unittest.main()
