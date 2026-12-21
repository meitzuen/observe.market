// 飆股篩選（docs/surge.html）：讀 src/build_surge.py 產生的 surge/screen.json，
// 依期間、條件、組合方式篩選。純函式，node 單元測試也用這支。
(function (root) {
  "use strict";

  const KEYS = ["c1", "c2", "c3", "c4", "c5"];

  // 每個條件在期間內的彙總：次數、最近一次、最佳值（連板數／漲幅／量比取最大）
  const CONDS = {
    c1: { short: "連板", fmt: (v) => v + " 連板" },
    c2: { short: "月漲 50%", fmt: (v) => "+" + v + "%" },
    c3: { short: "季翻倍", fmt: (v) => "+" + v + "%" },
    c4: { short: "爆量長紅", fmt: (v) => v + " 倍量" },
    c5: { short: "創高多頭", fmt: (v) => "高於季線 " + v + "%" },
  };

  const PERIODS = [
    { key: "5", label: "近 5 日" },
    { key: "20", label: "近 20 日" },
    { key: "60", label: "近 60 日" },
    { key: "ytd", label: "今年" },
    { key: "all", label: "近一年" },
  ];

  // 期間起點在 data.dates 的索引（含）
  function periodStart(data, period) {
    const n = data.dates.length;
    if (period === "all") return 0;
    if (period === "ytd") {
      const i = data.dates.findIndex((d) => d >= data.year_start);
      return i < 0 ? n : i;
    }
    return Math.max(0, n - Number(period));
  }

  function summarize(stock, from) {
    const hits = {};
    for (const k of KEYS) {
      const list = ((stock.ev || {})[k] || []).filter((e) => e[0] >= from);
      if (!list.length) continue;
      let best = list[0][1];
      for (const e of list) if (e[1] != null && (best == null || e[1] > best)) best = e[1];
      hits[k] = { count: list.length, first: list[0][0], last: list[list.length - 1][0], best };
    }
    return hits;
  }

  // opts: { period, conds: ["c1", …], mode: "any"|"all", market: "all"|"twse"|"tpex", minAmount }
  function filterStocks(data, opts) {
    const from = periodStart(data, opts.period);
    const conds = opts.conds || KEYS;
    const out = [];
    if (!conds.length) return out;
    for (const s of data.stocks || []) {
      if (opts.market && opts.market !== "all" && s.market !== opts.market) continue;
      if (opts.minAmount && (s.amount20 || 0) < opts.minAmount) continue;
      const hits = summarize(s, from);
      const on = conds.filter((k) => hits[k]);
      const ok = opts.mode === "all" ? on.length === conds.length : on.length > 0;
      if (!ok) continue;
      const last = Math.max(...on.map((k) => hits[k].last));
      out.push({ ...s, hits, score: on.length, last, lastDate: data.dates[last] });
    }
    return out;
  }

  // 每個條件在期間內（套用市場與成交金額篩選後）有幾檔
  function countByCond(data, opts) {
    const from = periodStart(data, opts.period);
    const counts = Object.fromEntries(KEYS.map((k) => [k, 0]));
    for (const s of data.stocks || []) {
      if (opts.market && opts.market !== "all" && s.market !== opts.market) continue;
      if (opts.minAmount && (s.amount20 || 0) < opts.minAmount) continue;
      const hits = summarize(s, from);
      for (const k of KEYS) if (hits[k]) counts[k]++;
    }
    return counts;
  }

  // 預設排序：符合條件數多的在前，再看最近觸發日（新的在前），再看近 20 日漲幅
  function defaultSort(a, b) {
    return b.score - a.score || b.last - a.last || (b.ret20 || 0) - (a.ret20 || 0);
  }

  const api = { KEYS, CONDS, PERIODS, periodStart, summarize, filterStocks, countByCond, defaultSort };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Surge = api;
})(typeof window !== "undefined" ? window : this);
