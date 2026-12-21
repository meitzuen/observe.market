import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(ROOT, "src"))
import run_strategies  # noqa: E402
import strategy_bollinger as bol  # noqa: E402
import strategy_common as sc  # noqa: E402
import strategy_gap as gap  # noqa: E402
import strategy_head_shoulders as hs  # noqa: E402
import strategy_vcp as vcp  # noqa: E402
import strategy_volume_candle as vc  # noqa: E402
import tool_backtest as bt  # noqa: E402


def row(sid="2330", o=100, h=101, l=99, c=100, v=1_000_000, chg=0.0, name="測試"):
    return {"id": sid, "name": name, "open": o, "high": h, "low": l, "close": c, "volume": v,
            "change": 0, "change_percent": chg}


class CommonTest(unittest.TestCase):
    def test_common_stock(self):
        self.assertTrue(sc.is_common_stock("2330"))
        self.assertFalse(sc.is_common_stock("0050"))
        self.assertFalse(sc.is_common_stock("00878"))
        self.assertFalse(sc.is_common_stock("03011P"))

    def test_liquidity(self):
        self.assertTrue(sc.is_liquid(row(c=100, v=500_000)))  # 5,000 萬
        self.assertFalse(sc.is_liquid(row(c=100, v=499_999)))
        self.assertFalse(sc.is_liquid(row(sid="0050", c=200, v=10_000_000)))
        self.assertFalse(sc.is_liquid({"id": "2330", "close": None, "volume": 1}))


class GapTest(unittest.TestCase):
    def test_gap_up_needs_low_above_prev_high(self):
        prev = row(h=100, l=95, c=98)
        kind, r = gap.analyze(row(o=103, h=106, l=101, c=105), prev, [1_000_000])
        self.assertEqual(kind, "gap_jump")
        self.assertEqual(r["prev_high"], 100)
        self.assertEqual(r["gap_ratio"], 1.0)
        self.assertEqual(r["vol_ratio"], 1.0)

    def test_close_above_prev_high_without_gap_is_not_a_gap(self):
        # 舊規則（收盤 > 昨高）會選進來；盤中回補缺口就不算
        prev = row(h=100, l=95, c=98)
        self.assertIsNone(gap.analyze(row(o=99, h=106, l=97, c=105), prev, []))

    def test_gap_down(self):
        prev = row(h=100, l=95, c=98)
        kind, r = gap.analyze(row(o=93, h=94, l=90, c=91), prev, [])
        self.assertEqual(kind, "gap_drop")
        self.assertEqual(r["prev_low"], 95)
        self.assertLess(r["gap_ratio"], 0)
        self.assertIsNone(r["vol_ratio"])


def trend_points(n, start=50.0, step=0.004, wiggle=0.0):
    pts, c = [], start
    for i in range(n):
        c *= 1 + step + wiggle * (1 if (i // 10) % 2 else -1)
        pts.append({"date": f"d{i:03d}", "open": c, "high": c * 1.01, "low": c * 0.99, "close": c, "volume": 1000})
    return pts


class VcpTemplateTest(unittest.TestCase):
    def test_uptrend_passes(self):
        t = vcp.trend_template(trend_points(260))
        self.assertTrue(t["passed"])

    def test_downtrend_fails(self):
        self.assertFalse(vcp.trend_template(trend_points(260, start=200, step=-0.003))["passed"])

    def test_too_short_is_none(self):
        self.assertIsNone(vcp.trend_template(trend_points(vcp.TEMPLATE_MIN_BARS - 1)))

    def test_analyze_requires_template(self):
        self.assertIsNone(vcp.analyze_stock(trend_points(150, wiggle=0.03)))


class VcpContractionTest(unittest.TestCase):
    def test_tail_keeps_latest_shrinking_legs(self):
        self.assertEqual(vcp.contracting_tail([30, 20, 12, 7]), [30, 20, 12, 7])
        # a deeper leg in the middle ends the run
        self.assertEqual(vcp.contracting_tail([16.3, 11.0, 21.3, 15.7, 7.6]), [21.3, 15.7, 7.6])
        # widening at the end leaves a single leg
        self.assertEqual(vcp.contracting_tail([10, 5, 9]), [9])

    def test_tail_allows_ten_percent_tolerance_and_caps_length(self):
        self.assertEqual(vcp.contracting_tail([8.0, 8.5]), [8.0, 8.5])
        self.assertEqual(vcp.contracting_tail([40, 30, 20, 10, 5]), [30, 20, 10, 5])
        self.assertEqual(vcp.contracting_tail([]), [])

    def _with_base(self, depths):
        """Uptrend that passes the template, then pullbacks of the given depths."""
        pts = trend_points(260)
        c = pts[-1]["close"]
        i = len(pts)
        for d in depths:
            top = c * 1.12
            for k in range(1, 6):  # rally to a new swing high
                c = pts[-1]["close"] + (top - pts[-1]["close"]) * k / 5
                pts.append({"date": f"e{i:03d}", "open": c, "high": c, "low": c, "close": c, "volume": 1000})
                i += 1
            low = top * (1 - d / 100)
            for k in range(1, 6):  # pull back
                c = top + (low - top) * k / 5
                pts.append({"date": f"e{i:03d}", "open": c, "high": c, "low": c, "close": c, "volume": 800})
                i += 1
            c = low
        for k in range(1, 4):  # small bounce so the last leg is complete
            c = c * 1.01
            pts.append({"date": f"e{i:03d}", "open": c, "high": c, "low": c, "close": c, "volume": 600})
            i += 1
        return pts

    def test_tightening_base_passes(self):
        pts = self._with_base([12, 8, 5])
        self.assertTrue(vcp.trend_template(pts)["passed"])
        r = vcp.analyze_stock(pts)
        self.assertEqual(r["contractions"], [12.0, 8.0, 5.0])
        self.assertTrue(r["is_decreasing"])

    def test_widening_base_is_rejected(self):
        pts = self._with_base([5, 10])
        self.assertTrue(vcp.trend_template(pts)["passed"])  # rejected by the base, not the trend
        self.assertIsNone(vcp.analyze_stock(pts))

    def test_loose_last_leg_is_rejected(self):
        pts = self._with_base([12, 8, 5])
        old = vcp.MAX_LAST_CONTRACTION
        vcp.MAX_LAST_CONTRACTION = 4.0
        try:
            self.assertIsNone(vcp.analyze_stock(pts))
        finally:
            vcp.MAX_LAST_CONTRACTION = old


class HeadShouldersVolumeTest(unittest.TestCase):
    def _breakout(self, spike):
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from test_strategy_head_shoulders import BREAKOUT, make_points

        pts = make_points(BREAKOUT, 74)
        pts[-1]["volume"] = 1000 * spike
        return [r for r in hs.analyze_stock(pts) if r["pattern"] == "bottom"][0]

    def test_volume_confirmed(self):
        r = self._breakout(2)
        self.assertEqual(r["cross_vol_ratio"], 2.0)
        self.assertTrue(r["vol_confirmed"])

    def test_no_volume(self):
        r = self._breakout(1)
        self.assertFalse(r["vol_confirmed"])


class VolumeCandleTest(unittest.TestCase):
    def test_red_and_black(self):
        vols = [400_000] * 5
        self.assertEqual(vc.analyze(row(o=100, h=106, l=99.5, c=105.5, v=1_000_000, chg=5.5), vols)[0], "vol_candle_red")
        self.assertEqual(vc.analyze(row(o=100, h=100.5, l=94, c=94.5, v=1_000_000, chg=-5.5), vols)[0], "vol_candle_black")
        self.assertIsNone(vc.analyze(row(o=100, h=106, l=99.5, c=105.5, v=700_000, chg=5.5), vols))


@unittest.skipUnless(shutil.which("node"), "node not installed")
class BollingerParityTest(unittest.TestCase):
    def test_matches_js(self):
        rnd = random.Random(7)
        cases = []
        for k in range(40):
            c, bars = 100.0, []
            for i in range(45):
                c *= 1 + rnd.uniform(-0.03, 0.035)
                hi, lo = c * (1 + rnd.uniform(0, 0.02)), c * (1 - rnd.uniform(0, 0.02))
                bars.append({"date": f"d{i:02d}", "open": c, "high": hi, "low": lo, "close": c, "volume": 1})
            cases.append(bars)
        js = (
            "const B=require(process.argv[1]);const cs=JSON.parse(require('fs').readFileSync(0,'utf8'));"
            "console.log(JSON.stringify(cs.map(b=>{const r=B.analyze(b);return r&&Object.assign(r,{squeeze:B.isSqueezeBreakout(r)});})))"
        )
        out = subprocess.run(
            ["node", "-e", js, os.path.join(ROOT, "docs", "assets", "bollinger.js")],
            input=json.dumps(cases), capture_output=True, text=True, check=True,
        )
        expected = json.loads(out.stdout)
        keys = ["zone", "mid", "upper", "lower", "midSlope", "upperSlope", "bandwidth", "minBandwidth",
                "periodReturn", "pctB", "qualified", "tests", "supportTests", "resistanceTests"]
        qualified = 0
        for bars, exp in zip(cases, expected):
            got = bol.analyze(bars)
            for key in keys:
                self.assertEqual(got[key], exp[key], key)
            self.assertEqual(bol.is_squeeze_breakout(got), exp["squeeze"])
            qualified += got["qualified"]
        self.assertGreater(qualified, 0)


class RunnerTest(unittest.TestCase):
    def _make_data(self, d, n=60):
        rnd = random.Random(3)
        m = os.path.join(d, "twse")
        os.makedirs(os.path.join(m, "daily_price"))
        os.makedirs(os.path.join(m, "stock_history"))
        hist = {}
        for sid in ("2330", "2317", "0050"):
            c = 100.0
            for i in range(n):
                prev = c
                c *= 1 + rnd.uniform(-0.06, 0.07)
                o = prev * (1 + rnd.uniform(-0.04, 0.04))
                bar = {"date": f"2026-01-{i:02d}" if i < 10 else f"2026-0{1 + i // 30}-{i % 30:02d}",
                       "open": o, "high": max(o, c) * 1.01, "low": min(o, c) * 0.99, "close": c,
                       "volume": rnd.choice([1_000_000, 3_000_000])}
                hist.setdefault(sid, []).append(bar)
        dates = sorted({b["date"] for v in hist.values() for b in v})
        for sid, bars in hist.items():
            bars.sort(key=lambda b: b["date"])
            with open(os.path.join(m, "stock_history", f"{sid}.json"), "w") as f:
                json.dump([{k: b[k] for k in ("date", "open", "high", "low", "close", "volume")} for b in bars], f)
        for date in dates:
            rows = []
            for sid, bars in hist.items():
                i = [b["date"] for b in bars].index(date)
                b = bars[i]
                pc = bars[i - 1]["close"] if i else b["close"]
                rows.append({"id": sid, "name": sid, **{k: b[k] for k in ("open", "high", "low", "close", "volume")},
                             "change": b["close"] - pc, "change_percent": round((b["close"] / pc - 1) * 100, 2)})
            with open(os.path.join(m, "daily_price", f"{date}.json"), "w") as f:
                json.dump(rows, f)
        return m, dates

    def _read(self, m, t, date):
        with open(os.path.join(m, t, f"{date}.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_backfill_matches_daily_run(self):
        with tempfile.TemporaryDirectory() as d:
            m, dates = self._make_data(d)
            run_strategies.main(["--backfill", "--data_dir", d])
            types = [t for mod in run_strategies.MODULES.values() for t in mod.TYPES]
            last = dates[-1]
            before = {t: self._read(m, t, last) for t in types if os.path.exists(os.path.join(m, t, f"{last}.json"))}
            self.assertIn("gap_jump", before)
            self.assertIn("bollinger_pullback", before)
            run_strategies.main(["--date_str", last, "--data_dir", d])
            for t, rows in before.items():
                self.assertEqual(self._read(m, t, last), rows, t)
            # ETF 永遠不會進名單
            for t in types:
                for fn in os.listdir(os.path.join(m, t)) if os.path.isdir(os.path.join(m, t)) else []:
                    self.assertNotIn("0050", [r["id"] for r in self._read(m, t, fn[:-5])])


class BacktestCostTest(unittest.TestCase):
    def test_daytrade_tax_only_for_intraday(self):
        self.assertAlmostEqual(bt.round_trip_cost(0, "next_open", 0.001425, 0.003, 0.001, 0.0015), 0.00635)
        self.assertAlmostEqual(bt.round_trip_cost(1, "next_open", 0.001425, 0.003, 0.001, 0.0015), 0.00785)

    def test_new_strategies_registered(self):
        self.assertEqual(bt.STRATEGIES["vol_candle_black"], -1)
        self.assertEqual(bt.SOURCES["hs_bottom_vol"], "hs_bottom")
        self.assertTrue(bt.keep_signal("hs_bottom_vol", {"status": "breakout", "days_since_cross": 0, "vol_confirmed": True}))
        self.assertFalse(bt.keep_signal("hs_bottom_vol", {"status": "breakout", "days_since_cross": 0, "vol_confirmed": False}))
        self.assertEqual(set(bt.LABELS), set(bt.STRATEGIES))

    def test_vol_candle_7x_variant(self):
        self.assertEqual(bt.SOURCES["vol_candle_red_7x"], "vol_candle_red")
        self.assertEqual(bt.STRATEGIES["vol_candle_black_7x"], -1)
        self.assertTrue(bt.keep_signal("vol_candle_red_7x", {"vol_ratio": 7.0}))
        self.assertFalse(bt.keep_signal("vol_candle_red_7x", {"vol_ratio": 6.99}))
        self.assertTrue(bt.keep_signal("vol_candle_red", {"vol_ratio": 2.1}))

    def test_disposal_snapshot_rows(self):
        self.assertEqual(bt._rows({"date": "x", "items": [{"id": "1"}]}), [{"id": "1"}])
        self.assertEqual(bt._rows([{"id": "1"}]), [{"id": "1"}])


if __name__ == "__main__":
    unittest.main()
