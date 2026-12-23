const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const S = require("../../../docs/assets/stock-signals.js");

const backtest = {
  generated_from: { start: "2026-01-02" },
  rows: [
    { strategy: "gap_jump", entry: "close", hold: 20, n: 900, win: 0.9, excess_net: 0.9 },
    { strategy: "gap_jump", entry: "next_open", hold: 20, n: 7901, win: 0.43, excess_net: -0.0071 },
    { strategy: "xiaoge_short", entry: "next_open", hold: 0, n: 8379, win: 0.49, excess_net: -0.0046 },
    { strategy: "xiaoge_short", entry: "next_open", hold: 20, n: 6672, win: 0.59, excess_net: -0.0117 },
  ],
};
const momentum = {
  cost: 0.00585,
  period: { start: "2020-01-02" },
  strategies: {
    trend: { horizons: { 20: { n: 10303, win_rate: 0.44, excess: 0.00523 }, 60: { n: 6497, win_rate: 0.47, excess: 0.01907 } } },
    meanrev: { horizons: { exit: { n: 28592, win_rate: 0.55, excess: 0.00226 } } },
  },
};

test("verdict: ±0.2% is even, under 100 trades is too few", () => {
  assert.equal(S.verdict(100, 0.0021), "win");
  assert.equal(S.verdict(100, 0.002), "even");
  assert.equal(S.verdict(100, -0.002), "even");
  assert.equal(S.verdict(100, -0.0021), "lose");
  assert.equal(S.verdict(99, 0.5), "few");
  assert.equal(S.verdict(0, null), "few");
});

test("stats: next-open rows only, day-trade strategies stay at hold 0", () => {
  const g = S.stats("gap_jump", 20, backtest, momentum);
  assert.deepEqual([g.n, g.since, g.verdict], [7901, "2026", "lose"]);
  assert.equal(S.stats("xiaoge_short", 60, backtest, momentum).n, 8379);
  assert.deepEqual(S.stats("vcp", 20, backtest, momentum).verdict, "few");
});

test("stats: momentum excess has the cost taken off once more", () => {
  const t20 = S.stats("momentum_trend", 20, backtest, momentum);
  assert.ok(Math.abs(t20.excess - -0.00062) < 1e-9);
  assert.deepEqual([t20.since, t20.verdict], ["2020", "even"]);
  assert.equal(S.stats("momentum_trend", 60, backtest, momentum).verdict, "win");
  // 均值回歸只有出場規則，切換天數不影響
  assert.equal(S.stats("momentum_meanrev", 5, backtest, momentum).n, 28592);
  assert.equal(S.stats("momentum_trend", 20, backtest, null).verdict, "few");
});

test("collect: newest first; still-on signals from before the window go last", () => {
  const data = {
    dates: ["2026-12-21", "2026-12-22"],
    stocks: { 2379: { vcp: { t: [], on: 1 }, hs_top: { t: [0], on: 0 }, gap_jump: { t: [0, 1], on: 1 } } },
  };
  const r = S.collect(data, "2379");
  assert.deepEqual(r.events.map((e) => [e.date, e.type]), [
    ["2026-12-22", "gap_jump"],
    ["2026-12-21", "gap_jump"],
    ["2026-12-21", "hs_top"],
    [null, "vcp"],
  ]);
  assert.deepEqual(r.now, ["gap_jump", "vcp"]);
  assert.deepEqual(S.collect(data, "constructor"), { events: [], now: [] });
});

test("strategy codes match build_stock_signals.py", () => {
  const py = fs.readFileSync(path.join(__dirname, "../../../src/build_stock_signals.py"), "utf8");
  const types = [...py.match(/TYPES = \(([\s\S]*?)\)/)[1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(types.sort(), Object.keys(S.STRATEGIES).sort());
});
