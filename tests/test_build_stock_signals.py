import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import build_stock_signals as bss  # noqa: E402

DATES = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"]


def write(root, sig_type, date, rows):
    d = root / sig_type
    d.mkdir(exist_ok=True)
    (d / f"{date}.json").write_text(json.dumps(rows), encoding="utf-8")


def make(root, **signals):
    for d in DATES:
        write(root, "daily_price", d, [])
    for sig_type, by_day in signals.items():
        for i, rows in by_day.items():
            write(root, sig_type, DATES[i], rows)


def test_streak_counts_once_and_restarts_after_a_break(tmp_path):
    r = [{"id": "2379"}]
    make(tmp_path, vcp={0: r, 1: r, 3: r})
    out = bss.build(str(tmp_path))
    assert out["dates"] == DATES
    assert out["stocks"] == {"2379": {"vcp": {"t": [0, 3], "on": 1}}}


def test_day_before_window_makes_first_day_a_continuation(tmp_path):
    r = [{"id": "2379"}]
    make(tmp_path, gap_jump={0: r, 1: r}, momentum_trend={0: r, 1: r, 2: r, 3: r})
    out = bss.build(str(tmp_path), window=3)
    assert out["dates"] == DATES[1:]
    # gap_jump 只有延續、現在也不符合 → 不列；趨勢雖沒有新觸發但仍符合 → 列出
    assert out["stocks"] == {"2379": {"momentum_trend": {"t": [], "on": 1}}}


def test_head_shoulders_only_counts_the_cross_day(tmp_path):
    def row(status, days):
        return [{"id": "2379", "status": status, "days_since_cross": days}]

    make(tmp_path, hs_top={0: row("forming", None), 1: row("breakout", 0), 2: row("breakout", 1)})
    assert bss.build(str(tmp_path))["stocks"] == {"2379": {"hs_top": {"t": [1], "on": 0}}}


def test_no_prices_returns_none(tmp_path):
    assert bss.build(str(tmp_path)) is None


def test_main_writes_both_markets(tmp_path):
    for m in ("twse", "tpex"):
        (tmp_path / m).mkdir()
        make(tmp_path / m, vcp={3: [{"id": "1101"}]})
    bss.main(["--data_dir", str(tmp_path)])
    for m in ("twse", "tpex"):
        out = json.loads((tmp_path / m / "stock_signals.json").read_text(encoding="utf-8"))
        assert out["stocks"]["1101"]["vcp"] == {"t": [3], "on": 1}
