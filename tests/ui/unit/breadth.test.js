const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../../../docs/assets/breadth.js");
const data = require("../fixtures/data/breadth/twse.json");

test("zone labels in Chinese", () => {
  assert.equal(B.zone("Critical").label, "危急");
  assert.equal(B.zone("Healthy").label, "健康");
  assert.equal(B.zone("???").label, "???");
});

test("divergence labels", () => {
  assert.equal(B.divergenceZh("Consistent decline (both falling)"), "同步下跌");
  assert.match(B.divergenceZh("Dangerous bearish divergence"), /空頭背離/);
  assert.equal(B.divergenceZh(null), "—");
});

test("sliceRange keeps the last N points", () => {
  assert.deepEqual(B.sliceRange(1000, 250), [750, 1000]);
  assert.deepEqual(B.sliceRange(100, 250), [0, 100]);
  assert.deepEqual(B.sliceRange(100, 0), [0, 100]);
});

test("component summaries from the reference day", () => {
  const c = data.components;
  assert.match(B.componentSummary("breadth_level_trend", c.breadth_level_trend), /8MA 0\.144，200MA 下彎/);
  assert.match(B.componentSummary("bearish_signal", c.bearish_signal), /Pink Zone 第 38 天/);
  assert.match(B.componentSummary("cycle_position", c.cycle_position), /最近低點在 11 天前/);
  assert.match(B.componentSummary("divergence", c.divergence), /指數 -18\.6%.*同步下跌/);
  assert.equal(B.componentSummary("divergence", { data_available: false }), "資料不足，此項不列入綜合分數");
});

test("output carries no position-sizing guidance", () => {
  assert.equal(data.composite.composite_score, 18.5);
  assert.equal("exposure_guidance" in data.composite, false);
  assert.equal("actions" in data.composite, false);
});
