const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../../../docs/assets/industry-research.js");
const data = require("../../../docs/assets/industry-research.json");

const STOCKS = [
  { code: "2330", name: "台積電", industry: "foundry", business: "晶圓代工", products: "CoWoS", competitors: ["Samsung Foundry"] },
  { code: "3037", name: "欣興", industry: "pcb", business: "載板", products: "ABF 載板", competitors: ["Ibiden"] },
];

test("filterStocks by industry and query", () => {
  assert.equal(R.filterStocks(STOCKS, {}).length, 2);
  assert.deepEqual(R.filterStocks(STOCKS, { industry: "pcb" }).map((s) => s.code), ["3037"]);
  assert.deepEqual(R.filterStocks(STOCKS, { query: "abf" }).map((s) => s.code), ["3037"]);
  assert.deepEqual(R.filterStocks(STOCKS, { query: "samsung foundry" }).map((s) => s.code), ["2330"]);
  assert.deepEqual(R.filterStocks(STOCKS, { industry: "foundry", query: "ibiden" }), []);
});

test("groupByIndustry keeps data order", () => {
  const g = R.groupByIndustry(STOCKS);
  assert.deepEqual(Object.keys(g), ["foundry", "pcb"]);
});

test("safeUrl only allows http(s)", () => {
  assert.equal(R.safeUrl("https://a.b/c"), "https://a.b/c");
  assert.equal(R.safeUrl("javascript:alert(1)"), "");
  assert.equal(R.safeUrl(""), "");
});

test("validate flags bad rows", () => {
  const bad = { industries: [{ id: "x", name: "X", definition: "d", chain: {}, taiwan: [], change: [] }], stocks: [{ code: "12", industry: "y", competitors: [] }] };
  const errs = R.validate(bad);
  assert.ok(errs.some((e) => e.includes("bad code")));
  assert.ok(errs.some((e) => e.includes("unknown industry")));
  assert.ok(errs.some((e) => e.includes("competitors")));
});

test("bundled research file is valid and covers 57 stocks", () => {
  assert.deepEqual(R.validate(data), []);
  assert.equal(data.stocks.length, 57);
  for (const i of data.industries) {
    for (const t of i.taiwan) assert.ok(t.source && t.year, `${i.id}: every figure needs a source and year`);
  }
});
