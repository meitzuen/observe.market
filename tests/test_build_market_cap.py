import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))
import build_market_cap as m  # noqa: E402


def write(root, rel, obj):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(obj if isinstance(obj, str) else json.dumps(obj), encoding="utf-8")


def week(**shares):
    return {"stocks": {c[1:]: {"shares": s} for c, s in shares.items()}}


def test_cap_uses_latest_shares_and_close(tmp_path):
    write(tmp_path, "tdcc/weekly/2026-12-11.json", week(s2330=1))
    write(tmp_path, "tdcc/weekly/2026-12-18.json", week(s2330=25_932_370_067, s6415=390_000_000, s9999=5))
    write(tmp_path, "twse/daily_price/2026-12-21.json", [{"id": "2330", "close": 2000}, {"id": "6415", "close": 300}])
    write(tmp_path, "twse/daily_price/2026-12-22.json", [{"id": "2330", "close": 2145}, {"id": "0050", "close": 100}])
    assert m.main(["--data_dir", str(tmp_path)]) == 0
    res = json.loads((tmp_path / "market_cap.json").read_text(encoding="utf-8"))
    # 6415 停牌沿用前一天收盤；9999 沒有價格、0050 不是普通股，都不列
    assert res == {"asOf": "2026-12-22", "sharesDate": "2026-12-18", "caps": {"2330": 556249.34, "6415": 1170.0}}


def test_broken_week_falls_back_and_zero_close_is_ignored(tmp_path):
    write(tmp_path, "tdcc/weekly/2026-12-11.json", week(s1101=100_000_000))
    write(tmp_path, "tdcc/weekly/2026-12-18.json", "{broken")
    write(tmp_path, "tpex/daily_price/2026-12-21.json", [{"id": "1101", "close": 20}])
    write(tmp_path, "tpex/daily_price/2026-12-22.json", [{"id": "1101", "close": 0}])
    res = m.build(str(tmp_path))
    assert res["sharesDate"] == "2026-12-11"
    assert res["caps"] == {"1101": 20.0}


def test_no_data_writes_nothing(tmp_path):
    assert m.main(["--data_dir", str(tmp_path)]) == 1
    assert not (tmp_path / "market_cap.json").exists()
