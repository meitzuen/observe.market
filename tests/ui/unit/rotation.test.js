const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../../../docs/assets/rotation.js");

const rows = [
  { name: "A", week: 0.8, share: 5, tail: [[101, 102], [103, 101]], quadrant: "領先" },
  { name: "B", week: -1.2, share: 9, tail: [[99, 97]], quadrant: "落後" },
  { name: "C", week: 0.1, share: 2, tail: [], quadrant: null },
  { name: "D", week: null, share: 1, tail: [[100, 100]], quadrant: "領先" },
];

test("flows split inflow and outflow by 5-day share change", () => {
  const { into, out } = R.flows(rows);
  assert.deepEqual(into.map((r) => r.name), ["A", "C"]);
  assert.deepEqual(out.map((r) => r.name), ["B"]);
});

test("pick keeps groups with a tail, biggest movers first, or search matches", () => {
  assert.deepEqual(R.pick(rows, null, 2).map((r) => r.name), ["B", "A"]);
  assert.deepEqual(R.pick(rows, (r) => r.name === "C").map((r) => r.name), []);
});

test("domain is centred on 100 and covers every point", () => {
  const d = R.domain(rows.filter((r) => r.tail.length));
  assert.equal(d.x[0] + d.x[1], 200);
  assert.ok(d.x[1] >= 103 && d.y[0] <= 97);
});

test("sortRows puts missing values last and orders quadrants", () => {
  assert.deepEqual(R.sortRows(rows, "week").map((r) => r.name), ["A", "C", "B", "D"]);
  assert.deepEqual(R.sortRows(rows, "quadrant", false).map((r) => r.name), ["A", "D", "B", "C"]);
});

test("spark skips gaps", () => {
  assert.equal(R.spark([1, null, 3], 10, 10), "M0.0 10.0L10.0 0.0");
  assert.equal(R.spark([1], 10, 10), "");
});
