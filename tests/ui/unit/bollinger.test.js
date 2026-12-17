const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../../../docs/assets/bollinger.js");

// Build bars from closes; high/low default to close ± 0.5 unless overridden.
function mk(closes, over) {
  return closes.map((c, i) =>
    Object.assign(
      { date: "d" + String(i).padStart(3, "0"), open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 1000 },
      (over && over[i]) || {},
    ),
  );
}

test("Q4 and Q5 include exact volume limits and reject previous touches", () => {
  const bars = mk(Array.from({ length: 39 }, (_, i) => 100 + 2 * i));
  const stock = { id: "1234", bars };
  const trend = { above: true };
  bars[38].low = 156;
  for (const limit of [40, 60]) {
    for (const bar of bars) bar.volume = (2000 - limit) * 1000;
    bars[38].volume = limit * 19000;
    assert.equal(B.firstPullback(stock, trend, limit).volumeRatio, limit);
    assert.equal(B.firstPullback(stock, { above: false }, limit), null);
    assert.equal(B.firstPullback({ ...stock, id: "0050" }, trend, limit), null);
    bars[38].volume++;
    assert.equal(B.firstPullback(stock, trend, limit), null);
  }
  bars[38].volume = 500000;
  bars[30].low = 140;
  assert.equal(B.firstPullback(stock, trend, 60), null);
});

test("TAIEX needs an exact date, 20 closes and a strict rise above its MA", () => {
  const history = Array.from({ length: 21 }, (_, i) => ({ date: "115/01/" + (i+1), index: i < 20 ? 100 : 110 }));
  assert.equal(B.taiexTrend(history, "2026-01-19"), null);
  assert.equal(B.taiexTrend(history, "2026-01-20").above, false);
  assert.equal(B.taiexTrend(history, "2026-01-21").above, true);
  assert.equal(B.taiexTrend(history, "2026-01-22"), null);
});

test("bands: SMA and population stdev", () => {
  const b = B.bands([1, 2, 3, 4, 5], 5, 2);
  assert.equal(b[3], null);
  assert.equal(b[4].mid, 3);
  assert.ok(Math.abs(b[4].sd - Math.sqrt(2)) < 1e-12);
  assert.ok(Math.abs(b[4].upper - (3 + 2 * Math.sqrt(2))) < 1e-12);
});

test("zoneOf splits the channel at the middle band", () => {
  const b = { mid: 100, upper: 110, lower: 90 };
  assert.equal(B.zoneOf(111, b), "above");
  assert.equal(B.zoneOf(105, b), "upper");
  assert.equal(B.zoneOf(100, b), "upper");
  assert.equal(B.zoneOf(95, b), "lower");
  assert.equal(B.zoneOf(89, b), "below");
});

test("countEpisodes: a new test needs the price to move away first", () => {
  const T = { touch: true, away: false };
  const N = { touch: false, away: false }; // near the edge, not far enough
  const A = { touch: false, away: true };
  const d = ["a", "b", "c", "d", "e", "f", "g", "h"];
  // a,b same test; c only drifts (N) so d is not new; e moves away; f new; g out of zone; h touches -> still armed? no
  assert.deepEqual(B.countEpisodes([T, T, N, T, A, T, null, T], d), ["a", "f"]);
  assert.deepEqual(B.countEpisodes([A, T, A, null, T], ["a", "b", "c", "d", "e"]), ["b", "e"]);
  assert.deepEqual(B.countEpisodes([N, N], ["a", "b"]), []);
});

test("analyze: returns null without enough history", () => {
  assert.equal(B.analyze(mk(new Array(38).fill(100)), { period: 20, lookback: 20 }), null);
});

// Upper-half uptrend: closes oscillate above a rising MA; on chosen days the
// low dips to the MA and the close holds above it.
function upperChannelSeries(touchDays) {
  const closes = [];
  for (let i = 0; i < 40; i++) closes.push(100 + i * 0.5 + (i % 2 ? 1.5 : -1.5));
  const bars = mk(closes);
  const bb = B.bands(closes, 20, 2);
  for (const i of touchDays) {
    bars[i].close = Math.max(bars[i].close, bb[i].mid + 0.2);
    bars[i].low = bb[i].mid - 0.1;
  }
  // keep closes consistent with the bands used to place the touches
  return bars;
}

test("analyze: counts pullbacks to the MA in the upper half", () => {
  const bars = upperChannelSeries([24, 25, 30, 36]);
  const r = B.analyze(bars, { period: 20, lookback: 20, minTests: 2, minInZone: 0 });
  assert.equal(r.zone, "upper");
  assert.equal(r.supportTests, 3); // 24-25 merged, 30, 36
  assert.deepEqual(r.supportDates, ["d024", "d030", "d036"]);
  assert.equal(r.qualified, true);
});

test("analyze: lastTest uses only the selected boundary", () => {
  const bars = upperChannelSeries([24, 30]);
  for (const bar of bars) bar.high = bar.close;
  bars[38].high = 130;
  const opts = { tolerance: 0 };
  assert.equal(B.analyze(bars, opts).lastTest, "d030");
  assert.equal(B.analyze(bars, { ...opts, mode: "either" }).lastTest, "d038");
  bars[38].high = bars[38].close;
  assert.equal(B.analyze(bars, { ...opts, mode: "resistance" }).lastTest, null);
});

test("analyze: a close below the floor is not a test", () => {
  const bars = upperChannelSeries([30]);
  const closes = bars.map((b) => b.close);
  const bb = B.bands(closes, 20, 2);
  bars[34].low = bb[34].mid - 3;
  bars[34].close = bb[34].mid - 2; // broke down that day
  const r = B.analyze(bars, { period: 20, lookback: 20, minTests: 2, minInZone: 0 });
  assert.equal(r.zone, "upper");
  assert.equal(r.supportTests, 1);
  assert.equal(r.qualified, false);
});

test("analyze: lower half counts touches of the lower band, resistance counts MA tests", () => {
  // Falling series: oscillates below a falling MA.
  const closes = [];
  for (let i = 0; i < 40; i++) closes.push(200 - i * 0.8 + (i % 2 ? 1.5 : -1.5));
  const bars = mk(closes);
  const bb = B.bands(closes, 20, 2);
  for (const i of [26, 33]) bars[i].low = bb[i].lower * 0.995; // support at lower band
  for (const i of [28, 37]) bars[i].high = bb[i].mid * 0.998; // resistance at MA
  const r = B.analyze(bars, { period: 20, lookback: 20, minTests: 2, minInZone: 0 });
  assert.equal(r.zone, "lower");
  assert.ok(r.supportTests >= 2, "support tests " + r.supportTests);
  assert.ok(r.resistanceTests >= 2, "resistance tests " + r.resistanceTests);
  const res = B.analyze(bars, { mode: "resistance", minTests: 2, minInZone: 0 });
  assert.equal(res.tests, res.resistanceTests);
});

test("analyze: close outside the channel is never qualified", () => {
  const closes = new Array(39).fill(100).map((c, i) => c + (i % 2));
  closes.push(130);
  const r = B.analyze(mk(closes));
  assert.equal(r.zone, "above");
  assert.equal(r.qualified, false);
});

test("seriesFromSnapshots keeps only stocks present every day", () => {
  const row = (id, c) => ({ id, name: id, open: c, high: c, low: c, close: c, volume: 1 });
  const snaps = [
    { date: "a", rows: [row("1", 1), row("2", 1)] },
    { date: "b", rows: [row("1", 2), row("3", 1)] },
    { date: "c", rows: [row("1", 3), row("2", 1), row("3", 1)] },
  ];
  const s = B.seriesFromSnapshots(snaps);
  assert.deepEqual(s.map((x) => x.id), ["1"]);
  assert.deepEqual(s[0].bars.map((b) => b.close), [1, 2, 3]);
});

test("analyze: price hugging the MA for days counts as one test", () => {
  // Wide early swings set the band; last 20 days drift sideways just above the MA.
  const closes = [];
  for (let i = 0; i < 20; i++) closes.push(100 + (i % 2 ? 8 : -8));
  for (let i = 0; i < 20; i++) closes.push(100.6);
  const bars = mk(closes);
  for (let i = 20; i < 40; i++) {
    bars[i].low = 99.9;
    bars[i].high = 101;
  }
  const r = B.analyze(bars, { minTests: 2, minInZone: 0 });
  assert.equal(r.zone, "upper");
  assert.equal(r.supportTests, 1);
  assert.equal(r.qualified, false);
});

test("analyze: reports MA / upper-band slope and recent minimum bandwidth", () => {
  const closes = new Array(38).fill(100).map((c, i) => c + (i % 2 ? 0.2 : -0.2));
  closes.push(100.2, 110); // breakout on the last day
  const r = B.analyze(mk(closes), { minInZone: 0 });
  assert.equal(r.zone, "above");
  assert.ok(r.minBandwidth < 1, "flat series should be squeezed: " + r.minBandwidth);
  assert.ok(r.upperSlope > 1, "upper band jumps: " + r.upperSlope);
  assert.ok(r.midSlope > 0.4, "MA rises: " + r.midSlope);
  assert.equal(B.isSqueezeBreakout(r), true);
  assert.equal(B.isSqueezeBreakout(r, { minUpperSlope: 999 }), false);
  assert.equal(B.isSqueezeBreakout(Object.assign({}, r, { minBandwidth: 12 })), false);
});

test("analyze: flat MA has zero slope", () => {
  const closes = new Array(40).fill(0).map((_, i) => 100 + (i % 2 ? 1 : -1));
  const r = B.analyze(mk(closes), { minInZone: 0 });
  assert.ok(Math.abs(r.midSlope) < 0.1);
  assert.equal(B.isSqueezeBreakout(r), false);
});
