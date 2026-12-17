(function (root) {
  "use strict";

  // Four digits, not starting with 00: excludes ETFs/ETNs, warrants and
  // preferred shares (same rule as src/strategy_common.is_common_stock).
  function isCommonStock(id) {
    return /^[1-9]\d{3}$/.test(String(id));
  }

  // A row's own move vs the exchange's reference price. Unlike close-to-close
  // between our rows, it is not inflated by a missing day in the data. On an
  // ex-rights/dividend day the exchanges publish no change (0 while the close
  // differs from the previous close); that day is left out rather than
  // counted as a fake drop. Returns null when the day should be skipped.
  function dayReturn(prev, cur) {
    const pct = cur.change_percent;
    const raw = prev && prev.close > 0 ? cur.close / prev.close - 1 : null;
    if (Number.isFinite(pct)) {
      const exRights = pct === 0 && cur.change === 0 && raw != null && Math.abs(raw) > 0.005;
      return exRights ? null : pct / 100;
    }
    return raw;
  }

  // points: [{date, close, change, change_percent, volume}] sorted by date.
  function computeStats(points) {
    if (points.length < 2) return null;
    const returns = [];
    for (let i = 1; i < points.length; i++) {
      const r = dayReturn(points[i - 1], points[i]);
      if (r != null && Number.isFinite(r)) returns.push(r);
    }
    if (!returns.length) return null;
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / returns.length;
    const dailyStd = Math.sqrt(variance);
    const closes = points.map((p) => p.close);
    const amounts = points.map((p) => (p.volume > 0 ? p.close * p.volume : 0));
    return {
      dailyStd: dailyStd * 100,
      annualStd: dailyStd * Math.sqrt(252) * 100,
      periodReturn: (closes[closes.length - 1] / closes[0] - 1) * 100,
      meanPrice: closes.reduce((a, b) => a + b, 0) / closes.length,
      avgAmount: amounts.reduce((a, b) => a + b, 0) / amounts.length,
    };
  }

  // The `n` most recent dates (or all of them) from a sorted list.
  function lastNDates(dates, n) {
    const sorted = [...dates].sort();
    return sorted.slice(Math.max(0, sorted.length - n));
  }

  const api = { isCommonStock, dayReturn, computeStats, lastNDates };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Volatility = api;
})(typeof window !== "undefined" ? window : globalThis);
