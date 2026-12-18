import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import backfill_ohlcv as bo  # noqa: E402


def twse_payload(rows):
    filler = [{"title": f"t{i}", "data": []} for i in range(8)]
    return {"stat": "OK", "tables": filler + [{"title": "每日收盤行情(全部(不含權證、牛熊證))", "data": rows}]}


def twse_item(sid, o, h, lo, c, vol, sign, chg):
    return [sid, "名", f"{vol:,}", "1", "1", o, h, lo, c, sign, chg, "", "", "", "", "0"]


class ParseTest(unittest.TestCase):
    def test_twse_rows_signs_and_filters(self):
        p = twse_payload([
            twse_item("2330", "1,000.00", "1,010.00", "990.00", "1,005.00", 39836425,
                      "<p style= color:red>+</p>", "5.00"),
            twse_item("2458", "141.00", "142.00", "140.00", "140.50", 1000, "<p> </p>", "0.00"),
            twse_item("1101", "30.00", "30.00", "29.00", "29.50", 500, "<p style= color:green>-</p>", "0.50"),
            twse_item("9999", "--", "--", "--", "--", 0, "", "--"),  # 無成交
            twse_item("030001", "1", "1", "1", "1", 1, "+", "0.1"),  # 權證
            twse_item("2002", "20.00", "20.00", "20.00", "20.00", 10, "X", "0.00"),  # 除權息
        ])
        rows = {r["id"]: r for r in bo.parse_twse(p, "2020-01-02")}
        self.assertEqual(set(rows), {"2330", "2458", "1101", "2002"})
        self.assertEqual(rows["2330"]["close"], 1005.0)
        self.assertEqual(rows["2330"]["volume"], 39836425)  # 股
        self.assertEqual(rows["2330"]["change"], 5.0)
        self.assertEqual(rows["1101"]["change"], -0.5)
        self.assertEqual(rows["2458"]["change"], 0.0)
        self.assertIsNone(rows["2002"]["change"])

    def test_twse_holiday_and_block(self):
        self.assertEqual(bo.parse_twse({"stat": "很抱歉，沒有符合條件的資料!"}, "2020-01-01"), [])
        with self.assertRaises(bo.FetchError):
            bo.parse_twse({"stat": "查詢日期大於今日"}, "2020-01-01")
        with self.assertRaises(bo.FetchError):
            bo.parse_twse(["<html>"], "2020-01-01")

    def test_tpex_rows_keep_unparsable_change(self):
        p = {"tables": [{"data": [
            ["6488", "環球晶", "500.00", "+5.00", "495.00", "505.00", "490.00", "1,234,000"],
            ["3105", "穩懋", "100.00", "除息", "99.00", "101.00", "98.00", "2,000"],
            ["006201", "ETF", "20", "0", "20", "20", "20", "1"],
            ["1234", "無量", "---", "---", "---", "---", "---", "0"],
        ]}]}
        rows = {r["id"]: r for r in bo.parse_tpex(p, "2020-01-02")}
        self.assertEqual(set(rows), {"6488", "3105"})
        self.assertEqual(rows["6488"]["volume"], 1234000)
        self.assertEqual(rows["6488"]["change"], 5.0)
        self.assertIsNone(rows["3105"]["change"])
        self.assertEqual(bo.parse_tpex({"tables": [{"data": []}]}, "2020-01-01"), [])
        with self.assertRaises(bo.FetchError):
            bo.parse_tpex({"stat": "error"}, "2020-01-01")


def day(d, sid="2330", c=10.0):
    return [{"date": d, "id": sid, "open": c, "high": c, "low": c, "close": c, "volume": 100, "change": 0.0}]


class BackfillTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        hist = os.path.join(self.dir, "twse", "stock_history")
        os.makedirs(hist)
        self.hist_path = os.path.join(hist, "2330.json")
        self.hist = [{"date": "2020-01-03", "open": 1, "high": 1, "low": 1, "close": 1, "volume": 1}]
        with open(self.hist_path, "w") as f:
            json.dump(self.hist, f)
        os.makedirs(os.path.join(self.dir, "twse", "daily_price"))
        with open(os.path.join(self.dir, "twse", "daily_price", "2020-01-06.json"), "w") as f:
            json.dump([], f)
        self.calls = []

    def fetch(self, d):
        self.calls.append(d)
        return [] if d == "2020-01-01" else day(d, c=float(d[-2:]))

    def run_bf(self, start, end, **kw):
        from datetime import date
        return bo.backfill("twse", date.fromisoformat(start), date.fromisoformat(end), self.dir,
                           fetch=kw.pop("fetch", self.fetch), wait=lambda s: None, **kw)

    def archive(self, sid="2330"):
        with open(os.path.join(self.dir, "twse", bo.ARCHIVE_DIR, f"{sid}.json")) as f:
            return json.load(f)

    def test_only_missing_days_and_raw_untouched(self):
        self.run_bf("2020-01-01", "2020-01-07")
        # 01-03 在 stock_history、01-06 在 daily_price、01-04/05 是週末
        self.assertEqual(self.calls, ["2020-01-01", "2020-01-02", "2020-01-07"])
        doc = self.archive()
        self.assertEqual(doc["fields"], list(bo.FIELDS))
        self.assertEqual([r[0] for r in doc["rows"]], ["2020-01-02", "2020-01-07"])
        with open(self.hist_path) as f:
            self.assertEqual(json.load(f), self.hist)
        self.assertFalse(os.path.exists(os.path.join(self.dir, "twse", "daily_price", "2020-01-02.json")))

    def test_resume_skips_checked_days_including_holidays(self):
        self.run_bf("2020-01-01", "2020-01-02")
        self.calls.clear()
        self.run_bf("2020-01-01", "2020-01-08")
        self.assertEqual(self.calls, ["2020-01-07", "2020-01-08"])
        self.assertEqual([r[0] for r in self.archive()["rows"]], ["2020-01-02", "2020-01-07", "2020-01-08"])

    def test_rerun_is_idempotent(self):
        self.run_bf("2020-01-01", "2020-01-08")
        first = self.archive()
        self.run_bf("2020-01-01", "2020-01-08")
        self.assertEqual(self.archive(), first)

    def test_errors_are_retried_next_run_and_stop_when_blocked(self):
        def broken(d):
            raise bo.FetchError("blocked")

        st = self.run_bf("2020-01-01", "2020-01-31", fetch=broken, max_errors=3)
        self.assertIn("errors", st["stopped"])
        self.run_bf("2020-01-01", "2020-01-02")
        self.assertEqual(self.calls, ["2020-01-01", "2020-01-02"])

    def test_time_limit_saves_progress(self):
        t = iter(range(0, 10_000, 30))
        st = self.run_bf("2020-01-01", "2020-01-31", max_minutes=1, clock=lambda: next(t))
        self.assertEqual(st["stopped"], "time limit")
        self.assertTrue(self.calls)
        self.assertEqual([r[0] for r in self.archive()["rows"]], [d for d in self.calls if d != "2020-01-01"])


if __name__ == "__main__":
    unittest.main()
