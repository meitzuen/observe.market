const test = require("node:test");
const assert = require("node:assert/strict");
const { pick, html } = require("../../../docs/assets/backtest-card.js");

const row = (strategy, hold, extra) =>
  Object.assign(
    { strategy, label: strategy + "名", entry: "next_open", hold, n: 300, win: 0.5, excess_net: 0.01 },
    extra || {},
  );

const report = {
  generated_from: { start: "2026-01-02", end: "2026-12-12" },
  rows: [
    row("hs_bottom", 1),
    row("hs_bottom", 20, { excess_net: -0.02, n: 50 }),
    row("hs_bottom", 60),
    Object.assign(row("hs_bottom", 5), { entry: "close" }),
    row("vcp", 5),
  ],
};

test("pick keeps next_open rows of the asked strategies and holds", () => {
  const p = pick(report.rows, ["hs_bottom"]);
  assert.deepEqual(Object.keys(p), ["hs_bottom"]);
  assert.deepEqual(Object.keys(p.hs_bottom).map(Number).sort((a, b) => a - b), [1, 20]);
});

test("html renders label, signs and small-sample marker", () => {
  const out = html(report, ["hs_bottom", "missing"]);
  assert.match(out, /hs_bottom名/);
  assert.match(out, /\+1\.00%/);
  assert.match(out, /-2\.00%/);
  assert.match(out, /50 筆\*/);
  assert.match(out, /2026-12-12/);
  assert.doesNotMatch(out, /持有 60 日/);
});

test("html is empty when nothing matches", () => {
  assert.equal(html(report, ["gap_jump"]), "");
});
