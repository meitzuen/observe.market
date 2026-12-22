// 股本分類（docs/capital.html）與個股名片（docs/stock.html）共用的股本分級與篩選。
// 純函式，node 單元測試也用這支。
(function (root) {
  "use strict";

  // 分級規則：< 10 億小型、10～100 億中型、> 100 億大型
  const SIZES = [
    { key: "large", label: "大型股", rule: "股本大於 100 億" },
    { key: "mid", label: "中型股", rule: "股本 10～100 億" },
    { key: "small", label: "小型股", rule: "股本小於 10 億" },
  ];
  const MARKETS = { twse: "上市", tpex: "上櫃", emerging: "興櫃" };

  function sizeOf(yi) {
    if (typeof yi !== "number" || !isFinite(yi)) return null;
    if (yi < 10) return "small";
    return yi <= 100 ? "mid" : "large";
  }

  function sizeLabel(yi) {
    const key = sizeOf(yi);
    return key ? SIZES.find((s) => s.key === key).label : null;
  }

  // profiles: company-profile.json 的 stocks；info: stock_info.json；prices: { id: { close, pct, market } }
  // 市場別以當日行情為準：stock_info 可能還把剛轉上市櫃的股票記成興櫃
  function buildRows(profiles, info, prices) {
    const rows = [];
    for (const [id, p] of Object.entries(profiles || {})) {
      const size = sizeOf(p.capital);
      if (!size) continue;
      const price = (prices || {})[id] || {};
      rows.push({
        id,
        name: p.name,
        industry: p.industry || "其他",
        chain: p.chain || "",
        oneLine: p.oneLine || "",
        capital: p.capital,
        size,
        market: price.market || ((info || {})[id] || {}).type || "",
        close: price.close ?? null,
        pct: price.pct ?? null,
      });
    }
    return rows;
  }

  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, "").replaceAll("臺", "台");

  // opts: { size, market: "all"|"twse"|"tpex"|"emerging", industry, query }
  function filterRows(rows, opts) {
    const q = norm(opts.query);
    return rows.filter(
      (r) =>
        (!opts.size || r.size === opts.size) &&
        (!opts.market || opts.market === "all" || r.market === opts.market) &&
        (!opts.industry || r.industry === opts.industry) &&
        (!q || [r.id, r.name, r.industry, r.chain, r.oneLine].some((v) => norm(v).includes(q))),
    );
  }

  // 檔數、上漲／下跌家數與等權平均漲跌幅（沒有股價的不列入平均）
  function summarize(rows) {
    const priced = rows.filter((r) => typeof r.pct === "number");
    return {
      count: rows.length,
      up: priced.filter((r) => r.pct > 0).length,
      down: priced.filter((r) => r.pct < 0).length,
      avg: priced.length ? priced.reduce((t, r) => t + r.pct, 0) / priced.length : null,
    };
  }

  // 依產業分組，檔數多的在前
  function byIndustry(rows) {
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r.industry)) groups.set(r.industry, []);
      groups.get(r.industry).push(r);
    }
    return [...groups]
      .map(([name, list]) => ({ name, ...summarize(list) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-Hant"));
  }

  const api = { SIZES, MARKETS, sizeOf, sizeLabel, buildRows, filterRows, summarize, byIndustry };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Capital = api;
})(typeof window !== "undefined" ? window : this);
