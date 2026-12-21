"""Sector / theme money rotation: turnover share, relative strength (RRG) and breadth.

Reads docs/data/{twse,tpex}/daily_price/*.json, stock_info.json (FinMind
industry) and concept/stock_concepts.json, and writes
docs/data/rotation/{twse,tpex,all}.json for the "資金輪動" view of
docs/heatmap.html.

Method
- Universe: common stocks (4-digit ids not starting with "00") with a close
  and volume that day.
- Turnover: the exchange's trade_value (成交金額) when the row has one and it is
  within 0.3-3x of close x volume, else close x volume (an estimate; older
  files have no trade_value).
- Share: group turnover / market turnover, in percent. shareDiff is today's
  share minus the mean of the 20 sessions before it (percentage points).
  week is the mean share of the last 5 sessions minus the mean of the 20
  sessions before those; it ranks where money went to / came from.
- Group index: equal-weight mean of members' daily change_percent (clipped to
  +-30%), chained. change_percent is against the exchange reference price, so
  ex-dividend days do not show as drops. Benchmark: the same equal-weight
  index over the whole market, so the ratio is not dominated by TSMC.
- RRG (an open approximation; the JdK formula is not published): sampled every
  5 sessions back from the latest day, RS = group / benchmark,
  RS-Ratio = 100 x RS / SMA(RS, 10 samples),
  RS-Momentum = 100 x RS-Ratio / SMA(RS-Ratio, 4 samples).
  Quadrants: 領先 (ratio>=100, momentum>=100), 轉弱 (>=100, <100),
  落後 (<100, <100), 改善 (<100, >=100). tail holds the last 6 samples.
- Breadth: share of members whose close is above their 20-session average of
  traded closes, and share of members up on the day.
- Label: 真流入 = share up vs 20 days, 5-day return > 0, >= 50% above 20MA;
  個股行情 = same but < 50% above 20MA; 換手/出貨 = share up, 5-day return <= 0;
  資金流出 = share down and 5-day return < 0; otherwise 持平.
- Noise days: TAIEX futures settlement (third Wednesday) and FTSE quarterly
  review effective day (third Friday of Mar/Jun/Sep/Dec) are computed;
  EXTRA_EVENTS holds anything else (MSCI etc.) by hand.
"""

import argparse
import datetime as dt
import json
import math
import os
import re

import numpy as np
import pandas as pd

MARKETS = ("twse", "tpex")
STOCK_ID = re.compile(r"^(?!00)\d{4}$")
DATE_FILE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.json$")
CLIP = 30.0
SHARE_BASE = 20
WEEK = 5
STEP = 5
RATIO_N = 10
MOMENTUM_N = 4
TAIL = 6
MA_N = 20
SERIES_DAYS = 60
MIN_MEMBERS = 3
# date -> label, for events that cannot be computed (MSCI review days etc.).
EXTRA_EVENTS = {}


def _write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, path)


def _load_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def turnover(row):
    """Return (value, is_real) for one daily_price row."""
    estimate = float(row["close"]) * float(row["volume"])
    real = row.get("trade_value")
    if isinstance(real, (int, float)) and real > 0 and estimate > 0 and 0.3 <= real / estimate <= 3:
        return float(real), True
    return estimate, False


def load_market(data_dir, market):
    """Long frame: date, id, close, pct, value, real."""
    price_dir = os.path.join(data_dir, market, "daily_price")
    records = []
    if not os.path.isdir(price_dir):
        return pd.DataFrame(columns=["date", "id", "close", "pct", "value", "real"])
    for fname in sorted(os.listdir(price_dir)):
        m = DATE_FILE.match(fname)
        if not m:
            continue
        rows = _load_json(os.path.join(price_dir, fname), []) or []
        for row in rows:
            sid = str(row.get("id", ""))
            try:
                close, volume = float(row.get("close") or 0), float(row.get("volume") or 0)
            except (TypeError, ValueError):
                continue
            if not STOCK_ID.match(sid) or close <= 0 or volume <= 0:
                continue
            value, real = turnover(row)
            pct = row.get("change_percent")
            pct = float(pct) if isinstance(pct, (int, float)) and math.isfinite(pct) else np.nan
            records.append((m.group(1), sid, close, pct, value, real))
    return pd.DataFrame(records, columns=["date", "id", "close", "pct", "value", "real"])


def group_maps(info, concepts, seed=None):
    """{"industry": {name: set(ids)}, "concept": {name: set(ids)}}.

    Industry falls back to docs/assets/industry-seed.json when stock_info.json
    has no industry field (older snapshots). Concepts that are just index
    membership lists ("...指數成分股") are left out: they are not themes.
    """
    industry = {}
    for sid, item in (info or {}).items():
        name = (item or {}).get("industry")
        if name:
            industry.setdefault(name, set()).add(str(sid))
    if not industry and seed:
        for name, ids in (seed.get("sectors") or {}).items():
            industry[name] = {str(i) for i in ids}
    concept = {}
    for c in concepts or []:
        ids = {str(i.get("stock_id")) for i in c.get("items", []) if i.get("stock_id") is not None}
        if c.get("name") and ids and not c["name"].endswith("指數成分股"):
            concept.setdefault(c["name"], set()).update(ids)
    return {"concept": concept, "industry": industry}


def third_weekday(year, month, weekday):
    first = dt.date(year, month, 1)
    return first + dt.timedelta(days=(weekday - first.weekday()) % 7 + 14)


def events_between(start, end):
    out = {}
    y0, y1 = int(start[:4]), int(end[:4])
    for y in range(y0, y1 + 1):
        for mth in range(1, 13):
            d = third_weekday(y, mth, 2).isoformat()
            out[d] = "台指期結算"
            if mth in (3, 6, 9, 12):
                f = third_weekday(y, mth, 4).isoformat()
                out[f] = "富時指數調整生效"
    out.update(EXTRA_EVENTS)
    return {d: v for d, v in sorted(out.items()) if start <= d <= end}


def _round(x, n=2):
    if x is None or not isinstance(x, (int, float)) or not math.isfinite(x):
        return None
    return round(float(x), n)


def rrg(index, bench):
    """RS-Ratio / RS-Momentum samples (oldest first) every STEP sessions."""
    rs = (index / bench).to_numpy()
    picks = np.arange(len(rs) - 1, -1, -STEP)[::-1]
    sampled = pd.Series(rs[picks])
    ratio = 100 * sampled / sampled.rolling(RATIO_N).mean()
    momentum = 100 * ratio / ratio.rolling(MOMENTUM_N).mean()
    pts = [(_round(r), _round(m)) for r, m in zip(ratio, momentum) if math.isfinite(r) and math.isfinite(m)]
    return pts[-TAIL:]


def quadrant(point):
    if not point:
        return None
    r, m = point
    if r >= 100:
        return "領先" if m >= 100 else "轉弱"
    return "改善" if m >= 100 else "落後"


def label(share_diff, ret5, above):
    if share_diff is None or ret5 is None:
        return "資料不足"
    if share_diff > 0:
        if ret5 <= 0:
            return "換手/出貨"
        return "真流入" if (above or 0) >= 50 else "個股行情"
    if ret5 < 0:
        return "資金流出"
    return "持平"


def build(frame, groups):
    """Rotation payload for one market frame (may combine both exchanges)."""
    if frame.empty:
        return None
    dates = sorted(frame["date"].unique())
    value = frame.pivot_table(index="date", columns="id", values="value", aggfunc="sum").reindex(dates)
    pct = frame.pivot_table(index="date", columns="id", values="pct", aggfunc="mean").reindex(dates).clip(-CLIP, CLIP)
    close = frame.pivot_table(index="date", columns="id", values="close", aggfunc="mean").reindex(dates)
    total = value.sum(axis=1)
    # Members with a 20-session average of traded closes (halts skipped).
    ma = close.rolling(MA_N, min_periods=MA_N).mean()
    above = close > ma
    has_ma = ma.notna() & close.notna()

    def chain(cols):
        daily = pct[cols].mean(axis=1, skipna=True).fillna(0) / 100
        return (1 + daily).cumprod()

    bench = chain(list(pct.columns))
    real_dates = sorted(frame.loc[frame["real"], "date"].unique())
    latest = dates[-1]
    out_layers = {}
    for layer, mapping in groups.items():
        rows = []
        for name, ids in mapping.items():
            cols = [c for c in value.columns if c in ids]
            if not cols:
                continue
            count = int(value.loc[latest, cols].notna().sum())
            if count < MIN_MEMBERS:
                continue
            share = value[cols].sum(axis=1) / total * 100
            share_today = share.iloc[-1]
            prior = share.iloc[-SHARE_BASE - 1:-1]
            share_diff = share_today - prior.mean() if len(prior) == SHARE_BASE else None
            if len(share) >= WEEK + SHARE_BASE:
                week = share.iloc[-WEEK:].mean() - share.iloc[-WEEK - SHARE_BASE:-WEEK].mean()
            else:
                week = None
            index = chain(cols)
            ret = lambda n: (index.iloc[-1] / index.iloc[-n - 1] - 1) * 100 if len(index) > n else None
            ret5, ret20 = ret(5), ret(20)
            eligible = int(has_ma.loc[latest, cols].sum())
            above_pct = above.loc[latest, cols].sum() * 100 / eligible if eligible else None
            moved = pct.loc[latest, cols].dropna()
            up_pct = (moved > 0).sum() * 100 / len(moved) if len(moved) else None
            tail = rrg(index, bench)
            rows.append({
                "name": name,
                "count": count,
                "share": _round(share_today, 3),
                "shareDiff": _round(share_diff, 3),
                "week": _round(week, 3),
                "ret5": _round(ret5),
                "ret20": _round(ret20),
                "above20": _round(above_pct, 1),
                "upPct": _round(up_pct, 1),
                "rs": tail[-1][0] if tail else None,
                "quadrant": quadrant(tail[-1] if tail else None),
                "tail": [list(p) for p in tail],
                "label": label(_round(share_diff, 3), _round(ret5), above_pct),
                "series": [_round(v, 3) for v in share.iloc[-SERIES_DAYS:]],
            })
        rows.sort(key=lambda r: -(r["share"] or 0))
        out_layers[layer] = rows
    return {
        "asOf": latest,
        "dates": dates[-SERIES_DAYS:],
        "sessions": len(dates),
        "realValueFrom": real_dates[0] if real_dates else None,
        "events": events_between(dates[-SERIES_DAYS:][0], latest),
        "layers": out_layers,
    }


def main(data_dir=None):
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if data_dir is None:
        data_dir = os.path.join(base_dir, "docs", "data")
    groups = group_maps(
        _load_json(os.path.join(data_dir, "stock_info.json"), {}),
        _load_json(os.path.join(data_dir, "concept", "stock_concepts.json"), []),
        _load_json(os.path.join(base_dir, "docs", "assets", "industry-seed.json"), None),
    )
    frames = {m: load_market(data_dir, m) for m in MARKETS}
    both = [f for f in frames.values() if not f.empty]
    if both:
        common = set.intersection(*(set(f["date"]) for f in both)) if len(both) == 2 else set(both[0]["date"])
        combined = pd.concat(both)
        frames["all"] = combined[combined["date"].isin(common)]
    for market, frame in frames.items():
        payload = build(frame, groups)
        if payload is None:
            print(f"[{market}] no price data, skipped")
            continue
        payload["market"] = market
        _write_json(os.path.join(data_dir, "rotation", f"{market}.json"), payload)
        counts = {k: len(v) for k, v in payload["layers"].items()}
        print(f"[{market}] {payload['asOf']}: {payload['sessions']} session(s), groups {counts}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data-dir", default=None, help="defaults to docs/data")
    main(parser.parse_args().data_dir)
