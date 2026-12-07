import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import tool_check_already_done as chk  # noqa: E402

DAY = "2026-12-07"


def manifest(twse_price, twse_index, tpex_price, tpex_index):
    return {
        "twse": {"daily_price": twse_price, "daily_index": twse_index},
        "tpex": {"daily_price": tpex_price, "daily_index": tpex_index},
    }


class IsDoneTest(unittest.TestCase):
    def test_done_when_all_markets_have_price_and_index(self):
        m = manifest([DAY, "2026-12-04"], [DAY], [DAY], [DAY])
        self.assertTrue(chk.is_done(m, DAY))

    def test_not_done_when_index_lags(self):
        m = manifest([DAY], ["2026-12-04"], [DAY], [DAY])
        self.assertFalse(chk.is_done(m, DAY))

    def test_not_done_when_a_market_is_missing(self):
        m = {"twse": {"daily_price": [DAY], "daily_index": [DAY]}}
        self.assertFalse(chk.is_done(m, DAY))

    def test_not_done_for_empty_manifest(self):
        self.assertFalse(chk.is_done({}, DAY))


class MainTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.out = os.path.join(self.tmp.name, "out")
        os.environ["GITHUB_OUTPUT"] = self.out
        self.addCleanup(os.environ.pop, "GITHUB_OUTPUT", None)

    def write(self, content):
        path = os.path.join(self.tmp.name, "manifest.json")
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
        return path

    def test_writes_skip_true(self):
        path = self.write(json.dumps(manifest([DAY], [DAY], [DAY], [DAY])))
        self.assertTrue(chk.main(["--manifest", path, "--date_str", DAY]))
        with open(self.out) as f:
            self.assertEqual(f.read(), "skip=true\n")

    def test_missing_manifest_does_not_skip(self):
        missing = os.path.join(self.tmp.name, "nope.json")
        self.assertFalse(chk.main(["--manifest", missing, "--date_str", DAY]))

    def test_corrupt_manifest_does_not_skip(self):
        path = self.write("{not json")
        self.assertFalse(chk.main(["--manifest", path, "--date_str", DAY]))
        with open(self.out) as f:
            self.assertEqual(f.read(), "skip=false\n")


if __name__ == "__main__":
    unittest.main()
