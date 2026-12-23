import json
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import research_sector_cycle as r  # noqa: E402


def path(*points):
    """[(第幾天, 指數), ...] 線性內插成每日指數，單一欄。"""
    x, y = zip(*points)
    return np.interp(np.arange(x[-1] + 1), x, y).reshape(-1, 1)


def naive_waves(p, launch, end):
    """單一序列的逐日寫法，用來核對向量化版本。"""
    out, up, ext, ext_i, trough, conf = [], False, p[0], 0, 0, 0
    for t in range(1, len(p)):
        if up and p[t] <= ext * (1 - end):
            out.append((trough, conf, ext_i, t))
            up, ext, ext_i = False, p[t], t
        elif not up and p[t] >= ext * (1 + launch):
            trough, conf, up, ext, ext_i = ext_i, t, True, p[t], t
        elif (up and p[t] >= ext) or (not up and p[t] <= ext):
            ext, ext_i = p[t], t
    if up:
        out.append((trough, conf, ext_i, -1))
    return [w for w in out if w[0] > 0]


class FindWavesTest(unittest.TestCase):
    def test_trough_launch_peak_end(self):
        p = path((0, 110), (10, 100), (40, 130), (50, 110))
        # 低點第 10 天、漲到 110 第 20 天、最高點第 40 天、跌破 117 是第 47 天（116）
        # 門檻用 9.9% 避開 100 × 1.1 的浮點誤差
        self.assertEqual(r.find_waves(p, 0.099, 0.10).tolist(), [[0, 10, 20, 40, 47]])

    def test_unfinished_wave_has_no_end(self):
        w = r.find_waves(path((0, 110), (10, 100), (40, 130)), 0.10, 0.10)
        self.assertEqual(w[0, 4], -1)

    def test_wave_starting_on_first_day_is_dropped(self):
        self.assertEqual(len(r.find_waves(path((0, 100), (30, 130), (40, 100)), 0.10, 0.10)), 0)

    def test_small_pullback_does_not_split(self):
        p = path((0, 110), (10, 100), (30, 130), (35, 122), (60, 160), (70, 130))
        w = r.find_waves(p, 0.10, 0.10)
        self.assertEqual((len(w), w[0, 3]), (1, 60))

    def test_matches_naive_loop(self):
        rng = np.random.default_rng(0)
        p = np.cumprod(1 + rng.normal(0.0005, 0.02, (800, 12)), axis=0)
        got = r.find_waves(p, 0.10, 0.08)
        for c in range(p.shape[1]):
            mine = sorted(tuple(w[1:]) for w in got.tolist() if w[0] == c)
            self.assertEqual(mine, sorted(naive_waves(p[:, c], 0.10, 0.08)))
        self.assertGreater(len(got), 20)


class SelectTest(unittest.TestCase):
    def test_needs_gain_and_excess(self):
        p = path((0, 110), (10, 100), (40, 130), (50, 100))
        flat = np.ones_like(p)
        self.assertEqual(len(r.select(p, flat)[0]), 1)
        self.assertEqual(len(r.select(p, p)[0]), 0)  # 沒贏大盤
        self.assertEqual(len(r.select(p, flat, min_gain=0.4)[0]), 0)

    def test_live_wave_is_separate(self):
        p = path((0, 110), (10, 100), (40, 130))
        done, live = r.select(p, np.ones_like(p))
        self.assertEqual((len(done), len(live)), (0, 1))


class StatsTest(unittest.TestCase):
    def test_shares_boundaries_sum_to_one(self):
        s = r.shares([21, 22, 63, 64, 400])
        self.assertEqual(s, [0.2, 0.2, 0.2, 0.2, 0, 0, 0.2])
        self.assertEqual(r.near_three([42, 43, 84, 85]), 0.5)

    def test_hazard(self):
        h = r.hazard([10, 30, 50, 70], months=5)
        self.assertEqual(h, [(4, 0.25), (3, 1 / 3), (2, 0.5), (1, 1.0), (0, None)])

    def test_after_launch_uses_confirm_day_close(self):
        p = path((0, 110), (10, 100), (20, 110), (200, 290))
        rows, n, _ = r.after_launch(p, np.ones_like(p), launch=0.099)
        self.assertEqual(n, 1)
        self.assertAlmostEqual(rows[0]["gain"], 115 / 110 - 1)
        self.assertAlmostEqual(rows[0]["excess"], 115 / 110 - 1)


class GroupTest(unittest.TestCase):
    def test_daily_returns_skip_halts_and_clip(self):
        c = np.array([[100.0], [np.nan], [105.0], [210.0]])
        got = r.daily_returns(c)[:, 0]
        self.assertTrue(np.isnan(got[0]) and np.isnan(got[1]))
        self.assertAlmostEqual(got[2], 0.05)
        self.assertAlmostEqual(got[3], r.CLIP)

    def test_group_returns_equal_weight_and_min_members(self):
        ret = np.array([[np.nan] * 3, [0.01, 0.03, -0.04], [0.02, np.nan, 0.0]])
        names, g, mkt = r.group_returns(ret, ["1", "2", "3"], {"A": {"1", "2"}, "B": {"3", "9"}}, 2)
        self.assertEqual(names, ["A"])
        np.testing.assert_allclose(g[:, 0], [0, 0.02, 0.02])
        np.testing.assert_allclose(mkt, [0, 0, 0.01], atol=1e-12)

    def test_drop_overlaps_keeps_larger(self):
        g = {"小": {"1", "2"}, "大": {"1", "2", "3"}, "別的": {"3", "4", "5", "6"}}
        self.assertEqual(set(r.drop_overlaps(g, ["1", "2", "3", "4", "5", "6"])), {"大", "別的"})


class ReportTest(unittest.TestCase):
    def test_report_is_strict_json_and_rows_match_columns(self):
        rng = np.random.default_rng(3)
        ret = rng.normal(0.0005, 0.02, (700, 10))
        dates = [f"{2020 + i // 250}-{i % 250:03d}" for i in range(700)]
        res = r.analyze([f"g{i}" for i in range(10)], ret, ret.mean(axis=1), dates, sims=3)
        self.assertGreater(res["n_waves"], 0)
        rep = r.build_report({"產業": res, "題材": res}, {"end": dates[-1]})
        json.dumps(rep, allow_nan=False)
        for s in rep["sections"]:
            for row in s.get("table", {}).get("rows", []):
                self.assertLessEqual({c["key"] for c in s["table"]["columns"]}, set(row), s["title"])

    def test_simulation_is_reproducible(self):
        ret = np.random.default_rng(1).normal(0.0005, 0.02, (400, 6))
        a, b = (r.simulate(ret, ret.mean(axis=1), 3)[0] for _ in range(2))
        np.testing.assert_array_equal(a, b)


if __name__ == "__main__":
    unittest.main()
