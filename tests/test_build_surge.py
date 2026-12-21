import json
import os
import sys
import tempfile
import unittest
from datetime import date, timedelta

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import build_surge as bs  # noqa: E402


def cal(n, start=date(2026, 1, 5)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def rows_from(closes, dates=None, vols=None, highs=None, pcts=None):
    dates = dates or cal(len(closes))
    out = []
    for i, c in enumerate(closes):
        pct = pcts[i] if pcts else (0.0 if i == 0 else round((c / closes[i - 1] - 1) * 100, 2))
        out.append(
            {
                "date": dates[i],
                "name": "測試",
                "high": highs[i] if highs else c * 1.01,
                "close": c,
                "volume": vols[i] if vols else 1_000_000,
                "pct": pct,
            }
        )
    return out


def pos(rows):
    return {r["date"]: i for i, r in enumerate(rows)}


class LimitUpStreakTest(unittest.TestCase):
    def test_three_in_a_row(self):
        closes = [10, 10, 11, 12.1, 13.3, 13.3]
        highs = [10.1, 10.1, 11, 12.1, 13.3, 13.5]
        r = rows_from(closes, highs=highs)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c1"], [(r[4]["date"], 3)])

    def test_not_closed_at_high_breaks_streak(self):
        closes = [10, 10, 11, 12.1, 13.3]
        highs = [10.1, 10.1, 11, 12.3, 13.3]  # 第二根沒收在最高
        r = rows_from(closes, highs=highs)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c1"], [])

    def test_gap_in_trading_days_breaks_streak(self):
        closes = [10, 11, 12.1, 13.3]
        highs = closes
        d = cal(5)
        r = rows_from(closes, dates=[d[0], d[1], d[2], d[4]], highs=highs)  # 第 4 列前停牌一天
        cp = {x: i for i, x in enumerate(d)}
        ev, _ = bs.scan_stock(r, cp, d[0])
        self.assertEqual(ev["c1"], [])


class GainTest(unittest.TestCase):
    def test_month_gain_over_50(self):
        closes = [10] * 25 + [12, 14, 15.5]
        r = rows_from(closes)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual([d for d, _ in ev["c2"]], [r[-1]["date"]])
        self.assertEqual(ev["c2"][0][1], 55.0)

    def test_exactly_50_is_not_enough(self):
        r = rows_from([10] * 25 + [15])
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c2"], [])

    def test_ex_dividend_uses_change_percent(self):
        # 原始價 20 → 10（除權 1:1），交易所 change_percent = 0：不算大跌，之後漲到 16 也不算漲 60%
        closes = [20] * 25 + [10, 12, 16]
        pcts = [0.0] * 25 + [0.0, 20.0, 33.33]
        r = rows_from(closes, pcts=pcts)
        _, adj = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertAlmostEqual(adj[25], 20)
        self.assertAlmostEqual(adj[-1], 20 * 1.2 * 1.3333)

    def test_quarter_double(self):
        closes = [10] * 30 + [10 + i for i in range(1, 11)]  # 最後 20
        r = rows_from(closes)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c3"][0], (r[-1]["date"], 100.0))
        self.assertEqual(len(ev["c3"]), 1)


class VolumeCandleTest(unittest.TestCase):
    def test_volume_spike_red(self):
        closes = [100] * 21 + [108]
        vols = [1_000_000] * 21 + [5_000_000]
        r = rows_from(closes, vols=vols)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c4"], [(r[-1]["date"], 5.0)])

    def test_needs_amount(self):
        closes = [5] * 21 + [5.4]
        vols = [100_000] * 21 + [600_000]  # 金額 324 萬
        r = rows_from(closes, vols=vols)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c4"], [])


class NewHighTest(unittest.TestCase):
    def test_new_high_with_bull_alignment(self):
        closes = [50 + i * 0.5 for i in range(80)]
        r = rows_from(closes)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c5"][0][0], r[60]["date"])  # 第 61 根才有 MA60
        self.assertEqual(len(ev["c5"]), 20)

    def test_no_alignment_no_signal(self):
        closes = [100 - i * 0.5 for i in range(70)] + [200]  # 創高但均線空頭
        r = rows_from(closes)
        ev, _ = bs.scan_stock(r, pos(r), r[0]["date"])
        self.assertEqual(ev["c5"], [])


class BuildTest(unittest.TestCase):
    def test_build_writes_only_stocks_with_signals(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = cal(30)
            os.makedirs(os.path.join(tmp, "twse", "daily_price"))
            price = 10.0
            for i, day in enumerate(d):
                rows = [
                    {"id": "1111", "name": "平盤", "open": 10, "high": 10, "low": 10, "close": 10, "volume": 1000, "change_percent": 0},
                    {"id": "0050", "name": "ETF", "open": 10, "high": 10, "low": 10, "close": 10, "volume": 1000, "change_percent": 0},
                ]
                if i >= 25:
                    price = round(price * 1.1, 2)
                    pct = 10.0
                else:
                    pct = 0.0
                rows.append({"id": "2222", "name": "飆股", "open": price, "high": price, "low": price, "close": price, "volume": 5000, "change_percent": pct})
                with open(os.path.join(tmp, "twse", "daily_price", f"{day}.json"), "w") as f:
                    json.dump(rows, f)
            res = bs.build(tmp)
        self.assertEqual(res["asof"], d[-1])
        self.assertEqual([s["id"] for s in res["stocks"]], ["2222"])
        s = res["stocks"][0]
        self.assertEqual(s["market"], "twse")
        self.assertIn("c1", s["ev"])
        self.assertEqual(s["ev"]["c1"][-1], [len(res["dates"]) - 1, 5])
        self.assertIn("c2", s["ev"])


if __name__ == "__main__":
    unittest.main()
