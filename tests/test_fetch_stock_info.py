import os
import sys
import unittest

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src")
)
from fetch_stock_info import stock_lookup


class StockLookupTest(unittest.TestCase):
    def test_prefer_specific_industry_without_changing_search_metadata(self):
        broad = {
            "stock_id": "2330",
            "stock_name": "台積電",
            "type": "twse",
            "industry_category": "電子工業",
        }
        specific = dict(broad, stock_name="舊名", industry_category="半導體業")
        info = stock_lookup([broad, specific, {}])
        self.assertEqual(
            info, {"2330": {"name": "台積電", "type": "twse", "industry": "半導體業"}}
        )
        self.assertEqual(
            stock_lookup([specific, broad])["2330"]["industry"], "半導體業"
        )

    def test_missing_and_equivalent_industries(self):
        info = stock_lookup(
            [
                {"stock_id": "1234"},
                {"stock_id": "5678", "industry_category": "其他電子類"},
            ]
        )
        self.assertNotIn("industry", info["1234"])
        self.assertEqual(info["5678"]["industry"], "其他電子業")
