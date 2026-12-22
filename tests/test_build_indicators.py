import hashlib
import json
import os
import random
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import build_indicators as bi  # noqa: E402
import indicators as ind  # noqa: E402

N_DAYS = 330
DATES = []


def _dates():
    from datetime import date, timedelta

    d, out = date(2023, 1, 2), []
    while len(out) < N_DAYS:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


DATES = _dates()


def make_series(seed, skip=()):
    rnd = random.Random(seed)
    c, out = 30 + seed * 7, []
    for i, d in enumerate(DATES):
        c = max(5.0, c * (1 + rnd.uniform(-0.05, 0.055)))
        if i in skip:
            continue
        h, lo = c * (1 + rnd.uniform(0, 0.03)), c * (1 - rnd.uniform(0, 0.03))
        o = rnd.uniform(lo, h)
        out.append({"date": d, "open": round(o, 2), "high": round(h, 2), "low": round(lo, 2),
                    "close": round(c, 2), "volume": rnd.randint(1, 9) * 100_000})
    return out


class BuildIndicatorsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        m = os.path.join(self.dir, "twse")
        hist, arc = os.path.join(m, "stock_history"), os.path.join(m, "ohlcv_archive")
        os.makedirs(hist)
        os.makedirs(arc)
        self.series = {
            "1101": make_series(1),
            "2330": make_series(2),
            "2454": make_series(3, skip={100, 101, 250, 320}),  # 暫停交易的日子
            "3008": make_series(4),
        }
        cut = DATES[200]
        for sid, s in self.series.items():
            # 前段放在回補封存、後段放在 stock_history
            old = [b for b in s if b["date"] < cut]
            new = [b for b in s if b["date"] >= cut]
            with open(os.path.join(hist, f"{sid}.json"), "w") as f:
                json.dump(new, f)
            with open(os.path.join(arc, f"{sid}.json"), "w") as f:
                json.dump({"fields": ["date", "open", "high", "low", "close", "volume", "change"],
                           "rows": [[b["date"], b["open"], b["high"], b["low"], b["close"], b["volume"], None]
                                    for b in old]}, f)
        # ETF 不算
        with open(os.path.join(hist, "0050.json"), "w") as f:
            json.dump(make_series(9), f)
        self.factors = {"2330": [[DATES[150], 0.97, 100, 97], [DATES[300], 0.95, 100, 95]]}
        with open(os.path.join(m, "adj_factor.json"), "w") as f:
            json.dump({"events": self.factors, "schema_version": 2,
                       "coverage": {k: [f"2022-12-01~{DATES[-1]}"] for k in bi.build_adj_factor.KINDS}}, f)
        self.raw_hash = self._hash_raw()

    def _hash_raw(self):
        h = hashlib.sha256()
        for sub in ("stock_history", "ohlcv_archive"):
            d = os.path.join(self.dir, "twse", sub)
            for fn in sorted(os.listdir(d)):
                h.update(open(os.path.join(d, fn), "rb").read())
        return h.hexdigest()

    def day(self, date):
        return bi.read_day(self.dir, "twse", date)

    def factor_list(self, sid):
        return [(e[0], e[1]) for e in self.factors.get(sid, [])]

    def test_backfill_writes_one_row_per_traded_day_and_keeps_raw(self):
        bi.backfill(self.dir, ["twse"])
        files = os.listdir(os.path.join(self.dir, "twse", "indicators"))
        self.assertEqual(len(files), N_DAYS)
        d100 = self.day(DATES[100])
        self.assertEqual(set(d100), {"1101", "2330", "3008"})  # 2454 那天沒成交、0050 不算
        doc = json.load(open(os.path.join(self.dir, "twse", "indicators", f"{DATES[-1]}.json")))
        self.assertTrue(doc["adjusted"])
        self.assertEqual(self.raw_hash, self._hash_raw())

    def test_sampled_values_match_direct_computation(self):
        bi.backfill(self.dir, ["twse"])
        rnd = random.Random(11)
        for sid in rnd.sample(sorted(self.series), 3):
            full = ind.compute_all(self.series[sid], self.factor_list(sid))
            by_date = {r["date"]: r for r in full}
            for d in rnd.sample(sorted(by_date), 3):
                got, want = self.day(d)[sid], by_date[d]
                for f in bi.FIELDS:
                    if f == "rs":
                        continue
                    if want[f] is None:
                        self.assertIsNone(got[f], (sid, d, f))
                    else:
                        self.assertAlmostEqual(got[f], want[f], delta=1e-4 * max(1, abs(want[f])), msg=(sid, d, f))

    def test_rs_is_cross_sectional_rank(self):
        bi.backfill(self.dir, ["twse"])
        rows = self.day(DATES[-1])
        raws = {sid: r["rs_raw"] for sid, r in rows.items()}
        self.assertTrue(all(v is not None for v in raws.values()))
        want = ind.rs_rank(raws)
        for sid, r in rows.items():
            self.assertAlmostEqual(r["rs"], want[sid], places=2)
        self.assertEqual(max(r["rs"] for r in rows.values()), 99)

    def test_incremental_matches_backfill_and_is_idempotent(self):
        bi.backfill(self.dir, ["twse"])
        last = DATES[-1]
        want = self.day(last)
        path = os.path.join(self.dir, "twse", "indicators", f"{last}.json")
        os.remove(path)
        bi.incremental(self.dir, last, ["twse"])
        first_bytes = open(path, "rb").read()
        got = self.day(last)
        self.assertEqual(set(got), set(want))
        for sid in want:
            for f in bi.FIELDS:
                w, g = want[sid][f], got[sid][f]
                if w is None:
                    self.assertIsNone(g, (sid, f))
                else:
                    self.assertAlmostEqual(g, w, delta=1e-4 * max(1, abs(w)), msg=(sid, f))
        bi.incremental(self.dir, last, ["twse"])
        self.assertEqual(open(path, "rb").read(), first_bytes)

    def test_incremental_after_suspension_uses_stock_previous_bar(self):
        bi.backfill(self.dir, ["twse"])
        d = DATES[321]  # 2454 前一天（320）暫停交易
        want = self.day(d)["2454"]
        os.remove(os.path.join(self.dir, "twse", "indicators", f"{d}.json"))
        bi.incremental(self.dir, d, ["twse"])
        got = self.day(d)["2454"]
        self.assertAlmostEqual(got["obv"], want["obv"])
        self.assertAlmostEqual(got["rsi2"], want["rsi2"], places=6)

    def test_rs_ranks_listed_and_otc_together(self):
        tp = os.path.join(self.dir, "tpex", "stock_history")
        os.makedirs(tp)
        with open(os.path.join(tp, "6488.json"), "w") as f:
            json.dump(make_series(5), f)
        bi.backfill(self.dir, ["twse", "tpex"])
        d = DATES[-1]
        rows = {("twse", k): v for k, v in self.day(d).items()}
        rows.update({("tpex", k): v for k, v in bi.read_day(self.dir, "tpex", d).items()})
        want = ind.rs_rank({k: r["rs_raw"] for k, r in rows.items()})
        for k, r in rows.items():
            self.assertAlmostEqual(r["rs"], want[k], places=2)
        # 每日增量也一起排名
        for m in ("twse", "tpex"):
            os.remove(os.path.join(self.dir, m, "indicators", f"{d}.json"))
        bi.incremental(self.dir, d)
        self.assertAlmostEqual(bi.read_day(self.dir, "tpex", d)["6488"]["rs"], want[("tpex", "6488")], places=2)

    def test_without_factors_marks_unadjusted(self):
        os.remove(os.path.join(self.dir, "twse", "adj_factor.json"))
        bi.backfill(self.dir, ["twse"], since=DATES[-2])
        doc = json.load(open(os.path.join(self.dir, "twse", "indicators", f"{DATES[-1]}.json")))
        self.assertFalse(doc["adjusted"])
        self.assertEqual(len(os.listdir(os.path.join(self.dir, "twse", "indicators"))), 2)

    def test_strict_rebuild_rejects_coverage_gap_before_writing(self):
        path = os.path.join(self.dir, "twse", "adj_factor.json")
        doc = bi._load(path)
        doc["coverage"]["split"] = [f"2022-12-01~{DATES[-2]}"]
        with open(path, "w") as f:
            json.dump(doc, f)
        with self.assertRaisesRegex(ValueError, "incomplete"):
            bi.backfill(self.dir, ["twse"], require_adjusted=True)
        self.assertFalse(os.path.exists(os.path.join(self.dir, "twse", "indicators")))

    def test_incremental_does_not_resume_state_after_factor_correction(self):
        bi.backfill(self.dir, ["twse"])
        self.assertFalse(bi.history_needs_rebuild(self.dir, ["twse"]))
        path = os.path.join(self.dir, "twse", "adj_factor.json")
        doc = bi._load(path)
        doc["events"]["2330"][0][1] = 0.5
        with open(path, "w") as f:
            json.dump(doc, f)
        self.assertTrue(bi.history_needs_rebuild(self.dir, ["twse"]))
        bi.incremental(self.dir, DATES[-1], ["twse"])
        got = self.day(DATES[-1])["2330"]
        want = bi.compute_stock(self.series["2330"], [(e[0], e[1]) for e in doc["events"]["2330"]])[-1]
        for field in ["rsi2", "obv", "ma200", "cf"]:
            self.assertAlmostEqual(got[field], want[field], delta=1e-4 * max(1, abs(want[field])))


if __name__ == "__main__":
    unittest.main()
