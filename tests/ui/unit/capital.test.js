const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../../../docs/assets/capital.js");

const profiles = {
  1111: { name: "甲", industry: "水泥", capital: 100.1, chain: "上游・水泥", oneLine: "製造水泥。" },
  2222: { name: "乙", industry: "水泥", capital: 100, chain: "", oneLine: "" },
  3333: { name: "丙", industry: "半導體", capital: 10 },
  4444: { name: "丁", industry: "半導體", capital: 9.99 },
  5555: { name: "無股本", industry: "半導體", capital: null },
};
const info = { 1111: { type: "twse" }, 2222: { type: "tpex" }, 3333: { type: "tpex" }, 4444: { type: "emerging" } };
const prices = { 1111: { close: 50, pct: 2 }, 2222: { close: 20, pct: -1 }, 3333: { close: 30, pct: 0, market: "twse" } };
const rows = C.buildRows(profiles, info, prices);

test("sizeOf: 10 and 100 億 both belong to mid", () => {
  assert.deepEqual([9.99, 10, 100, 100.1].map(C.sizeOf), ["small", "mid", "mid", "large"]);
  assert.equal(C.sizeOf(null), null);
  assert.equal(C.sizeLabel(5), "小型股");
  assert.equal(C.sizeLabel(undefined), null);
});

test("buildRows: joins market and price, skips stocks without capital", () => {
  assert.deepEqual(rows.map((r) => r.id), ["1111", "2222", "3333", "4444"]);
  assert.equal(rows[0].market, "twse");
  assert.equal(rows[2].market, "twse"); // the daily quote wins over stock_info
  assert.equal(rows[3].pct, null);
});

test("filterRows: size, market, industry and query combine", () => {
  const ids = (o) => C.filterRows(rows, o).map((r) => r.id);
  assert.deepEqual(ids({ size: "mid", market: "all" }), ["2222", "3333"]);
  assert.deepEqual(ids({ size: "mid", industry: "半導體" }), ["3333"]);
  assert.deepEqual(ids({ market: "emerging" }), ["4444"]);
  assert.deepEqual(ids({ query: "製造 水泥" }), ["1111"]);
});

test("summarize: stocks without a price stay out of the average", () => {
  assert.deepEqual(C.summarize(rows), { count: 4, up: 1, down: 1, avg: 1 / 3 });
  assert.equal(C.summarize([rows[3]]).avg, null);
});

test("byIndustry: largest group first", () => {
  const groups = C.byIndustry(rows.slice(0, 3));
  assert.deepEqual(groups.map((g) => [g.name, g.count]), [["水泥", 2], ["半導體", 1]]);
});
