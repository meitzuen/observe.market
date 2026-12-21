const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../../../docs/assets/holders.js");
const summary = require("../fixtures/data/tdcc/summary.json");
const info = require("../fixtures/data/stock_info.json");

test("streak counts consecutive rises or falls and stops at gaps", () => {
  assert.equal(H.streak([1, 2, 3, 4], 3), 3);
  assert.equal(H.streak([5, 4, 3, 3.5], 3), 1);
  assert.equal(H.streak([5, 4, 3, 2], 3), -3);
  assert.equal(H.streak([1, 1, 1], 2), 0);
  assert.equal(H.streak([null, 2, 3], 2), 1);
});

test("metrics against 1 and 4 weeks ago", () => {
  const m1 = H.metrics(summary.stocks["2367"], 1);
  assert.equal(m1.big, 23.5);
  assert.equal(m1.dBig, 1.2);
  assert.equal(m1.streak, 4);
  assert.equal(m1.dHoldersPct, -1.93);
  const m4 = H.metrics(summary.stocks["2367"], 4);
  assert.equal(m4.dBig, 3.5);
  assert.equal(m4.dPrice, 16.34);
  // 4 weeks back is missing → null, not a wrong number
  assert.equal(H.metrics(summary.stocks["1101"], 4).dBig, null);
});

test("rows skip stocks without the latest week and honour market, query and presets", () => {
  const all = H.buildRows(summary, info, {});
  assert.deepEqual(all.map((r) => r.id).sort(), ["1101", "2313", "2330", "2367", "3491", "6285"]);
  assert.deepEqual(H.buildRows(summary, info, { market: "tpex" }).map((r) => r.id), ["3491"]);
  assert.deepEqual(H.buildRows(summary, info, { query: "華" }).map((r) => r.id).sort(), ["2313", "2367"]);
  assert.deepEqual(H.buildRows(summary, info, { preset: "accumulate" }).map((r) => r.id).sort(), ["2330", "2367"]);
  assert.deepEqual(H.buildRows(summary, info, { preset: "distribute" }).map((r) => r.id).sort(), ["2313", "3491"]);
  assert.deepEqual(H.buildRows(summary, info, { preset: "quiet", window: 4 }).map((r) => r.id), []);
  assert.deepEqual(H.buildRows(summary, info, { preset: "quiet", window: 1 }).map((r) => r.id).sort(), ["2367"]);
});

test("sort puts missing values last", () => {
  const rows = [{ id: "a", v: 1 }, { id: "b", v: null }, { id: "c", v: 3 }];
  assert.deepEqual(H.sortRows(rows, "v", "desc").map((r) => r.id), ["c", "a", "b"]);
  assert.deepEqual(H.sortRows(rows, "v", "asc").map((r) => r.id), ["a", "c", "b"]);
});

test("chart has both holder lines, the price line and escapes dates", () => {
  const svg = H.chartSvg(summary.dates, summary.stocks["2367"]);
  assert.match(svg, /class="hd-b1000"/);
  assert.match(svg, /class="hd-b400"/);
  assert.match(svg, /class="hd-price"/);
  assert.equal((svg.match(/<circle/g) || []).length, 5);
  const gap = H.chartSvg(summary.dates, summary.stocks["1101"]);
  assert.equal((gap.match(/<circle/g) || []).length, 3);
  assert.equal(H.chartSvg([], {}), "");
});
