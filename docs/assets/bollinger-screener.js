// 每個訊號獨立計算，資料不足用 null，避免把無法比較的股票標成新增。
(function (root) {
  "use strict";
  const B = typeof module !== "undefined" ? require("./bollinger.js") : root.Bollinger;
  const labels = {
    squeeze: "布林收斂",
    breakout: "帶量突破",
    ride: "沿上軌走",
    pullback: "縮量回踩",
    rebound: "下軌反彈",
  };
  const defaults = {
    period: 20, k: 2, widthMode: "rank", rankLimit: 20, widthLimit: 5,
    near: 2, breakoutRatio: 1.5, pullbackRatio: 0.8,
    minAmount: 5000, minVolume: 0, minPrice: 0, maxPrice: Infinity, minSlope: -Infinity,
    commonOnly: true,
  };

  // 60 個完整帶寬 + 突破前 5 日 + 比較前一日訊號。量比固定使用含當日的 20 日均量。
  const historySize = (period) => period - 1 + 60 + 5 + 1;

  // 同值並列最前名。只取截至該日的 60 筆，不能拿選定日的排名回填前 5 日。
  function rankAt(widths, i) {
    if (i < 59 || widths[i - 59] == null) return null;
    let rank = 1;
    for (let j = i - 59; j < i; j++) if (widths[j] < widths[i]) rank++;
    return rank * 100 / 60;
  }

  function analyze(bars, options) {
    const o = { ...defaults, ...options };
    if (bars.length < Math.max(20, o.period + 1)) return null;
    const bands = B.bands(bars.map((b) => b.close), o.period, o.k);
    const widths = bands.map((b) => b && (b.upper - b.lower) / b.mid * 100);
    function narrow(i) {
      if (widths[i] == null) return null;
      if (o.widthMode === "fixed") return widths[i] <= o.widthLimit;
      const rank = rankAt(widths, i);
      return rank == null ? null : rank <= o.rankLimit;
    }
    function nearUpper(i) {
      const b = bands[i];
      return b.upper > b.mid && bars[i].close >= Math.max(b.mid, b.upper * (1 - o.near / 100));
    }
    function day(i) {
      if (i < 19 || !bands[i - 1]) return null;
      const { close, low, volume } = bars[i];
      const prev = bars[i - 1].close;
      const { upper, mid, lower } = bands[i];
      const prior = bands[i - 1];
      // 同一個移動窗口只替換一個收盤價，避免走平時因浮點加總順序判成上升。
      const midSlope = (close - bars[i - o.period].close) / (prior.mid * o.period) * 100;
      const avg = B.avgVolume(bars.slice(i - 19, i + 1), 20);
      const ratio = avg ? volume / avg : 0;
      const amount = close * volume / 10000;
      const eligible = volume > 0 && amount >= o.minAmount && avg / 1000 >= o.minVolume &&
        close >= o.minPrice && close <= o.maxPrice && midSlope >= o.minSlope;
      const tight = narrow(i);
      const hits = bands[i - 4] ? [0, 1, 2, 3, 4].filter((d) => nearUpper(i - d)).length : null;
      const breakout = prev <= prior.upper && close > upper && widths[i] > widths[i - 1] &&
        ratio >= o.breakoutRatio;
      const signals = {
        squeeze: tight == null ? null : tight && midSlope >= 0 && nearUpper(i) && close <= upper,
        breakout,
        ride: hits == null ? null : hits >= 3 && midSlope > 0 && upper > prior.upper,
        pullback: prev > prior.mid && midSlope > 0 && low <= mid && close >= mid &&
          close <= upper && ratio <= o.pullbackRatio,
        rebound: prev < prior.lower && close >= lower && close > prev,
      };
      return {
        signals, eligible, close, upper, mid, lower, midSlope, ratio, amount, avgVol: avg / 1000,
        bandwidth: widths[i], rank: rankAt(widths, i), hits,
        change: bars[i].change_percent ?? (close / prev - 1) * 100,
      };
    }
    const last = bars.length - 1;
    const today = day(last);
    if (!today.eligible) return null;
    const modes = Object.keys(labels).filter((key) => today.signals[key]);
    if (!modes.length) return null;
    const yesterday = day(last - 1);
    const previous = Object.keys(labels).filter((key) => yesterday?.eligible && yesterday.signals[key]);
    const added = modes.filter((key) => yesterday && (!yesterday.eligible || yesterday.signals[key] === false));
    const recent = today.signals.breakout && [1, 2, 3, 4, 5].find((d) => narrow(last - d));
    const lastSqueeze = recent ? {
      date: bars[last - recent].date,
      bandwidth: widths[last - recent],
      rank: rankAt(widths, last - recent),
    } : null;
    const start = Math.max(o.period - 1, bars.length - 60);
    const chart = bands.slice(start).map((b, j) => ({ ...b, close: bars[start + j].close, date: bars[start + j].date }));
    return { ...today, modes, previous, added, chart, lastSqueeze, afterSqueeze: !!lastSqueeze };
  }

  // 快照依日期升冪。只取截至所選日連續有效的資料，停牌或缺價後重新累積。
  function scan(snapshots, options) {
    const o = { ...defaults, ...options };
    const series = new Map();
    for (const { date, rows } of snapshots) {
      const valid = new Set();
      for (const row of rows) {
        const id = String(row.id);
        if (o.commonOnly && !/^(?!00)\d{4}$/.test(id)) continue;
        if (valid.has(id) || ![row.open, row.high, row.low, row.close].every((v) => Number.isFinite(v) && v > 0)
          || !Number.isFinite(row.volume) || row.volume < 0) continue;
        valid.add(id);
        if (!series.has(id)) series.set(id, []);
        series.get(id).push({ date, close: row.close, low: row.low, volume: row.volume,
          change_percent: row.change_percent, name: row.name });
      }
      for (const id of series.keys()) if (!valid.has(id)) series.delete(id);
    }
    const results = [];
    for (const [id, bars] of series) {
      const r = analyze(bars, o);
      if (r) results.push({ id, name: bars.at(-1).name || id, ...r });
    }
    return results;
  }

  const api = { labels, defaults, historySize, rankAt, analyze, scan };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.BollingerScreener = api;
})(typeof window !== "undefined" ? window : globalThis);
