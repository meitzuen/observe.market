import datetime as dt
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import build_rotation as br  # noqa: E402


def _dates(n):
    d, out = dt.date(2026, 1, 5), []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def _write(data_dir, market, days):
    """days: list of (date, [row, ...])."""
    folder = os.path.join(data_dir, market, "daily_price")
    os.makedirs(folder, exist_ok=True)
    for date, rows in days:
        with open(os.path.join(folder, date + ".json"), "w", encoding="utf-8") as f:
            json.dump(rows, f)


def _row(sid, close, volume, pct, value=None):
    r = {"id": sid, "name": sid, "close": close, "volume": volume, "change_percent": pct}
    if value is not None:
        r["trade_value"] = value
    return r


def _market(n=120):
    """Group A (1101-1103) rallies and draws money in the last 10 sessions;
    group B (2201-2203) is flat; 0050 is an ETF and must be ignored."""
    days, price = [], {s: 100.0 for s in ["1101", "1102", "1103", "2201", "2202", "2203"]}
    for i, date in enumerate(_dates(n)):
        late = i >= n - 10
        rows = []
        for sid in price:
            a = sid.startswith("11")
            pct = (2.0 if late else 0.1) if a else (-0.5 if late else 0.1)
            price[sid] *= 1 + pct / 100
            vol = (3000 if late else 1000) if a else 1000
            rows.append(_row(sid, round(price[sid], 2), vol, pct))
        rows.append(_row("0050", 100, 10**9, 0))
        days.append((date, rows))
    return days


GROUPS = {"concept": {"A": {"1101", "1102", "1103"}, "B": {"2201", "2202", "2203"}}, "industry": {}}


def test_turnover_prefers_sane_trade_value():
    assert br.turnover(_row("1101", 10, 100, 0, 1500)) == (1500.0, True)
    # Off by 1000x (e.g. a unit mix-up) -> fall back to the estimate.
    assert br.turnover(_row("1101", 10, 100, 0, 1_500_000)) == (1000.0, False)
    assert br.turnover(_row("1101", 10, 100, 0)) == (1000.0, False)


def test_share_rrg_and_labels(tmp_path):
    _write(tmp_path, "twse", _market())
    out = br.build(br.load_market(str(tmp_path), "twse"), GROUPS)
    rows = {r["name"]: r for r in out["layers"]["concept"]}
    a, b = rows["A"], rows["B"]
    assert a["share"] + b["share"] == pytest.approx(100, abs=0.01)  # ETF excluded
    assert a["shareDiff"] > 0 and a["week"] > 0 and b["week"] < 0
    assert a["ret5"] > 0 and a["above20"] == 100
    assert a["label"] == "真流入"
    assert b["label"] == "資金流出"
    assert a["quadrant"] == "領先" and b["quadrant"] in ("落後", "轉弱")
    assert len(a["tail"]) == br.TAIL
    assert len(a["series"]) == br.SERIES_DAYS
    assert out["realValueFrom"] is None


def test_small_groups_and_short_history(tmp_path):
    _write(tmp_path, "twse", _market(8))
    groups = {"concept": {"A": {"1101", "1102", "1103"}, "tiny": {"1101", "9999"}}, "industry": {}}
    out = br.build(br.load_market(str(tmp_path), "twse"), groups)
    names = [r["name"] for r in out["layers"]["concept"]]
    assert names == ["A"]
    a = out["layers"]["concept"][0]
    assert a["shareDiff"] is None and a["tail"] == [] and a["quadrant"] is None
    assert a["label"] == "資料不足"


def test_group_maps_skip_index_lists_and_use_seed():
    concepts = [
        {"name": "機器人", "items": [{"stock_id": 2049}, {"stock_id": "1590"}]},
        {"name": "臺灣50指數成分股", "items": [{"stock_id": "2330"}]},
    ]
    g = br.group_maps({"2330": {"name": "台積電"}}, concepts, {"sectors": {"半導體業": ["2330"]}})
    assert g["concept"] == {"機器人": {"2049", "1590"}}
    assert g["industry"] == {"半導體業": {"2330"}}


def test_events():
    ev = br.events_between("2026-12-01", "2026-12-31")
    assert ev == {"2026-12-16": "台指期結算", "2026-12-18": "富時指數調整生效"}


def test_main_writes_all_markets(tmp_path):
    days = _market(30)
    _write(tmp_path, "twse", days)
    _write(tmp_path, "tpex", days[-5:])
    (tmp_path / "stock_info.json").write_text(json.dumps({"1101": {"industry": "水泥工業"}}), encoding="utf-8")
    br.main(str(tmp_path))
    for m in ("twse", "tpex", "all"):
        data = json.loads((tmp_path / "rotation" / f"{m}.json").read_text(encoding="utf-8"))
        assert data["market"] == m
    assert json.loads((tmp_path / "rotation" / "all.json").read_text())["sessions"] == 5
