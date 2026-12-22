import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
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

        def fetch(market, s, e, kind):
            calls.append((s, e, kind))
            return [(str(s), "2458", 146.0, 140.5)] if kind == "ex_rights" else []

        with tempfile.TemporaryDirectory() as d:
            doc = baf.build("twse", date(2024, 1, 1), date(2024, 12, 31), d, fetch=fetch, wait=lambda s: None)
            self.assertEqual(len(calls), 12)
            self.assertEqual(list(doc["events"]), ["2458"])
            self.assertAlmostEqual(doc["events"]["2458"][0][1], 140.5 / 146)
            self.assertTrue(baf.coverage(doc, "2024-01-01", "2024-12-31")["complete"])
            calls.clear()
            baf.build("twse", date(2024, 1, 1), date(2024, 12, 31), d, fetch=fetch, wait=lambda s: None)
            self.assertEqual(calls, [])
            with open(os.path.join(d, "twse", baf.FILE)) as f:
                saved = json.load(f)
            self.assertEqual(len(baf.factors_for(saved)["2458"]), 4)

    def test_gaps_stale_end_and_legacy_are_not_complete(self):
        ranges = ["2024-01-01~2024-01-10", "2024-01-12~2024-01-31"]
        doc = {"schema_version": baf.SCHEMA, "coverage": {k: ranges for k in baf.KINDS}}
        self.assertFalse(baf.coverage(doc, "2024-01-01", "2024-01-31")["complete"])
        self.assertEqual(baf.gaps(ranges, "2024-01-01", "2024-02-01"), ["2024-01-11~2024-01-11", "2024-02-01~2024-02-01"])
        self.assertFalse(baf.coverage({"first": "2020-01-01"}, "2024-01-01", "2024-01-31")["complete"])
        ranges.append("2024-01-11~2024-01-11")
        self.assertTrue(baf.coverage(doc, "2024-01-01", "2024-01-31")["complete"])
        self.assertFalse(baf.coverage(doc, "2024-01-01", "2024-02-01")["complete"])

    def test_failed_source_preserves_checkpoint_without_claiming_coverage(self):
        def fetch(market, s, e, kind):
            if kind == "reduction":
                raise FetchError("source unavailable")
            return [(str(s), "2330", 100, 95)]

        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(FetchError):
                baf.build("twse", date(2024, 1, 1), date(2024, 1, 31), d, fetch=fetch, wait=lambda _: None)
            doc = baf.load(os.path.join(d, "twse", baf.FILE))
            self.assertEqual(doc["coverage"]["ex_rights"], ["2024-01-01~2024-01-31"])
            self.assertFalse(baf.coverage(doc, "2024-01-01", "2024-01-31")["complete"])

    def test_recent_empty_response_removes_withdrawn_event(self):
        today = date.today()
        with tempfile.TemporaryDirectory() as d:
            def fetch(m, s, e, kind):
                return [(str(today), "2330", 100, 95)] if kind == "ex_rights" else []
            baf.build("twse", today, today, d, fetch=fetch, wait=lambda _: None)
            doc = baf.build("twse", today, today, d, fetch=lambda *a, **k: [], wait=lambda _: None)
            self.assertEqual(doc["events"], {})
            self.assertTrue(baf.coverage(doc, str(today), str(today))["complete"])

    def test_large_split_and_reduction_factors_are_not_silently_discarded(self):
        doc = {"events": {}}
        baf.merge(doc, [("2024-01-02", "2330", 100, 10), ("2024-02-01", "2330", 10, 50)])
        self.assertEqual([v[1] for v in doc["events"]["2330"]], [0.1, 5.0])

    def test_unknown_columns_and_bad_prices_fail_closed(self):
        with self.assertRaises(FetchError):
            baf.parse_events({"fields": ["unexpected"], "data": []})
        with self.assertRaises(FetchError):
            baf.parse_events({"aaData": [["1130102", "2330", "name", "NaN", "95"]]})

    def test_reduction_and_split_columns(self):
        p = {"tables": [{"fields": ["恢復買賣日期", "股票代號", "名稱", "最後交易日之收盤價格", "減資恢復買賣開始日參考價格"],
                         "data": [["1090113", "3073", "name", "5.20", "9.76"]]}]}
        self.assertEqual(baf.parse_events(p, "reduction"), [("2020-01-13", "3073", 5.2, 9.76)])
        p["tables"][0]["fields"][-1] = "恢復買賣開始參考價"
        self.assertEqual(len(baf.parse_events(p, "split")), 1)

    def test_revision_ignores_future_events(self):
        doc = {"events": {"2330": [["2024-02-01", 0.95, 100, 95]]}}
        self.assertEqual(baf.revision(doc, "2024-01-31"), baf.revision({}, "2024-01-31"))
        self.assertNotEqual(baf.revision(doc, "2024-02-01"), baf.revision({}, "2024-02-01"))

    def test_fetch_checks_range_and_uses_current_tpex_endpoint(self):
        calls = []
        payload = {"date": "20240101~20240131", "stat": "ok", "tables": [{
            "fields": ["除權息日期", "代號", "名稱", "除權息前收盤價", "除權息參考價"],
            "totalCount": 1, "data": [["1130102", "2330", "name", "100", "95"]]}]}
        def get(url, **kwargs):
            calls.append(url)
            return SimpleNamespace(content=json.dumps(payload).encode(), raise_for_status=lambda: None)
        session = SimpleNamespace(headers={}, get=get)
        result = baf.fetch_range("tpex", date(2024, 1, 1), date(2024, 1, 31), session=session, tries=1)
        self.assertEqual(result, [("2024-01-02", "2330", 100, 95)])
        self.assertIn("/bulletin/exDailyQ?", calls[0])
        payload["date"] = "20230101~20230131"
        with self.assertRaisesRegex(FetchError, "wrong response range"):
            baf.fetch_range("tpex", date(2024, 1, 1), date(2024, 1, 31), session=session, tries=1)
        payload["date"] = "20240101~20240131"
        payload["tables"][0]["totalCount"] = 10
        with self.assertRaisesRegex(FetchError, "truncated"):
            baf.fetch_range("tpex", date(2024, 1, 1), date(2024, 1, 31), session=session, tries=1)


if __name__ == "__main__":
    unittest.main()
