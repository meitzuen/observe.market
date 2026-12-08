// 布林通道回測選股：純計算，不碰 DOM，方便在 node 裡做單元測試。
//
// 名詞
// - 中軌 = 月線 = N 日收盤簡單平均（預設 20 日）
// - 上軌 / 下軌 = 中軌 ± K × N 日收盤標準差（母體標準差，預設 K = 2）
// - 上半通道 = 中軌 ≤ 收盤 ≤ 上軌；下半通道 = 下軌 ≤ 收盤 < 中軌
//
// 「回測」：在觀察期間內，股價碰到所在半通道的邊界，但收盤守在半通道內。
// 半通道寬 = 上緣 − 下緣（= 1 倍 K 個標準差，會隨股票波動自動縮放）。
// - 支撐回測（回測下緣）：最低價 ≤ 下緣 + 容許 × 半通道寬，且收盤 ≥ 下緣
//   上半通道的下緣是月線，下半通道的下緣是下軌。
// - 壓力測試（測上緣）：最高價 ≥ 上緣 − 容許 × 半通道寬，且收盤 ≤ 上緣
//   上半通道的上緣是上軌，下半通道的上緣是月線。
// 一次回測之後，收盤要先離開邊界至少「拉開」× 半通道寬，再碰到邊界才算下一次；
// 貼著邊界走的那幾天只算一次。
(function (root) {
  "use strict";

  const DEFAULTS = {
    period: 20, // 布林週期（月線）
    k: 2, // 標準差倍數
    lookback: 20, // 觀察期間（交易日，含最後一天）
    tolerance: 0.1, // 觸碰容許：半通道寬的比例
    rebound: 0.3, // 兩次回測之間至少拉開：半通道寬的比例
    minTests: 2, // 至少回測次數
    minInZone: 0.6, // 觀察期間收盤落在同一半通道的最低比例
    mode: "support", // support | resistance | either
  };

  function round(x, d) {
    const p = Math.pow(10, d);
    return Math.round(x * p) / p;
  }

  // 每天的布林值；前 period-1 天沒有值（null）。
  function bands(closes, period, k) {
    const out = new Array(closes.length).fill(null);
    for (let i = period - 1; i < closes.length; i++) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += closes[j];
      const mid = sum / period;
      let v = 0;
      for (let j = i - period + 1; j <= i; j++) v += (closes[j] - mid) ** 2;
      const sd = Math.sqrt(v / period);
      out[i] = { mid, upper: mid + k * sd, lower: mid - k * sd, sd };
    }
    return out;
  }

  // "upper" | "lower" | "above"（超過上軌）| "below"（跌破下軌）
  function zoneOf(close, b) {
    if (close > b.upper) return "above";
    if (close >= b.mid) return "upper";
    if (close >= b.lower) return "lower";
    return "below";
  }

  function edges(zone, b) {
    const e =
      zone === "upper"
        ? { floor: b.mid, ceil: b.upper }
        : { floor: b.lower, ceil: b.mid };
    e.width = e.ceil - e.floor;
    return e;
  }

  // 每天的狀態：touch = 碰到邊界且收盤守住；away = 收盤已離開邊界夠遠。
  function supportState(bar, zone, b, o) {
    const { floor, width } = edges(zone, b);
    return {
      touch: bar.low <= floor + o.tolerance * width && bar.close >= floor,
      away: bar.close >= floor + o.rebound * width,
    };
  }

  function resistanceState(bar, zone, b, o) {
    const { ceil, width } = edges(zone, b);
    return {
      touch: bar.high >= ceil - o.tolerance * width && bar.close <= ceil,
      away: bar.close <= ceil - o.rebound * width,
    };
  }

  // states: [{touch, away} | null]，null 代表那天不在同一半通道（不算、也不重新計數）。
  // 回傳每次回測的日期。碰到後要先出現 away 的一天，下一次 touch 才算新的一次。
  function countEpisodes(states, dates) {
    const out = [];
    let armed = true;
    for (let i = 0; i < states.length; i++) {
      const st = states[i];
      if (!st) continue;
      if (st.touch) {
        if (armed) {
          out.push(dates[i]);
          armed = false;
        }
      } else if (st.away) {
        armed = true;
      }
    }
    return out;
  }

  // bars: 依日期由舊到新 [{date, open, high, low, close, volume}]
  // 回傳 null 代表資料不足；否則回傳這檔股票在最後一天的分析結果。
  function analyze(bars, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const need = o.period + o.lookback - 1;
    if (!bars || bars.length < need) return null;
    const closes = bars.map((b) => b.close);
    const bb = bands(closes, o.period, o.k);
    const last = bars.length - 1;
    const lastBand = bb[last];
    const zone = zoneOf(bars[last].close, lastBand);
    if (zone !== "upper" && zone !== "lower") {
      return { zone, qualified: false };
    }

    const from = bars.length - o.lookback;
    const sup = [];
    const res = [];
    const dates = [];
    let inZone = 0;
    for (let i = from; i <= last; i++) {
      const bar = bars[i];
      const b = bb[i];
      const z = zoneOf(bar.close, b);
      dates.push(bar.date);
      if (z !== zone) {
        sup.push(null);
        res.push(null);
        continue;
      }
      inZone++;
      sup.push(supportState(bar, zone, b, o));
      res.push(resistanceState(bar, zone, b, o));
    }
    const supportDates = countEpisodes(sup, dates);
    const resistanceDates = countEpisodes(res, dates);
    const tests =
      o.mode === "resistance"
        ? resistanceDates.length
        : o.mode === "either"
          ? supportDates.length + resistanceDates.length
          : supportDates.length;
    const inZoneRatio = inZone / o.lookback;

    const firstClose = bars[from].close;
    const width = lastBand.mid > 0 ? (lastBand.upper - lastBand.lower) / lastBand.mid : 0;
    const span = lastBand.upper - lastBand.lower;
    const pctB = span > 0 ? (bars[last].close - lastBand.lower) / span : 0.5;
    const lastTest = [...supportDates, ...resistanceDates].sort().pop() || null;

    return {
      zone,
      qualified: tests >= o.minTests && inZoneRatio >= o.minInZone,
      tests,
      supportTests: supportDates.length,
      resistanceTests: resistanceDates.length,
      supportDates,
      resistanceDates,
      lastTest,
      inZone,
      inZoneRatio,
      close: bars[last].close,
      mid: round(lastBand.mid, 2),
      upper: round(lastBand.upper, 2),
      lower: round(lastBand.lower, 2),
      pctB: round(pctB, 3),
      bandwidth: round(width * 100, 2),
      periodReturn: firstClose > 0 ? round(((bars[last].close - firstClose) / firstClose) * 100, 2) : 0,
    };
  }

  // snapshots: 依日期由舊到新 [{date, rows: daily_price 陣列}]
  // 把全市場每日快照轉成每檔股票的 K 線序列，只保留每天都有有效價格的股票。
  function seriesFromSnapshots(snapshots) {
    const n = snapshots.length;
    const map = new Map();
    snapshots.forEach((snap, di) => {
      for (const r of snap.rows || []) {
        const ok = [r.open, r.high, r.low, r.close].every(
          (x) => typeof x === "number" && x > 0,
        );
        if (!ok) continue;
        let s = map.get(r.id);
        if (!s) {
          s = { id: r.id, name: r.name, bars: [], lastIdx: -1 };
          map.set(r.id, s);
        }
        if (s.lastIdx !== di - 1) {
          // 中間缺一天 → 序列不連續，整檔跳過
          s.broken = true;
        }
        s.lastIdx = di;
        s.name = r.name || s.name;
        s.bars.push({
          date: snap.date,
          open: r.open,
          high: r.high,
          low: r.low,
          close: r.close,
          volume: r.volume || 0,
        });
      }
    });
    const out = [];
    for (const s of map.values()) {
      if (s.broken || s.bars.length !== n) continue;
      out.push({ id: s.id, name: s.name, bars: s.bars });
    }
    return out;
  }

  function avgVolume(bars, days) {
    const slice = bars.slice(-days);
    if (!slice.length) return 0;
    return slice.reduce((a, b) => a + (b.volume || 0), 0) / slice.length;
  }

  const api = {
    DEFAULTS,
    bands,
    zoneOf,
    countEpisodes,
    analyze,
    seriesFromSnapshots,
    avgVolume,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Bollinger = api;
})(typeof window !== "undefined" ? window : globalThis);
