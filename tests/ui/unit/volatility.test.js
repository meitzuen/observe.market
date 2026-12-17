const test = require("node:test");
const assert = require("node:assert/strict");
const { isCommonStock, dayReturn, computeStats, lastNDates } = require("../../../docs/assets/volatility.js");

test("isCommonStock: four digits, not 00-prefixed", () => {
  assert.equal(isCommonStock("2330"), true);
  assert.equal(isCommonStock("0050"), false);
  assert.equal(isCommonStock("00878"), false);
  assert.equal(isCommonStock("2881A"), false);
  assert.equal(isCommonStock("030001"), false);
});

test("dayReturn: uses the exchange change_percent, not close-to-close", () => {
  // our data skips a day: closes 100 -> 120, but the day itself moved +5%
  assert.equal(dayReturn({ close: 100 }, { close: 120, change: 5.7, change_percent: 5 }), 0.05);
});

test("dayReturn: an ex-rights day (no published change) is skipped", () => {
  assert.equal(dayReturn({ close: 100 }, { close: 95, change: 0, change_percent: 0 }), null);
  // a genuinely flat day is kept
  assert.equal(dayReturn({ close: 100 }, { close: 100, change: 0, change_percent: 0 }), 0);
});

test("dayReturn: falls back to close-to-close without change_percent", () => {
  assert.ok(Math.abs(dayReturn({ close: 100 }, { close: 110 }) - 0.1) < 1e-12);
});

test("computeStats: std of daily returns, period return, average amount", () => {
  const s = computeStats([
    { close: 100, volume: 1000 },
    { close: 101, change: 1, change_percent: 1, volume: 1000 },
    { close: 100, change: -1, change_percent: -1, volume: 1000 },
  ]);
  assert.ok(Math.abs(s.dailyStd - 1) < 1e-9); // returns +1%, -1% -> std 1%
  assert.ok(Math.abs(s.annualStd - Math.sqrt(252)) < 1e-9);
  assert.equal(s.periodReturn, 0);
  assert.ok(Math.abs(s.avgAmount - (100000 + 101000 + 100000) / 3) < 1e-9);
  assert.equal(computeStats([{ close: 1 }]), null);
});

test("lastNDates: most recent n, sorted", () => {
  assert.deepEqual(lastNDates(["2026-01-03", "2026-01-01", "2026-01-02"], 2), ["2026-01-02", "2026-01-03"]);
  assert.deepEqual(lastNDates(["a"], 5), ["a"]);
});
