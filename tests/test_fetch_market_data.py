import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import fetch_market_data as fas  # noqa: E402


class SplitIndexByDateTest(unittest.TestCase):
    def test_every_day_in_the_window_is_kept_under_its_iso_date(self):
        rows = [
            {"date": "115/08/14", "volume": 1},
            {"date": "115/08/17", "volume": 2},
            {"date": "115/08/31", "volume": 3},
        ]
        out = fas.split_index_by_date(rows)
        self.assertEqual(sorted(out), ["2026-08-14", "2026-08-17", "2026-08-31"])
        self.assertEqual(out["2026-08-17"], [{"date": "115/08/17", "volume": 2}])

    def test_malformed_rows_are_skipped(self):
        self.assertEqual(fas.split_index_by_date([{"x": 1}, {"date": "bad"}, None]), {})
        self.assertEqual(fas.split_index_by_date(None), {})


class FetchIndexWindowTest(unittest.TestCase):
    OLD = [{"date": "115/12/03"}]
    NEW = [{"date": "115/12/03"}, {"date": "115/12/04"}]

    def _run(self, responses, expect_today=True, attempts=3):
        calls, sleeps = [], []

        def fetch(market, date_str):
            calls.append(date_str)
            return responses[min(len(calls) - 1, len(responses) - 1)]

        rows = fas.fetch_index_window(
            "twse", "2026-12-04", expect_today, attempts=attempts,
            interval=7, fetch=fetch, sleep=sleeps.append,
        )
        return rows, calls, sleeps

    def test_retries_until_the_day_is_published(self):
        rows, calls, sleeps = self._run([self.OLD, self.OLD, self.NEW])
        self.assertEqual(rows, self.NEW)
        self.assertEqual(len(calls), 3)
        self.assertEqual(sleeps, [7, 7])

    def test_gives_up_after_attempts_and_keeps_last_window(self):
        rows, calls, _ = self._run([self.OLD], attempts=2)
        self.assertEqual(rows, self.OLD)
        self.assertEqual(len(calls), 3)

    def test_no_retry_on_non_trading_day(self):
        rows, calls, sleeps = self._run([self.OLD], expect_today=False)
        self.assertEqual(len(calls), 1)
        self.assertEqual(sleeps, [])

    def test_failed_retry_keeps_previous_window(self):
        rows, _, _ = self._run([self.OLD, None], attempts=1)
        self.assertEqual(rows, self.OLD)


if __name__ == "__main__":
    unittest.main()
