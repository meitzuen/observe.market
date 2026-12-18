import json
import os
import sys
import tempfile
import unittest
from datetime import date

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import build_adj_factor as baf  # noqa: E402
from backfill_ohlcv import FetchError  # noqa: E402


class ParseTest(unittest.TestCase):
    def test_parse_date_formats(self):
        for s in ("113年01月02日", "113/01/02", "1130102", "2024-01-02", "20240102"):
            self.assertEqual(baf.parse_date(s), "2024-01-02", s)
        self.assertIsNone(baf.parse_date("合計"))

    def test_twse_with_fields(self):
        p = {
            "stat": "OK",
            "fields": ["資料日期", "股票代號", "股票名稱", "除權息前收盤價", "除權息參考價", "權值+息值", "權/息"],
            "data": [
                ["113年08月21日", "2458", "義隆", "146.00", "140.50", "5.5", "息"],
                ["113年08月21日", "00878", "ETF", "20.00", "19.50", "0.5", "息"],
            ],
        }
        self.assertEqual(baf.parse_events(p), [("2024-08-21", "2458", 146.0, 140.5)])

    def test_tables_and_aadata(self):
        p = {"tables": [{"fields": ["除權息日期", "代號", "名稱", "除權息前收盤價", "除權息參考價"],
                         "data": [["113/06/03", "6488", "環球晶", "500", "490"]]}]}
        self.assertEqual(baf.parse_events(p), [("2024-06-03", "6488", 500.0, 490.0)])
        p = {"aaData": [["1130603", "6488", "環球晶", "500", "490", "10"]]}
        self.assertEqual(baf.parse_events(p), [("2024-06-03", "6488", 500.0, 490.0)])

    def test_empty_and_unknown(self):
        self.assertEqual(baf.parse_events({"stat": "很抱歉，沒有符合條件的資料!"}), [])
        self.assertEqual(baf.parse_events({"iTotalRecords": 0}), [])
        with self.assertRaises(FetchError):
            baf.parse_events({"stat": "error"})


class BuildTest(unittest.TestCase):
    def test_build_merges_and_skips_covered(self):
        calls = []

        def fetch(market, s, e):
            calls.append((s, e))
            return [("2024-08-21", "2458", 146.0, 140.5), ("2024-08-21", "1101", 10.0, 1.0)]  # 後者超出範圍

        with tempfile.TemporaryDirectory() as d:
            doc = baf.build("twse", date(2024, 1, 1), date(2024, 12, 31), d, fetch=fetch, wait=lambda s: None)
            self.assertEqual(len(calls), 4)
            self.assertEqual(list(doc["events"]), ["2458"])
            self.assertAlmostEqual(doc["events"]["2458"][0][1], 140.5 / 146)
            self.assertEqual(doc["first"], "2024-01-01")
            calls.clear()
            baf.build("twse", date(2024, 1, 1), date(2024, 12, 31), d, fetch=fetch, wait=lambda s: None)
            self.assertEqual(calls, [])
            with open(os.path.join(d, "twse", baf.FILE)) as f:
                saved = json.load(f)
            self.assertEqual(baf.factors_for(saved), {"2458": [("2024-08-21", round(140.5 / 146, 8))]})


if __name__ == "__main__":
    unittest.main()
