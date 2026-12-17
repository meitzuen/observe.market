"""VCP (Volatility Contraction Pattern) screener.

Implements a simplified version of Mark Minervini's VCP screen:

1. Detect swing highs/lows in each stock's recent daily history using a
   percentage-based zigzag (so noise below ``ZIGZAG_PCT`` is ignored).
2. Turn the swing points into a sequence of pullback "legs" (swing high ->
   next swing low) and measure how deep each pullback is.
3. A genuine VCP shows a series of pullbacks that get shallower over time
   (each contraction smaller than the last), with trading volume drying up
   as the base tightens, while price stays near its recent high and above
   its 50-day moving average. This is a hard filter: only the latest 2-4
   legs that each get shallower (10% tolerance) count, and the last one
   must be at most ``MAX_LAST_CONTRACTION`` percent deep.
4. Combine those signals into a single 0-100 score so the results can be
   sorted/filtered on the front-end instead of a hard pass/fail cut.

5. Minervini's trend template is a hard filter (everything except relative
   strength, which needs a market-wide ranking):
   close > MA50 > MA150 > MA200, MA200 rising over the last month, close at
   least 30% above its 52-week low and within 25% of its 52-week high.
   It needs ``TEMPLATE_MIN_BARS`` bars, so younger listings are skipped.
6. Only common stocks with turnover >= ``strategy_common.MIN_AMOUNT``.

Consumes ``docs/data/{market}/stock_history/{id}.json`` (produced by
``build_stock_history.py``) and writes
``docs/data/{market}/vcp/{date}.json``.
"""

import argparse

import strategy_common as sc

TYPES = ("vcp",)

# How many trailing trading days of history to analyse (roughly 6 months).
LOOKBACK_DAYS = 130
# Minimum number of daily bars required before we even attempt an analysis.
MIN_POINTS = 30
# Percentage reversal required for the zigzag to record a new swing point.
ZIGZAG_PCT = 4.0
# A stock needs at least this many completed pullback legs to be considered.
MIN_CONTRACTIONS = 2
# At most this many of the latest legs form the base (a classic VCP has 2-4).
MAX_CONTRACTIONS = 4
# Each leg may be at most this much deeper than the one before it and still
# count as "contracting" (10% tolerance, e.g. 8% after 7.5% is fine).
CONTRACTION_TOLERANCE = 1.1
# The last pullback must be this tight (%) - otherwise it is not a coil yet.
MAX_LAST_CONTRACTION = 12.0
# Only keep candidates scoring at least this well.
MIN_SCORE = 30
# Cap the output file size to the best candidates.
MAX_RESULTS = 300

# Trend template (Minervini). 200-day MA plus a 20-day slope check.
MA_SLOPE_DAYS = 20
TEMPLATE_MIN_BARS = 200 + MA_SLOPE_DAYS
YEAR_BARS = 250
MIN_ABOVE_52W_LOW = 1.30  # close >= 1.3 x 52-week low
MIN_OF_52W_HIGH = 0.75  # close >= 0.75 x 52-week high


def _sma(values, n, end=None):
    end = len(values) if end is None else end
    window = values[end - n : end]
    return sum(window) / n if len(window) == n else None


def trend_template(points):
    """Return the trend-template checks for the last bar, or None if too short."""
    if len(points) < TEMPLATE_MIN_BARS:
        return None
    closes = [p["close"] for p in points]
    year = points[-YEAR_BARS:]
    close = closes[-1]
    ma50 = _sma(closes, 50)
    ma150 = _sma(closes, 150)
    ma200 = _sma(closes, 200)
    ma200_prev = _sma(closes, 200, len(closes) - MA_SLOPE_DAYS)
    low52 = min(p["low"] for p in year)
    high52 = max(p["high"] for p in year)
    checks = {
        "above_ma150_200": close > ma150 and close > ma200,
        "ma150_above_ma200": ma150 > ma200,
        "ma200_rising": ma200 > ma200_prev,
        "ma50_above_ma150_200": ma50 > ma150 and ma50 > ma200,
        "above_ma50": close > ma50,
        "above_52w_low": close >= MIN_ABOVE_52W_LOW * low52,
        "near_52w_high": close >= MIN_OF_52W_HIGH * high52,
    }
    return {
        "passed": all(checks.values()),
        "ma150": round(ma150, 2),
        "ma200": round(ma200, 2),
        "pct_above_52w_low": round((close / low52 - 1) * 100, 1),
        "pct_below_52w_high": round((1 - close / high52) * 100, 1),
    }


def zigzag(highs, lows, pct_threshold=ZIGZAG_PCT):
    """Return alternating swing points as a list of (index, price, 'H'|'L').

    Uses a percentage-reversal zigzag: price must move ``pct_threshold``%
    away from the running extreme before a swing point is confirmed.
    """
    n = len(highs)
    if n == 0:
        return []

    pivots = []
    direction = None  # None, 'up', 'down'
    extreme_idx = 0
    extreme_price = highs[0]

    for i in range(1, n):
        if direction is None:
            up_move = (highs[i] - extreme_price) / extreme_price * 100
            down_move = (extreme_price - lows[i]) / extreme_price * 100
            if up_move >= pct_threshold:
                direction = "up"
                extreme_idx, extreme_price = i, highs[i]
            elif down_move >= pct_threshold:
                direction = "down"
                extreme_idx, extreme_price = i, lows[i]
        elif direction == "up":
            if highs[i] > extreme_price:
                extreme_idx, extreme_price = i, highs[i]
            drop = (extreme_price - lows[i]) / extreme_price * 100
            if drop >= pct_threshold:
                pivots.append((extreme_idx, extreme_price, "H"))
                direction = "down"
                extreme_idx, extreme_price = i, lows[i]
        elif direction == "down":
            if lows[i] < extreme_price:
                extreme_idx, extreme_price = i, lows[i]
            rise = (highs[i] - extreme_price) / extreme_price * 100
            if rise >= pct_threshold:
                pivots.append((extreme_idx, extreme_price, "L"))
                direction = "up"
                extreme_idx, extreme_price = i, highs[i]

    # Record the still-forming swing at the end of the series too, so the
    # most recent high/low is available even if it hasn't reversed yet.
    if direction == "up":
        pivots.append((extreme_idx, extreme_price, "H"))
    elif direction == "down":
        pivots.append((extreme_idx, extreme_price, "L"))

    return pivots


def build_contractions(pivots):
    """Turn swing points into completed High->Low pullback legs, oldest first.

    Returns ``(legs, swing_highs)`` where ``legs`` is a list of
    ``(start_index, depth_pct)`` for each High that is followed by a Low,
    and ``swing_highs`` is every High pivot (including the newest one even
    if no pullback has completed yet, so callers can still read the
    current pivot/resistance price).
    """
    swing_highs = [p for p in pivots if p[2] == "H"]
    legs = []
    for i, (idx, price, kind) in enumerate(pivots):
        if kind != "H":
            continue
        # Find the next Low after this High.
        for j in range(i + 1, len(pivots)):
            nxt = pivots[j]
            if nxt[2] == "L":
                depth = (price - nxt[1]) / price * 100 if price else 0
                legs.append((idx, round(depth, 2)))
                break
    return legs, swing_highs


def contracting_tail(depths):
    """Longest run of the latest legs where each is shallower than the one
    before it (within CONTRACTION_TOLERANCE), capped at MAX_CONTRACTIONS.

    Counting back from the newest leg keeps only the base that is actually
    tightening now; an older, deeper leg after a shallower one ends the run.
    """
    if not depths:
        return []
    start = len(depths) - 1
    while start > 0 and len(depths) - start < MAX_CONTRACTIONS:
        if depths[start] <= depths[start - 1] * CONTRACTION_TOLERANCE:
            start -= 1
        else:
            break
    return depths[start:]


def compute_score(contractions, volume_ratio, distance_to_pivot, above_ma50):
    """Weighted 0-100 quality score for how "VCP-like" the setup looks."""
    score = 0.0
    n = len(contractions)

    # More confirmed contraction legs (up to MAX_CONTRACTIONS) = more convincing base. Max 20.
    score += min(n, MAX_CONTRACTIONS) / MAX_CONTRACTIONS * 20

    # Each leg should be shallower than the previous one (10% tolerance). Max 25.
    pairs = list(zip(contractions, contractions[1:]))
    if pairs:
        good = sum(1 for a, b in pairs if b <= a * 1.1)
        score += (good / len(pairs)) * 25

    # Tighter final pullback = closer to a breakout. Ideal <=8%, fades to 0 at 25%. Max 20.
    tight_pct = contractions[-1] if contractions else 100
    score += max(0.0, 1 - tight_pct / 25) * 20

    # Volume should be drying up in the latest leg vs the first leg. Max 15.
    if volume_ratio is not None:
        vr = max(0.0, min(1.2, volume_ratio))
        score += max(0.0, (1.2 - vr) / 1.2) * 15

    # Price coiling just under (or already through) the pivot high. Max 10.
    if distance_to_pivot is not None:
        if distance_to_pivot < 0:
            score += 10
        else:
            score += max(0.0, 1 - distance_to_pivot / 12) * 10

    # Trend confirmation: trading above the 50-day moving average. Max 10.
    if above_ma50:
        score += 10

    return round(min(100.0, score), 1)


def analyze_stock(points):
    """Run the VCP analysis on one stock's history points.

    ``points`` is a chronologically sorted list of
    ``{date, open, high, low, close, volume}`` dicts.
    Returns a result dict, or None if the stock doesn't qualify.
    """
    points = [
        p for p in points if p.get("high") is not None and p.get("low") is not None
    ]
    if len(points) < MIN_POINTS:
        return None

    template = trend_template(points)
    if template is None or not template["passed"]:
        return None

    points = points[-LOOKBACK_DAYS:]
    highs = [p["high"] for p in points]
    lows = [p["low"] for p in points]
    closes = [p["close"] for p in points]
    volumes = [p.get("volume") or 0 for p in points]

    pivots = zigzag(highs, lows)
    legs, swing_highs = build_contractions(pivots)
    if len(legs) < MIN_CONTRACTIONS:
        return None

    # Keep only the latest legs that really contract, each shallower than
    # the last; a base whose latest legs widen again is not a VCP.
    tail = contracting_tail([depth for _, depth in legs])
    if len(tail) < MIN_CONTRACTIONS or tail[-1] > MAX_LAST_CONTRACTION:
        return None
    legs = legs[-len(tail):]
    contractions = tail

    # Pivot (resistance) price = most recent confirmed swing high.
    _pivot_idx, pivot_price, _ = swing_highs[-1]
    close = closes[-1]
    distance_to_pivot = (
        round((pivot_price - close) / pivot_price * 100, 2) if pivot_price else None
    )

    # Volume dry-up: compare avg volume around the first vs last analysed leg.
    volume_ratio = None
    if len(legs) >= 2:
        first_idx = legs[0][0]
        last_idx = legs[-1][0]
        window = 5
        early_vols = volumes[max(0, first_idx - window) : first_idx + window + 1]
        late_vols = volumes[max(0, last_idx - window) : last_idx + window + 1]
        early_avg = sum(early_vols) / len(early_vols) if early_vols else 0
        late_avg = sum(late_vols) / len(late_vols) if late_vols else 0
        if early_avg > 0:
            volume_ratio = round(late_avg / early_avg, 3)

    ma50 = (
        round(sum(closes[-50:]) / len(closes[-50:]), 2) if len(closes) >= 50 else None
    )
    above_ma50 = ma50 is not None and close > ma50

    period_high = max(highs)
    period_low = min(lows)
    pct_from_period_high = (
        round((period_high - close) / period_high * 100, 2) if period_high else None
    )
    pct_from_period_low = (
        round((close - period_low) / period_low * 100, 2) if period_low else None
    )

    is_decreasing = (
        all(b <= a * 1.1 for a, b in zip(contractions, contractions[1:]))
        if len(contractions) > 1
        else True
    )

    score = compute_score(contractions, volume_ratio, distance_to_pivot, above_ma50)

    return {
        "close": close,
        "volume": volumes[-1],
        "pivot_price": round(pivot_price, 2),
        "distance_to_pivot": distance_to_pivot,
        "contractions": contractions,
        "num_contractions": len(contractions),
        "last_contraction_pct": contractions[-1],
        "is_decreasing": is_decreasing,
        "volume_ratio": volume_ratio,
        "ma50": ma50,
        "above_ma50": above_ma50,
        "pct_from_period_high": pct_from_period_high,
        "pct_from_period_low": pct_from_period_low,
        "period_days": len(points),
        "ma150": template["ma150"],
        "ma200": template["ma200"],
        "pct_above_52w_low": template["pct_above_52w_low"],
        "pct_below_52w_high": template["pct_below_52w_high"],
        "score": score,
    }


def scan(md, date, ctx=None):
    results = []
    for stock in md.day_rows(date):
        if not sc.is_liquid(stock):
            continue
        points = md.history(stock["id"], date, YEAR_BARS + MA_SLOPE_DAYS)
        if not points:
            continue
        analysis = analyze_stock(points)
        if analysis is None or analysis["score"] < MIN_SCORE:
            continue
        results.append({"id": stock["id"], "name": stock["name"], **analysis})
    results.sort(key=lambda r: r["score"], reverse=True)
    return {"vcp": results[:MAX_RESULTS]}


if __name__ == "__main__":
    import sys

    parser = argparse.ArgumentParser(
        description="Run VCP (Volatility Contraction Pattern) strategy."
    )
    parser.add_argument("--date_str", type=str, help="Date string in YYYY-MM-DD format")
    parser.add_argument("--backfill", action="store_true", help="重算所有歷史日期")
    args = parser.parse_args()
    sc.run([sys.modules[__name__]], args.date_str, args.backfill)
