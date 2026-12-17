import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import tool_pullback_timing as timing  # noqa: E402


class PullbackTimingTest(unittest.TestCase):
    def test_rolling_count(self):
        def select(dates):
            return timing.variants(dict(zone="upper", inZoneRatio=0.6,
                                        qualified=len(dates) >= 2, supportDates=dates), 4)

        self.assertEqual(select([4]), ["V3"])
        self.assertEqual(select([2, 4]), ["V0", "V1", "V2"])
        self.assertEqual(select([1, 2, 4]), ["V0", "V1"])
        self.assertEqual(select([1, 2]), ["V0"])

    def test_confirmation_after_second_touch_only_once(self):
        bars = {}
        for i in range(44):
            c = 100 + i * 0.5
            low = c - 5 if i in (26, 38) else c - 0.1
            bars[i] = (c, c + 0.5, low, c, 1000000)
        events = list(timing.signals(list(range(44)), bars))
        self.assertIn(("V2", 38, 38), events)
        self.assertEqual([e for e in events if e[0] == "V4"], [("V4", 40, 38)])

    def test_no_reentry_on_exit_day(self):
        rows = [
            dict(market="twse", stock="1234", entry=str(i), exit=str(i+2)) for i in range(1, 5)
        ]
        self.assertEqual(list(timing.independent(rows)), [rows[0], rows[3]])
