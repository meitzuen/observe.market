(function (root) {
  "use strict";

  // The ranking API answers in snake_case (stock_no, top4_sum_roe); the page
  // reads camelCase (stockNo, top4SumRoe). Accept either, so a change on one
  // side does not blank the table again.
  function toCamel(key) {
    return String(key).replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  }

  function camelRow(row) {
    const out = {};
    Object.keys(row || {}).forEach((k) => {
      out[toCamel(k)] = row[k];
    });
    return out;
  }

  // Rows without a stock code cannot be shown or linked, so they are dropped.
  function normalizeRows(data) {
    if (!Array.isArray(data)) return [];
    return data.map(camelRow).filter((r) => r.stockNo != null && r.stockNo !== "");
  }

  const api = { toCamel, camelRow, normalizeRows };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.WantGoo = api;
})(typeof window !== "undefined" ? window : globalThis);
