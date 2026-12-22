import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import strategy_momentum as sm  # noqa: E402

CASES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "momentum_cases.json")


class BoundaryTest(unittest.TestCase):
    """剛好符合／差一點不符合（tests/ui/unit/momentum.test.js 用同一份案例）。"""

    def test_cases(self):
        cases = json.load(open(CASES, encoding="utf-8"))["cases"]
        cfg = sm.load_config()
        seen = set()
        for c in cases:
            got = sm.screen(c["strategy"], {c["row"]["id"]: c["row"]}, None, cfg, c.get("overrides"))
            self.assertEqual(bool(got), c["expect"], c["name"])
            seen.add((c["strategy"], c["expect"]))
        for s in sm.STRATEGIES:
            self.assertIn((s, True), seen)
            self.assertIn((s, False), seen)


def row(sid, **kw):
    base = {"id": sid, "name": sid, "open": 100, "high": 100, "low": 100, "close": 100.01, "volume": 1000,
            "chg_raw": 0.0, "turnover_ma20": 1e8, "ma200": 100, "rsi2": 5}
    base.update(kw)
    return base


class ScreenTest(unittest.TestCase):
    def test_price_change_and_limit_use_adjusted_return(self):
        today = {"2330": row("2330", open=200, high=200, low=200, close=200, chg_raw=1, chg=0)}
        out = sm.screen("meanrev", today)
        self.assertEqual(out[0]["chg"], 0)
        self.assertFalse(out[0]["limit_locked"])

    def test_sort_new_flag_and_limit_locked(self):
        today = {
            "1101": row("1101", rsi2=8),
            "2330": row("2330", rsi2=3),
            "2454": row("2454", rsi2=5, open=110, high=110, low=110, close=110, chg_raw=0.0995),
        }
        prev = {"1101": row("1101", rsi2=9), "2330": row("2330", rsi2=30)}
        out = sm.screen("meanrev", today, prev)
        self.assertEqual([r["id"] for r in out], ["2330", "2454", "1101"])  # RSI 由低到高
        flags = {r["id"]: (r["new"], r["limit_locked"]) for r in out}
        self.assertEqual(flags, {"2330": (True, False), "2454": (True, True), "1101": (False, False)})
        self.assertEqual(out[0]["values"]["rsi2"], 3)
        self.assertEqual(out[0]["sort"], 3)

    def test_desc_sort_and_unknown_override_ignored(self):
        base = dict(close=103, open=100, chg=0.05, ma50=90)
        today = {"A": row("A", vol_ratio=2.5, **base), "B": row("B", vol_ratio=4, **base)}
        out = sm.screen("volume_a", today, None, overrides={"bogus": 1})
        self.assertEqual([r["id"] for r in out], ["B", "A"])
        self.assertFalse(out[0]["new"])  # 沒有前一日資料時不標新進榜


if __name__ == "__main__":
    unittest.main()
