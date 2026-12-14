(function (root) {
  "use strict";

  // Pure helpers for industry-research.html. Loaded as window.IndustryResearch.

  function norm(s) {
    return String(s == null ? "" : s).toLowerCase().replace(/\s+/g, "");
  }

  // Stocks matching an industry id ("" = all) and a free-text query over
  // code, name, business, products and competitors.
  function filterStocks(stocks, opts) {
    const o = opts || {};
    const q = norm(o.query);
    return (stocks || []).filter((s) => {
      if (o.industry && s.industry !== o.industry) return false;
      if (!q) return true;
      const hay = norm([s.code, s.name, s.business, s.products, (s.competitors || []).join(" ")].join(" "));
      return hay.includes(q);
    });
  }

  // { industryId: [stock, ...] } in data order.
  function groupByIndustry(stocks) {
    const out = {};
    for (const s of stocks || []) (out[s.industry] = out[s.industry] || []).push(s);
    return out;
  }

  // Problems in a research file: unknown industry ids, duplicate codes,
  // missing fields. Empty array = valid.
  function validate(data) {
    const errs = [];
    const ids = new Set((data.industries || []).map((i) => i.id));
    const seen = new Set();
    for (const s of data.stocks || []) {
      if (!/^\d{4}$/.test(s.code || "")) errs.push(`bad code: ${s.code}`);
      if (seen.has(s.code)) errs.push(`duplicate code: ${s.code}`);
      seen.add(s.code);
      if (!ids.has(s.industry)) errs.push(`${s.code}: unknown industry ${s.industry}`);
      if (!s.name || !s.business || !s.products) errs.push(`${s.code}: missing field`);
      if (!Array.isArray(s.competitors) || !s.competitors.length || s.competitors.length > 3)
        errs.push(`${s.code}: competitors must be 1-3 entries`);
    }
    for (const i of data.industries || []) {
      if (!i.name || !i.definition || !i.chain || !Array.isArray(i.taiwan) || !Array.isArray(i.change))
        errs.push(`${i.id}: missing field`);
    }
    return errs;
  }

  // Only http(s) links are rendered as anchors.
  function safeUrl(u) {
    return /^https?:\/\//i.test(String(u || "")) ? String(u) : "";
  }

  const api = { filterStocks, groupByIndustry, validate, safeUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.IndustryResearch = api;
})(typeof window !== "undefined" ? window : globalThis);
