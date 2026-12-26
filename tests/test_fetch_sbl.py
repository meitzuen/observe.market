import json
import os
import sys
import tempfile
import unittest
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))
import fetch_sbl as s  # noqa: E402

TWSE = ["代號", "名稱", "前日餘額", "賣出", "買進", "現券", "今日餘額", "次一營業日限額",
        "前日餘額", "當日賣出", "當日還券", "當日調整", "當日餘額", "次一營業日可限額", "備註"]
TPEX = ["股票代號", "股票名稱", "前日餘額", "賣出", "買進", "現券", "當日餘額", "限額",
        "前日餘額", "當日賣出", "當日還券", "當日調整數額", "當日餘額", "次一營業日可借券賣出限額", "備註"]


def row(code, balance, short="911,000"):
    return [code, "名稱", "0", "0", "0", "0", short, "9", "0", "0", "0", "0", balance, "9", " "]


def twse(day, rows):
    return {"stat": "OK", "date": f"{day:%Y%m%d}", "fields": TWSE, "data": rows}


def tpex(day, rows):
    return {"stat": "ok", "date": f"{day:%Y%m%d}", "tables": [{"fields": TPEX, "data": rows}]}


class Session:
    """date → doc、狀態碼；記下查了哪些網址。"""

    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def get(self, url, **kw):
        self.calls.append(url)
        got = self.answer(url)
        res = type("R", (), {})()
        res.status_code = got if isinstance(got, int) else 200
        res.json = lambda: got
        return res


class ParseTest(unittest.TestCase):
    D = date(2026, 12, 24)

    def test_takes_the_lending_balance_not_the_short_balance(self):
        self.assertEqual(s.parse(twse(self.D, [row("2313", "78,882,000")]), self.D), {"2313": 78882})
        self.assertEqual(s.parse(tpex(self.D, [row("6488", "10,297,000")]), self.D), {"6488": 10297})

    def test_etf_codes_kept_and_total_row_skipped(self):
        doc = twse(self.D, [row("00400A", "13,174,000"), row("", "999"), row("合計", "999")])
        self.assertEqual(s.parse(doc, self.D), {"00400A": 13174})

    def test_holiday_is_empty(self):
        self.assertEqual(s.parse(tpex(self.D, []), self.D), {})
        self.assertEqual(s.parse({"stat": "很抱歉，沒有符合條件的資料!"}, self.D), {})

    def test_wrong_date_or_layout_is_an_error(self):
        with self.assertRaises(s.FetchError):
            s.parse(twse(date(2026, 12, 23), [row("2313", "1")]), self.D)
        doc = twse(self.D, [row("2313", "1")])
        doc["fields"] = TWSE[:8]
        with self.assertRaises(s.FetchError):
            s.parse(doc, self.D)


class UpdateTest(unittest.TestCase):
    TODAY = date(2026, 12, 25)  # 週五休市

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name

    def run_update(self, session, days=4):
        return s.update("twse", days, self.TODAY, session=session, data_dir=self.dir, delay=0)

    @staticmethod
    def answer(url):
        d = date(2026, 12, int(url.split("date=")[1][6:8]))
        if d.day == 25:
            return twse(d, [])
        rows = [row("2313", f"{d.day},000")]
        return twse(d, rows + ([row("2330", "5,000"), row("1101", "7,000")] if d.day == 24 else []))

    def shard(self, key):
        with open(os.path.join(self.dir, "twse", "sbl", f"{key}.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_shards_align_and_rerun_only_asks_for_missing_days(self):
        self.assertEqual(self.run_update(Session(self.answer)), 3)
        self.assertEqual(self.shard("23"), {
            "dates": ["2026-12-22", "2026-12-23", "2026-12-24"],
            "stocks": {"2313": [22, 23, 24], "2330": [None, None, 5]},
        })
        self.assertEqual(self.shard("11")["stocks"], {"1101": [None, None, 7]})
        again = Session(self.answer)
        self.assertEqual(self.run_update(again), 0)
        self.assertEqual(len(again.calls), 1)  # 只再問一次休市的 12/25

    def test_failure_keeps_what_was_fetched(self):
        orig = s.fetch_day
        self.addCleanup(setattr, s, "fetch_day", orig)
        s.fetch_day = lambda m, d, ses: orig(m, d, ses, tries=2, wait=0)
        with self.assertRaises(s.FetchError):
            self.run_update(Session(lambda u: 307 if "20261223" in u else self.answer(u)))
        self.assertEqual(self.shard("23")["dates"], ["2026-12-24"])

    def test_old_days_are_trimmed(self):
        orig = s.KEEP_DAYS
        self.addCleanup(setattr, s, "KEEP_DAYS", orig)
        s.KEEP_DAYS = 2
        self.run_update(Session(self.answer))
        self.assertEqual(self.shard("23")["dates"], ["2026-12-23", "2026-12-24"])


if __name__ == "__main__":
    unittest.main()
