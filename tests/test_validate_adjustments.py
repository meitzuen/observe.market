import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import build_adj_factor as af
from rebuild_momentum import rebuild
from validate_adjustments import validate


class ValidationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.original = {}
        for market, sid in [("twse", "2330"), ("tpex", "6488")]:
            path = self.root / market / "stock_history" / f"{sid}.json"
            bars = [{"date": f"2024-01-{i:02}", "open": 100, "high": 101,
                     "low": 99, "close": 100, "volume": 1000000} for i in range(1, 21)]
            af.save(str(path), bars)
            self.original[path] = path.read_bytes()
            af.save(str(self.root / market / af.FILE), {
                "schema_version": af.SCHEMA, "market": market, "events": {},
                "source_events": {k: {} for k in af.KINDS},
                "coverage": {k: ["2024-01-01~2024-01-20"] for k in af.KINDS},
            })
        self.manifest = {"twse": {"daily_price": ["2024-01-20"], "vcp": ["2024-01-19"]},
                         "warrant": {"daily": ["2024-01-20"]}}
        af.save(str(self.root / "manifest.json"), self.manifest)

    def test_rebuild_preserves_raw_and_unrelated_manifest_and_validates_products(self):
        quality = rebuild(str(self.root))
        self.assertTrue(quality["complete"])
        for path, raw in self.original.items():
            self.assertEqual(path.read_bytes(), raw)
        manifest = json.loads((self.root / "manifest.json").read_text())
        self.assertEqual(manifest["warrant"], self.manifest["warrant"])
        self.assertEqual(manifest["twse"]["vcp"], ["2024-01-19"])
        self.assertEqual(len(manifest["twse"]["indicators"]), 20)
        path = self.root / "twse" / "indicators" / "2024-01-10.json"
        doc = json.loads(path.read_text())
        doc["factor_revision"] = "stale"
        af.save(str(path), doc)
        with self.assertRaisesRegex(ValueError, "stale indicator"):
            validate(str(self.root), products=True)

    def test_gap_rejects_rebuild_without_overwriting_published_results(self):
        path = self.root / "tpex" / af.FILE
        doc = json.loads(path.read_text())
        doc["coverage"]["split"] = ["2024-01-01~2024-01-09", "2024-01-11~2024-01-20"]
        af.save(str(path), doc)
        before = (self.root / "manifest.json").read_bytes()
        with self.assertRaisesRegex(ValueError, "incomplete"):
            rebuild(str(self.root))
        self.assertEqual((self.root / "manifest.json").read_bytes(), before)
        self.assertFalse((self.root / "momentum_backtest.json").exists())

    def test_factors_must_match_official_reference_prices(self):
        path = self.root / "twse" / af.FILE
        doc = json.loads(path.read_text())
        doc["events"] = {"2330": [["2024-01-02", 0.5, 100, 95]]}
        doc["source_events"]["ex_rights"] = copy.deepcopy(doc["events"])
        af.save(str(path), doc)
        with self.assertRaisesRegex(ValueError, "inconsistent factor"):
            validate(str(self.root))


if __name__ == "__main__":
    unittest.main()
