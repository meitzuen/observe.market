import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import tool_pullback_exit as study  # noqa: E402


class ExitTest(unittest.TestCase):
    def setUp(self):
        self.bars = {i: (100, 101, 99, 100, 1000) for i in range(41)}

    def test_close_confirmation_and_next_open(self):
        self.bars[20] = (100, 101, 94, 100, 1000)
        self.bars[21] = (100, 100, 94, 95, 1000)
        self.bars[22] = (90, 98, 88, 96, 1000)
        result = study.exits(self.bars, 19, 20)
        self.assertEqual(result["atr_stop"], (22, "open", 96))
        self.assertEqual(result["signal_low"], (22, "open", 99))
        self.assertEqual(result["ma20"][:2], (22, "open"))
        self.assertEqual(result["trailing"], (40, "cap_close", None))

    def test_trailing_uses_peak_and_keeps_first_exit(self):
        self.bars[20] = (100, 106, 99, 105, 1000)
        self.bars[21] = (105, 105, 100, 101, 1000)
        result = study.exits(self.bars, 19, 20)
        self.assertEqual(result["trailing"], (22, "open", 102))
        self.assertEqual(result["fixed_20"], (40, "close", None))

    def test_atr_includes_gap(self):
        self.bars[19] = (110, 111, 109, 110, 1000)
        self.assertAlmostEqual(study.atr14(self.bars, 19), (13*2 + 11)/14)
