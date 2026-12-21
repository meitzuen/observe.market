import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))
import fetch_tdcc as t  # noqa: E402

PCT = [10.0, 5.0, 3.0, 2.0, 1.0, 1.0, 1.0, 1.0, 3.0, 4.0, 5.0, 4.0, 3.0, 2.0, 55.0]


def csv_rows(date, code, pct=PCT, holders=1000, total=1000):
    lines = []
    for lv, p in enumerate(pct, 1):
        lines.append(f"{date},{code},{lv},{holders // 15},{lv * 1000},{p}")
    lines.append(f"{date},{code},16,0,0,0")
    lines.append(f"{date},{code},17,{total},123456789,100.00")
    return lines


def qry_html(pct=PCT, with_adjust=True, total="3,007,088"):
    rows = "".join(
        f"<tr><td>{lv}</td><td>級距</td><td>1,{lv:03d}</td><td>{lv * 1000:,}</td><td>{p:.2f}</td></tr>"
        for lv, p in enumerate(pct, 1)
    )
    if with_adjust:
        rows += "<tr><td>16</td><td>差異數調整（說明4）</td><td></td><td>-6,000</td><td>-0.00</td></tr>"
    rows += f"<tr><td>17</td><td>合　計</td><td>{total}</td><td>25,932,370,067</td><td>100.00</td></tr>"
    return (
        '<input type="hidden" name="SYNCHRONIZER_TOKEN" value="next-token">'
        "<table class='table'><tr><th>序</th><th>持股/單位數分級</th><th>人數</th>"
        f"<th>股數/單位數</th><th>占集保庫存數比例 (%)</th></tr>{rows}</table>"
    )


class ParseTest(unittest.TestCase):
    def test_opendata_csv_keeps_common_stocks(self):
        lines = ["資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%"]
        lines += csv_rows("20261218", "2330")
        lines += csv_rows("20261218", "0050")
        lines += csv_rows("20261218", "023456")
        iso, stocks = t.parse_opendata_csv("\n".join(lines))
        self.assertEqual(iso, "2026-12-18")
        self.assertEqual(list(stocks), ["2330"])
        rec = stocks["2330"]
        self.assertEqual(rec["holders"], 1000)
        self.assertEqual(rec["p"][14], 55.0)
        self.assertEqual(len(rec["n"]), 15)

    def test_opendata_without_header_and_bom(self):
        text = "\ufeff" + "\n".join(csv_rows("20261218", "1101"))
        iso, stocks = t.parse_opendata_csv(text.lstrip("\ufeff"))
        self.assertEqual(iso, "2026-12-18")
        self.assertIn("1101", stocks)
        self.assertEqual(t.decode_csv(text.encode("utf-8")), text.lstrip("\ufeff"))

    def test_opendata_rejects_mixed_dates(self):
        lines = csv_rows("20261218", "2330") + csv_rows("20261211", "2317")
        with self.assertRaises(t.FetchError):
            t.parse_opendata_csv("\n".join(lines))

    def test_big_holder_shares(self):
        rec = {"p": PCT}
        self.assertEqual(t.big_pct(rec, t.BIG1000_FROM), 55.0)
        self.assertEqual(t.big_pct(rec, t.BIG400_FROM), 64.0)

    def test_query_form(self):
        html = (
            '<input type="hidden" id="SYNCHRONIZER_TOKEN" name="SYNCHRONIZER_TOKEN" value="abc">'
            '<input type="hidden" name="firDate" value="20261218">'
            '<select name="scaDate" id="scaDate"><option value="20261218">20261218</option>'
            '<option value="20261211">20261211</option></select>'
        )
        token, fir, weeks = t.parse_query_form(html)
        self.assertEqual((token, fir), ("abc", "20261218"))
        self.assertEqual(weeks, ["2026-12-18", "2026-12-11"])
        with self.assertRaises(t.FetchError):
            t.parse_query_form("<html>maintenance</html>")

    def test_query_result_table(self):
        rec = t.parse_query_result(qry_html())
        self.assertEqual(rec["holders"], 3007088)
        self.assertEqual(rec["p"][14], 55.0)
        self.assertEqual(rec["n"][0], 1001)
        # 差異數調整是 0 時不出現，合計變成第 16 列
        rec2 = t.parse_query_result(qry_html(with_adjust=False))
        self.assertEqual(rec2["holders"], 3007088)

    def test_query_no_data_and_garbage(self):
        html = "<table><tr><th>序</th><th>持股/單位數分級</th><th>人數</th><th>股數</th><th>比例</th></tr><tr><td colspan=5>查無此資料</td></tr></table>"
        self.assertIsNone(t.parse_query_result(html))
        with self.assertRaises(t.FetchError):
            t.parse_query_result("<html>error</html>")


class FakeQuery:
    def __init__(self, weeks):
        self.weeks = weeks
        self.calls = []

    def week(self, code, iso):
        self.calls.append((code, iso))
        if code == "9999":
            return None
        return t.finish_record({"n": [1] * 15, "p": list(PCT), "holders": None, "shares": None})


class FilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def rec(self, big):
        pct = list(PCT)
        pct[14] = big
        return {"n": [1] * 15, "p": pct, "holders": 1000 + int(big), "shares": 1}

    def test_backfill_skips_done_and_opendata_weeks(self):
        t.save_week("2026-12-18", {"2330": self.rec(55)}, "opendata", self.dir)
        q = FakeQuery(["2026-12-18", "2026-12-11", "2026-12-04"])
        n = t.run_backfill(2, self.dir, codes=["2330", "9999"], query=q)
        self.assertEqual(n, 2)
        self.assertEqual(q.calls, [("2330", "2026-12-11"), ("9999", "2026-12-11")])
        doc = t.load_week("2026-12-11", self.dir)
        self.assertEqual(list(doc["stocks"]), ["2330"])
        self.assertEqual(doc["missing"], ["9999"])
        # 重跑：已查過的（含查無資料）不再查
        q2 = FakeQuery(["2026-12-18", "2026-12-11"])
        t.run_backfill(2, self.dir, codes=["2330", "9999"], query=q2)
        self.assertEqual(q2.calls, [])

    def test_summary_with_gaps_and_closes(self):
        t.save_week("2026-12-11", {"2330": self.rec(50)}, "qryStock", self.dir)
        t.save_week("2026-12-18", {"2330": self.rec(55), "2317": self.rec(30)}, "opendata", self.dir)
        os.makedirs(os.path.join(self.dir, "twse", "daily_price"))
        # 12-18 沒有價格檔，往前找到 12-17
        with open(os.path.join(self.dir, "twse", "daily_price", "2026-12-17.json"), "w") as f:
            json.dump([{"id": "2330", "close": 1500.0}, {"id": "2317", "close": 0}], f)
        s = t.build_summary(self.dir)
        self.assertEqual(s["dates"], ["2026-12-11", "2026-12-18"])
        self.assertEqual(s["stocks"]["2330"]["b1000"], [50.0, 55.0])
        self.assertEqual(s["stocks"]["2317"]["b1000"], [None, 30.0])
        self.assertEqual(s["stocks"]["2330"]["close"], [None, 1500.0])
        self.assertEqual(s["stocks"]["2317"]["close"], [None, None])
        with open(os.path.join(self.dir, "tdcc", "summary.json")) as f:
            self.assertEqual(json.load(f)["dates"], s["dates"])

    def test_universe_from_latest_week(self):
        t.save_week("2026-12-18", {"2330": self.rec(55), "1101": self.rec(20)}, "opendata", self.dir)
        self.assertEqual(t.stock_universe(self.dir), ["1101", "2330"])


if __name__ == "__main__":
    unittest.main()
