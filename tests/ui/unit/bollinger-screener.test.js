const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../../../docs/assets/bollinger-screener.js");

const bar = (close, volume = 1e6, low = close) => ({ close, open: close, high: close, low, volume });
const base = Array.from({ length: 84 }, (_, i) => bar(100 + i % 2));
const pop = [...base, bar(110, 2e6)];

test("relative width uses 60 trailing observations with ties and no future values", () => {
  const w = Array.from({ length: 60 }, (_, i) => i + 1);
  assert.equal(S.rankAt(w, 58), null);
  assert.equal(S.rankAt(w, 59), 100);
  assert.equal(S.rankAt([...w, 13, 500], 60), 20);
  assert.equal(S.rankAt([...w, 13, 0], 60), 20);
  assert.equal(S.rankAt(Array(60).fill(2), 59), 100 / 60);
  assert.equal(S.historySize(20), 85);
});

test("yesterday's squeeze becomes today's high-volume breakout and ride", () => {
  const r = S.analyze(pop);
  assert.deepEqual(r.previous, ["squeeze"]);
  assert.deepEqual(r.modes, ["breakout", "ride"]);
  assert.deepEqual(r.added, r.modes);
  assert.equal(r.afterSqueeze, true);
  assert.equal(r.chart.length, 60);
  assert.equal(r.chart.at(-1).close, 110);
  assert.equal(r.avgVol, 1050);
  assert.equal(r.ratio, 2 / 1.05);
  assert.equal(r.amount, 22000);
  assert.equal(r.rank, 100);
  assert.equal(r.hits, 3);
  assert.equal(S.analyze(pop, { breakoutRatio: 1.91 }).signals.breakout, false);
  assert.equal(S.analyze([...pop, bar(115, 4e6)]).signals.breakout, false);
});

test("a narrow band alone can precede a breakout without a prior squeeze selection", () => {
  const r = S.analyze(pop, { near: 0 });
  assert.deepEqual(r.previous, []);
  assert.equal(r.afterSqueeze, true);
  assert.deepEqual(r.modes, ["breakout"]);
  assert.equal(S.analyze(pop, { widthMode: "fixed", widthLimit: 1 }).afterSqueeze, false);
  assert.equal(S.analyze(pop.slice(-40)).afterSqueeze, false);
  assert.equal(S.analyze(pop.slice(-40), { widthMode: "fixed" }).afterSqueeze, true);
});

test("repeated squeeze is not new and unavailable comparisons stay unknown", () => {
  const r = S.analyze([...base, bar(101)]);
  assert.deepEqual(r.modes, ["squeeze", "ride"]);
  assert.deepEqual(r.added, ["ride"]);
  const firstRank = S.analyze([...base, bar(101)].slice(-79));
  assert.equal(firstRank.signals.squeeze, true);
  assert.ok(!firstRank.added.includes("squeeze"));
  assert.equal(S.analyze(pop.slice(-20)), null);
  assert.equal(S.analyze(pop.slice(-21)).rank, null);
  assert.deepEqual(S.analyze(pop.slice(-21)).added, []);
});

test("rising midline pullback requires low volume, a touch, and a close back above", () => {
  const rising = base.map((_, i) => bar(90 + i));
  const run = (price, vol, low) => S.analyze([...rising, bar(price, vol, low)])?.signals.pullback;
  assert.equal(run(167, 5e5, 163), true);
  assert.ok(!run(167, 1e6, 163));
  assert.ok(!run(167, 5e5, 166));
  assert.ok(!run(163, 5e5, 163));
});

test("lower-band recovery needs a prior break and an up close", () => {
  const lows = [...base.slice(1), bar(90)];
  assert.deepEqual(S.analyze([...lows, bar(98)]).modes, ["rebound"]);
  assert.ok(!S.analyze([...lows, bar(91)])?.signals.rebound);
  assert.ok(!S.analyze([...lows, bar(89)])?.signals.rebound);
  assert.ok(!S.analyze([...base, bar(102)])?.signals.rebound);
});

test("filters are applied to unrounded values and independently to prior signals", () => {
  assert.equal(S.analyze(pop, { minAmount: 22001 }), null);
  assert.equal(S.analyze(pop, { minVolume: 1051 }), null);
  assert.equal(S.analyze(pop, { minSlope: 0.5 }), null);
  assert.equal(S.analyze(pop, { maxPrice: 109 }), null);
  assert.equal(S.analyze(pop, { minPrice: 111 }), null);
  assert.deepEqual(S.analyze(pop, { minAmount: 22000 }).previous, []);
  assert.equal(S.analyze(pop, { period: 10, k: 1 }).mid, 101.5);
});

test("scan keeps one row per symbol, checks common stocks, and restarts after missing prices", () => {
  const snaps = pop.map((b, date) => ({ date, rows: ["0050", "2330", "1111"].map((id) => ({ ...b, id })) }));
  snaps[70].rows[2].open = null;
  assert.deepEqual(S.scan(snaps).map((r) => r.id), ["2330"]);
  assert.deepEqual(S.scan(snaps, { commonOnly: false }).map((r) => r.id), ["0050", "2330"]);
  snaps[84].rows = [];
  assert.deepEqual(S.scan(snaps), []);
});
