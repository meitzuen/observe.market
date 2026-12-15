"""Market breadth (share of common stocks above their 200-day average) per market.

Reads the per-day price files and the index history, keeps a closes archive
(docs/data/breadth/{market}_closes.json) so days removed by the 730-day
retention in fetch_market_data.py are not lost, and writes
docs/data/breadth/{market}.json for docs/breadth.html.

Method (matches twstock.analysis/scripts/run_tw_breadth_full.py and the
tw-market-breadth / market-breadth-analyzer skills):
- Universe: common stocks only, 4-digit ids not starting with "00".
- 200-day average per stock over traded days only: a day with close 0 or no
  row is skipped, so a halt never removes the stock for 200 days.
- Raw breadth = above / eligible, where eligible stocks traded that day and
  have 200 traded closes.
- 8MA / 200MA = EMA(8) / EMA(200) of the raw breadth (adjust=False), seeded
  at the first output day.
- 200MA trend with hysteresis 0.001; peaks/troughs of the 200MA with
  find_peaks(distance=50, prominence=0.015); extreme troughs with
  find_peaks(-min(8MA, 0.4), prominence=0.02).
- Bearish signal / Pink Zone = 200MA trend down and 8MA below 200MA.
- The six component scores and the 0-100 composite come from the vendored
  market_breadth calculators (tradermonty market-breadth-analyzer).
"""

import argparse
import json
import math
import os
import re

import numpy as np
import pandas as pd
from scipy.signal import find_peaks

from market_breadth.bearish_signal_calculator import calculate_bearish_signal
from market_breadth.cycle_calculator import calculate_cycle_position
from market_breadth.divergence_calculator import calculate_divergence
from market_breadth.historical_context_calculator import calculate_historical_percentile
from market_breadth.ma_crossover_calculator import calculate_ma_crossover
from market_breadth.scorer import calculate_composite_score
from market_breadth.trend_level_calculator import calculate_breadth_level_trend

MARKETS = ("twse", "tpex")
COMMON_STOCK_RE = re.compile(r"^(?!00)\d{4}$")
MA_WINDOW = 200
# First output day: this many archive days after the first one, so most
# stocks already have 200 traded closes (the reference starts ~10 days later
# than the first full 200-day window, too).
WARMUP_DAYS = MA_WINDOW + 10
TREND_HYSTERESIS = 0.001
PEAK_DISTANCE = 50
PEAK_PROMINENCE = 0.015
EXTREME_LEVEL = 0.4
EXTREME_PROMINENCE = 0.02

COMPONENT_ORDER = (
    "breadth_level_trend",
    "ma_crossover",
    "cycle_position",
    "bearish_signal",
    "historical_percentile",
    "divergence",
)


def is_common_stock(stock_id):
    return bool(COMMON_STOCK_RE.match(str(stock_id or "")))


def roc_to_iso(roc):
    y, m, d = str(roc).split("/")
    return f"{int(y) + 1911:04d}-{int(m):02d}-{int(d):02d}"


def _load_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, path)


# --- archive -------------------------------------------------------------


def empty_archive():
    return {"ids": [], "rows": {}, "index": {}}


def load_archive(path):
    data = _load_json(path)
    if not isinstance(data, dict):
        return empty_archive()
    data.setdefault("ids", [])
    data.setdefault("rows", {})
    data.setdefault("index", {})
    return data


def archive_put_day(archive, date_str, price_rows):
    """Store one day's common-stock closes (close <= 0 dropped). Returns the
    number of closes kept; a day with none is not stored."""
    closes = {}
    for row in price_rows or []:
        sid = str(row.get("id", "")).strip()
        close = row.get("close")
        if not is_common_stock(sid) or not isinstance(close, (int, float)):
            continue
        if close > 0 and math.isfinite(close):
            closes[sid] = close
    if not closes:
        return 0
    ids = archive["ids"]
    pos = {sid: i for i, sid in enumerate(ids)}
    for sid in sorted(closes):
        if sid not in pos:
            pos[sid] = len(ids)
            ids.append(sid)
    row = [None] * len(ids)
    for sid, close in closes.items():
        row[pos[sid]] = close
    archive["rows"][date_str] = row
    return len(closes)


def archive_put_index(archive, index_rows):
    for row in index_rows or []:
        try:
            iso = roc_to_iso(row["date"]) if "/" in str(row.get("date")) else row["date"]
            value = float(row["index"])
        except (KeyError, TypeError, ValueError):
            continue
        if value > 0:
            archive["index"][iso] = value


def merge_local_files(archive, data_dir, market):
    """Fold the local daily_price files and index history into the archive."""
    price_dir = os.path.join(data_dir, market, "daily_price")
    added = 0
    if os.path.isdir(price_dir):
        for fname in sorted(os.listdir(price_dir)):
            if not re.match(r"^\d{4}-\d{2}-\d{2}\.json$", fname):
                continue
            rows = _load_json(os.path.join(price_dir, fname))
            if archive_put_day(archive, fname[:-5], rows):
                added += 1
    archive_put_index(archive, _load_json(os.path.join(data_dir, market, "index_history.json"), []))
    index_dir = os.path.join(data_dir, market, "daily_index")
    if os.path.isdir(index_dir):
        for fname in sorted(os.listdir(index_dir)):
            if fname.endswith(".json"):
                archive_put_index(archive, _load_json(os.path.join(index_dir, fname), []))
    return added


def archive_frame(archive):
    """Dates x stocks DataFrame of closes (NaN = no trade)."""
    dates = sorted(archive["rows"])
    ids = archive["ids"]
    values = np.full((len(dates), len(ids)), np.nan)
    for i, d in enumerate(dates):
        row = archive["rows"][d]
        for j, v in enumerate(row):
            if v is not None:
                values[i, j] = v
    return pd.DataFrame(values, index=pd.Index(dates, name="date"), columns=ids)


# --- breadth -------------------------------------------------------------


def breadth_counts(closes, window=MA_WINDOW):
    """Per day: eligible (traded and has `window` traded closes) and above
    (close strictly above its traded-days average)."""
    closes = closes.where(closes > 0)
    ma = closes.apply(lambda s: s.dropna().rolling(window).mean()).reindex(closes.index)
    eligible = ma.notna() & closes.notna()
    above = (closes > ma) & eligible
    return eligible.sum(axis=1).astype(int), above.sum(axis=1).astype(int)


def trend_with_hysteresis(ma200, threshold=TREND_HYSTERESIS):
    trend = np.zeros(len(ma200), dtype=int)
    cur = 0
    for i in range(1, len(ma200)):
        d = ma200[i] - ma200[i - 1]
        if d > threshold:
            cur = 1
        elif d < -threshold:
            cur = -1
        trend[i] = cur
    return trend


def build_frame(closes, index_by_date, warmup=WARMUP_DAYS):
    """The detail table: one row per output day, same columns as the
    tradermonty market_breadth_data.csv (index in S&P500_Price)."""
    eligible, above = breadth_counts(closes)
    return frame_from_counts(list(closes.index), eligible.values, above.values, index_by_date, warmup)


def frame_from_counts(dates, eligible, above, index_by_date, warmup=WARMUP_DAYS):
    if len(dates) <= warmup:
        return pd.DataFrame()
    out = pd.DataFrame({"Date": list(dates)[warmup:]})
    out["Eligible_Count_200"] = np.asarray(eligible)[warmup:]
    out["Above_Count_200"] = np.asarray(above)[warmup:]
    out = out[out["Eligible_Count_200"] > 0].reset_index(drop=True)
    if out.empty:
        return out
    raw = out["Above_Count_200"] / out["Eligible_Count_200"]
    out["Breadth_Index_Raw"] = raw
    out["Breadth_Index_8MA"] = raw.ewm(span=8, adjust=False).mean()
    out["Breadth_Index_200MA"] = raw.ewm(span=200, adjust=False).mean()
    m8 = out["Breadth_Index_8MA"].to_numpy()
    m200 = out["Breadth_Index_200MA"].to_numpy()
    out["Breadth_200MA_Trend"] = trend_with_hysteresis(m200)
    out["Bearish_Signal"] = (out["Breadth_200MA_Trend"] == -1) & (m8 < m200)
    n = len(out)
    peaks, _ = find_peaks(m200, distance=PEAK_DISTANCE, prominence=PEAK_PROMINENCE)
    troughs, _ = find_peaks(-m200, distance=PEAK_DISTANCE, prominence=PEAK_PROMINENCE)
    extreme, _ = find_peaks(-np.minimum(m8, EXTREME_LEVEL), prominence=EXTREME_PROMINENCE)
    extreme = extreme[m8[extreme] < EXTREME_LEVEL]
    for col, idx in (("Is_Peak", peaks), ("Is_Trough", troughs), ("Is_Trough_8MA_Below_04", extreme)):
        flags = np.zeros(n, dtype=bool)
        flags[idx] = True
        out[col] = flags
    out["S&P500_Price"] = [index_by_date.get(d) for d in out["Date"]]
    return out


def summary_metrics(frame):
    peaks = frame.loc[frame["Is_Peak"], "Breadth_Index_200MA"]
    extreme = frame.loc[frame["Is_Trough_8MA_Below_04"], "Breadth_Index_8MA"]
    return {
        "Average Peaks (200MA)": f"{peaks.mean():.3f}" if len(peaks) else "",
        "Average Troughs (8MA < 0.4)": f"{extreme.mean():.3f}" if len(extreme) else "",
        "Total Peaks Count": str(len(peaks)),
        "Total Troughs Count": str(int(frame["Is_Trough"].sum())),
        "Total Troughs (8MA < 0.4) Count": str(len(extreme)),
        "Analysis Period Start": frame["Date"].iloc[0],
        "Analysis Period End": frame["Date"].iloc[-1],
        "Total Trading Days": str(len(frame)),
    }


def _row_dicts(frame):
    rows = []
    for d in frame.to_dict("records"):
        price = d["S&P500_Price"]
        rows.append(
            {
                "Date": d["Date"],
                "S&P500_Price": None if price is None or pd.isna(price) else float(price),
                "Breadth_Index_Raw": float(d["Breadth_Index_Raw"]),
                "Breadth_Index_200MA": float(d["Breadth_Index_200MA"]),
                "Breadth_Index_8MA": float(d["Breadth_Index_8MA"]),
                "Breadth_200MA_Trend": int(d["Breadth_200MA_Trend"]),
                "Bearish_Signal": bool(d["Bearish_Signal"]),
                "Is_Peak": bool(d["Is_Peak"]),
                "Is_Trough": bool(d["Is_Trough"]),
                "Is_Trough_8MA_Below_04": bool(d["Is_Trough_8MA_Below_04"]),
            }
        )
    return rows


def score(frame):
    """Run the six calculators and the composite on the detail table."""
    rows = _row_dicts(frame)
    summary = summary_metrics(frame)
    with_index = [r for r in rows if isinstance(r["S&P500_Price"], (int, float))]
    components = {
        "breadth_level_trend": calculate_breadth_level_trend(rows),
        "ma_crossover": calculate_ma_crossover(rows),
        "cycle_position": calculate_cycle_position(rows),
        "bearish_signal": calculate_bearish_signal(rows),
        "historical_percentile": calculate_historical_percentile(rows, summary),
        # The index is missing for days before the index history starts; the
        # divergence windows (20 / 60 days) only need the recent days.
        "divergence": calculate_divergence(
            with_index,
            {"symbol": "index", "instrument_type": "index", "proxy_for": "market index", "adjustment": "price-return"},
        ),
    }
    composite = calculate_composite_score(
        {k: components[k]["score"] for k in COMPONENT_ORDER},
        {k: components[k].get("data_available", True) for k in COMPONENT_ORDER},
    )
    return summary, components, composite


def _clean(value):
    """JSON-safe copy: numpy scalars to Python, NaN/inf to None."""
    if isinstance(value, dict):
        return {k: _clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_clean(v) for v in value]
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def build_output(market, frame, summary, components, composite):
    # Position-sizing guidance from the upstream template is left out on purpose.
    comp = {k: v for k, v in composite.items() if k not in ("exposure_guidance", "actions", "guidance")}
    last = frame.iloc[-1]
    pink = components["bearish_signal"]
    div = components["divergence"]
    r4 = lambda x: None if x is None or (isinstance(x, float) and not math.isfinite(x)) else round(float(x), 4)
    return _clean(
        {
            "market": market,
            "as_of": last["Date"],
            "latest": {
                "date": last["Date"],
                "raw": r4(last["Breadth_Index_Raw"]),
                "ma8": r4(last["Breadth_Index_8MA"]),
                "ma200": r4(last["Breadth_Index_200MA"]),
                "trend": int(last["Breadth_200MA_Trend"]),
                "eligible": int(last["Eligible_Count_200"]),
                "above": int(last["Above_Count_200"]),
                "index": last["S&P500_Price"],
                "pink_zone": bool(pink.get("in_pink_zone", False)),
                "pink_zone_days": pink.get("pink_zone_days", 0),
                "divergence_type": div.get("divergence_type"),
                "early_warning": div.get("early_warning", False),
            },
            "composite": comp,
            "components": {k: components[k] for k in COMPONENT_ORDER},
            "summary": summary,
            "series": {
                "date": frame["Date"].tolist(),
                "index": [None if v is None else round(float(v), 2) for v in frame["S&P500_Price"]],
                "raw": [r4(v) for v in frame["Breadth_Index_Raw"]],
                "ma8": [r4(v) for v in frame["Breadth_Index_8MA"]],
                "ma200": [r4(v) for v in frame["Breadth_Index_200MA"]],
                "trend": [int(v) for v in frame["Breadth_200MA_Trend"]],
                "pink": [int(v) for v in frame["Bearish_Signal"]],
                "eligible": [int(v) for v in frame["Eligible_Count_200"]],
            },
            "markers": {
                "peaks": frame.loc[frame["Is_Peak"], "Date"].tolist(),
                "troughs": frame.loc[frame["Is_Trough"], "Date"].tolist(),
                "extreme_troughs": frame.loc[frame["Is_Trough_8MA_Below_04"], "Date"].tolist(),
            },
        }
    )


def build_market(data_dir, market):
    out_dir = os.path.join(data_dir, "breadth")
    archive_path = os.path.join(out_dir, f"{market}_closes.json")
    archive = load_archive(archive_path)
    merge_local_files(archive, data_dir, market)
    if not archive["rows"]:
        print(f"[{market}] no price data, skipped")
        return None
    _write_json(archive_path, archive)

    frame = build_frame(archive_frame(archive), archive["index"])
    if frame.empty:
        print(f"[{market}] {len(archive['rows'])} day(s) in archive, need more than {WARMUP_DAYS}; skipped")
        return None
    summary, components, composite = score(frame)
    output = build_output(market, frame, summary, components, composite)
    _write_json(os.path.join(out_dir, f"{market}.json"), output)
    latest = output["latest"]
    print(
        f"[{market}] {latest['date']}: breadth {latest['raw']:.3f}, 8MA {latest['ma8']:.3f}, "
        f"200MA {latest['ma200']:.3f}, score {composite['composite_score']} ({composite['zone']}), "
        f"{len(frame)} day(s) from {frame['Date'].iloc[0]}"
    )
    return output


def main(data_dir=None):
    if data_dir is None:
        base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        data_dir = os.path.join(base_dir, "docs", "data")
    for market in MARKETS:
        build_market(data_dir, market)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data-dir", default=None, help="defaults to docs/data")
    main(parser.parse_args().data_dir)
