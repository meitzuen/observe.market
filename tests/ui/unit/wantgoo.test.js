const test = require("node:test");
const assert = require("node:assert");
const { toCamel, normalizeRows } = require("../../../docs/assets/WantGoo.js");

test("toCamel converts snake_case keys, digits included", () => {
  assert.strictEqual(toCamel("stock_no"), "stockNo");
  assert.strictEqual(toCamel("top4_sum_roe"), "top4SumRoe");
  assert.strictEqual(toCamel("pre_year_month_revenue_diff"), "preYearMonthRevenueDiff");
  assert.strictEqual(toCamel("stockNo"), "stockNo");
});

test("normalizeRows accepts snake_case and camelCase rows", () => {
  const rows = normalizeRows([
    { stock_no: "2330", pre_month_revenue_diff: 12.5 },
    { stockNo: "2317", preMonthRevenueDiff: -3.2 },
  ]);
  assert.deepStrictEqual(rows, [
    { stockNo: "2330", preMonthRevenueDiff: 12.5 },
    { stockNo: "2317", preMonthRevenueDiff: -3.2 },
  ]);
});

test("normalizeRows drops rows without a stock code and non-arrays", () => {
  assert.deepStrictEqual(normalizeRows([{ date: "x" }, { stock_no: "" }]), []);
  assert.deepStrictEqual(normalizeRows({ error: "upstream_error" }), []);
});
