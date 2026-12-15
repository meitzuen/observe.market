import csv
import json
import os
import sys
import tempfile
import unittest

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))
import backfill_breadth as bf  # noqa: E402
import build_breadth as bb  # noqa: E402

FIXTURES = os.path.join(HERE, "fixtures")


def price(sid, close):
    return {"id": sid, "close": close}


class UniverseTest(unittest.TestCase):
    def test_common_stock_only(self):
        self.assertTrue(bb.is_common_stock("2330"))
        for sid in ("0050", "00878", "006208", "23301", "2330A", "", None):
            self.assertFalse(bb.is_common_stock(sid), sid)

    def test_archive_put_day_drops_zero_and_non_common(self):
        archive = bb.empty_archive()
        kept = bb.archive_put_day(
            archive, "2026-01-02", [price("2330", 100.0), price("0050", 50.0), price("1101", 0), price("00878", 20.0)]
        )
        self.assertEqual(kept, 1)
        self.assertEqual(archive["ids"], ["2330"])
        self.assertEqual(archive["rows"]["2026-01-02"], [100.0])

    def test_archive_put_day_skips_empty_day(self):
        archive = bb.empty_archive()
        self.assertEqual(bb.archive_put_day(archive, "2026-01-01", []), 0)
        self.assertEqual(archive["rows"], {})

    def test_index_roc_dates(self):
        archive = bb.empty_archive()
        bb.archive_put_index(archive, [{"date": "115/12/14", "index": 37028.17}, {"date": "115/12/15", "index": "x"}])
        self.assertEqual(archive["index"], {"2026-12-14": 37028.17})


class BreadthCountsTest(unittest.TestCase):
    def test_halt_days_do_not_drop_stock_for_200_days(self):
        n = 260
        dates = [f"d{i:03d}" for i in range(n)]
        a = np.arange(1, n + 1, dtype=float)  # rising: above its average
        b = np.full(n, 10.0)
        b[205] = np.nan  # one halted day after the warm-up
        b[-1] = 5.0  # falls below its average on the last day
        closes = pd.DataFrame({"1111": a, "2222": b}, index=dates)
        eligible, above = bb.breadth_counts(closes)
        self.assertEqual(eligible.iloc[198], 0)
        self.assertEqual(eligible.iloc[199], 2)
        self.assertEqual(eligible.iloc[205], 1)  # halted that day only
        self.assertEqual(eligible.iloc[206], 2)  # back the next trading day
        self.assertEqual(above.iloc[-1], 1)

    def test_trend_hysteresis(self):
        ma = np.array([0.5, 0.5005, 0.502, 0.5015, 0.499, 0.4995])
        self.assertEqual(bb.trend_with_hysteresis(ma).tolist(), [0, 0, 1, 1, -1, -1])


class ReferenceTest(unittest.TestCase):
    """TWSE counts from 2020-01-02 (FinMind closes, same rules) against the
    reference run for 2026-12-14: breadth 12.8%, 8MA 0.144, 200MA 0.385,
    composite 18.5 (Critical)."""

    def test_matches_reference(self):
        with open(os.path.join(FIXTURES, "breadth_twse_counts.csv")) as f:
            rows = list(csv.DictReader(f))
        with open(os.path.join(FIXTURES, "breadth_taiex.csv")) as f:
            index = {r["date"]: float(r["close"]) for r in csv.DictReader(f)}
        frame = bb.frame_from_counts(
            [r["date"] for r in rows], [int(r["e"]) for r in rows], [int(r["a"]) for r in rows], index
        )
        summary, components, composite = bb.score(frame)
        last = frame.iloc[-1]
        self.assertEqual(last["Date"], "2026-12-14")
        self.assertAlmostEqual(last["Breadth_Index_Raw"], 0.128, places=3)
        self.assertAlmostEqual(last["Breadth_Index_8MA"], 0.144, places=3)
        self.assertAlmostEqual(last["Breadth_Index_200MA"], 0.385, places=3)
        self.assertEqual(composite["composite_score"], 18.5)
        self.assertEqual(composite["zone"], "Critical")
        self.assertTrue(components["bearish_signal"]["in_pink_zone"])

        out = bb.build_output("twse", frame, summary, components, composite)
        self.assertNotIn("exposure_guidance", out["composite"])
        self.assertNotIn("actions", out["composite"])
        json.dumps(out, allow_nan=False)
        self.assertEqual(len(out["series"]["date"]), len(out["series"]["ma200"]))


class BuildMarketTest(unittest.TestCase):
    def test_archive_keeps_days_deleted_locally(self):
        with tempfile.TemporaryDirectory() as tmp:
            price_dir = os.path.join(tmp, "twse", "daily_price")
            os.makedirs(price_dir)
            with open(os.path.join(price_dir, "2026-01-05.json"), "w") as f:
                json.dump([price("2330", 100.0)], f)
            self.assertIsNone(bb.build_market(tmp, "twse"))  # too few days
            os.remove(os.path.join(price_dir, "2026-01-05.json"))
            with open(os.path.join(price_dir, "2026-01-06.json"), "w") as f:
                json.dump([price("2330", 101.0)], f)
            bb.build_market(tmp, "twse")
            archive = bb.load_archive(os.path.join(tmp, "breadth", "twse_closes.json"))
            self.assertEqual(sorted(archive["rows"]), ["2026-01-05", "2026-01-06"])

    def test_full_build_writes_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = bb.empty_archive()
            days = pd.bdate_range("2024-01-01", periods=bb.WARMUP_DAYS + 120)
            rng = np.random.default_rng(1)
            walk = 100 * np.exp(np.cumsum(rng.normal(0, 0.01, (len(days), 30)), axis=0))
            for i, d in enumerate(days):
                key = d.strftime("%Y-%m-%d")
                bb.archive_put_day(archive, key, [price(f"{1100 + j}", float(walk[i, j])) for j in range(30)])
                archive["index"][key] = float(walk[i].mean())
            bb._write_json(os.path.join(tmp, "breadth", "tpex_closes.json"), archive)
            out = bb.build_market(tmp, "tpex")
            self.assertEqual(out["latest"]["eligible"], 30)
            self.assertEqual(len(out["components"]), 6)
            self.assertTrue(0 <= out["composite"]["composite_score"] <= 100)
            self.assertTrue(os.path.exists(os.path.join(tmp, "breadth", "tpex.json")))


class BackfillTest(unittest.TestCase):
    def test_skips_known_days_and_stores_closes(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "twse", "daily_price"))
            open(os.path.join(tmp, "twse", "daily_price", "2020-01-03.json"), "w").write("[]")
            calls = []

            def fetch_price(market, d):
                calls.append(d)
                return [] if d == "2020-01-06" else [price("2330", 300.0), price("0050", 90.0)]

            def fetch_index(market, d):
                return [{"date": "109/01/02", "index": 12100.48}]

            stats = bf.backfill("twse", bf.date(2020, 1, 1), bf.date(2020, 1, 7), tmp, sleep=0,
                                fetch_price=fetch_price, fetch_index=fetch_index, wait=lambda s: None)
            self.assertEqual(calls, ["2020-01-01", "2020-01-02", "2020-01-06", "2020-01-07"])
            self.assertEqual(stats["trading"], 3)
            archive = bb.load_archive(os.path.join(tmp, "breadth", "twse_closes.json"))
            self.assertEqual(archive["ids"], ["2330"])
            self.assertEqual(archive["index"], {"2020-01-02": 12100.48})

            calls.clear()
            bf.backfill("twse", bf.date(2020, 1, 1), bf.date(2020, 1, 7), tmp, sleep=0,
                        fetch_price=fetch_price, fetch_index=fetch_index, wait=lambda s: None)
            self.assertEqual(calls, ["2020-01-06"])  # only the empty day is retried

    def test_stops_at_deadline(self):
        with tempfile.TemporaryDirectory() as tmp:
            ticks = iter(range(0, 10_000, 30))
            stats = bf.backfill("twse", bf.date(2020, 1, 1), bf.date(2020, 3, 1), tmp, sleep=0, max_minutes=1,
                                fetch_price=lambda m, d: [price("2330", 1.0)], fetch_index=lambda m, d: [],
                                wait=lambda s: None, clock=lambda: next(ticks))
            self.assertTrue(stats["stopped"])
            self.assertTrue(os.path.exists(os.path.join(tmp, "breadth", "twse_closes.json")))


if __name__ == "__main__":
    unittest.main()
