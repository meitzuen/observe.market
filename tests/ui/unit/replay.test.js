const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../../../docs/assets/replay.js");

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const bar = (open, high, low, close, i = 0) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, open, high, low, close, volume: 1000 });
const flat = (n, p = 100) => Array.from({ length: n }, (_, i) => bar(p, p + 1, p - 1, p, i));
const session = (after, o = {}) =>
  R.createSession({ bars: [...flat(2), ...after], start: 1, length: after.length, cash: 1e6, feeDiscount: 1, tax: 0.003, fill: "open", ...o });

test("prepareBars drops broken rows, sorts and back-adjusts before the event date", () => {
  const raw = [bar(50, 51, 49, 50, 2), bar(100, 102, 98, 100, 0), { date: "2026-01-02", open: null, high: 1, low: 1, close: 1 }];
  const out = R.prepareBars(raw, [["2026-01-03", 0.5]]);
  assert.deepEqual(out.map((b) => [b.date, b.close]), [["2026-01-01", 50], ["2026-01-03", 50]]);
});

test("normalize scales the start close to 100", () => {
  const out = R.normalize([bar(10, 12, 8, 10), bar(20, 22, 18, 20, 1)], 1);
  assert.equal(out[1].close, 100);
  assert.equal(out[0].close, 50);
});

test("pickStart keeps the warm-up and the full length, honours a date", () => {
  const bars = Array.from({ length: 200 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10) }));
  assert.equal(R.pickStart(bars, 60, { random: () => 0 }), 59);
  assert.equal(R.pickStart(bars, 60, { random: () => 0.99999 }), 139);
  assert.equal(R.pickStart(bars, 60, { date: bars[100].date }), 100);
  assert.equal(R.pickStart(bars, 60, { date: "2030-01-01" }), 139);
  assert.equal(R.pickStart(bars, 150, {}), null);
});

test("taxRate: stock, ETF, bond ETF", () => {
  assert.deepEqual(["2330", "0050", "00679B"].map(R.taxRate), [0.003, 0.001, 0]);
});

test("a long fills at the next open and pays fee and tax", () => {
  const s = session([bar(102, 106, 101, 105, 2), bar(110, 111, 109, 110, 3), bar(110, 111, 109, 110, 4)]);
  assert.equal(s.enter(1, 1000).ok, true);
  assert.equal(s.state.pos, 0);
  s.step();
  assert.equal(s.state.pos, 1000);
  near(s.state.cash, 1e6 - 102000 * 1.001425);
  s.exit(1);
  s.step();
  const t = s.state.trades[0];
  near(t.pnl, 110000 * (1 - 0.001425 - 0.003) - 102000 * 1.001425);
  assert.equal(t.bars, 1);
  near(s.equityNow(), 1e6 + t.pnl);
});

test("fill at close executes immediately; minimum fee is 20", () => {
  const s = session([bar(100, 101, 99, 100, 2)], { fill: "close" });
  s.enter(1, 10);
  near(s.state.cash, 1e6 - 1000 - 20);
});

test("short profits when price falls and partial exits share one trade", () => {
  const s = session([bar(100, 100, 90, 90, 2), bar(80, 81, 79, 80, 3), bar(70, 71, 69, 70, 4)], { fill: "close" });
  s.enter(-1, 1000);
  s.step();
  s.exit(0.5);
  assert.equal(s.state.pos, -500);
  s.step();
  s.exit(1);
  const t = s.state.trades[0];
  assert.equal(s.state.trades.length, 1);
  near(t.exitPrice, 85);
  near(t.pnl, 100000 * (1 - 0.004425) - 45000 * 1.001425 - 40000 * 1.001425);
});

test("stop fills at the stop, a gap through it fills at the open, stop beats target", () => {
  let s = session([bar(100, 101, 94, 96, 2)], { fill: "close" });
  s.enter(1, 100, 95);
  s.step();
  assert.equal(s.state.trades[0].exitPrice, 95);
  assert.equal(s.state.trades[0].reason, "停損");

  s = session([bar(90, 92, 88, 91, 2)], { fill: "close" });
  s.enter(1, 100, 95);
  s.step();
  assert.equal(s.state.trades[0].exitPrice, 90);
  assert.ok(s.state.trades[0].r < -1);

  s = session([bar(100, 110, 90, 100, 2)], { fill: "close" });
  s.enter(1, 100, 95, 105);
  s.step();
  assert.equal(s.state.trades[0].reason, "停損");

  s = session([bar(108, 110, 90, 100, 2)], { fill: "close" });
  s.enter(1, 100, 95, 105);
  s.step();
  assert.equal(s.state.trades[0].reason, "停利");
  assert.equal(s.state.trades[0].exitPrice, 108);
});

test("cannot buy a locked limit-up bar or stop out on a locked limit-down bar", () => {
  let s = session([bar(110, 110, 110, 110, 2), bar(110, 111, 109, 110, 3)]);
  s.enter(1, 100);
  assert.ok(s.step().some((e) => e.type === "reject"));
  assert.equal(s.state.pos, 0);

  s = session([bar(90, 90, 90, 90, 2), bar(85, 86, 84, 85, 3)], { fill: "close" });
  s.enter(1, 100, 95);
  s.step();
  assert.equal(s.state.pos, 100);
  s.step();
  assert.equal(s.state.trades[0].exitPrice, 85);
});

test("orders are capped by buying power for both directions", () => {
  for (const dir of [1, -1]) {
    const s = session([bar(100, 101, 99, 100, 2)], { fill: "close" });
    s.enter(dir, 1e9);
    const q = Math.abs(s.state.pos);
    assert.ok(q > 9900 && q < 10000);
    assert.equal(s.maxQty(dir), 0);
  }
});

test("risk sizing, level validation and widened stops", () => {
  const s = session([bar(100, 101, 99, 100, 2)], { fill: "close" });
  assert.equal(s.qtyForRisk(1, 95, 0.02), 4000);
  assert.equal(s.qtyForRisk(1, 105, 0.02), 0);
  assert.equal(s.enter(1, 100, 105).ok, false);
  assert.equal(s.enter(-1, 100, 95).ok, false);
  s.enter(1, 100, 95);
  assert.equal(s.enter(-1, 100).ok, false);
  s.setLevels(97, null);
  s.setLevels(93, null);
  assert.equal(s.state.widened, 1);
});

test("the last bar settles the position and the report adds up", () => {
  const s = session([bar(100, 111, 99, 110, 2), bar(110, 111, 98, 99, 3)], { fill: "close" });
  s.enter(1, 5000);
  s.step();
  s.step();
  assert.equal(s.state.done, true);
  assert.equal(s.state.trades[0].reason, "結束結算");
  const r = R.report(s.state);
  near(r.final, 1e6 + s.state.trades[0].pnl);
  near(r.benchmark, -0.01);
  assert.equal(r.winRate, 0);
  assert.equal(r.noStop, 1);
  assert.ok(r.mdd < -0.05);
  assert.equal(s.enter(1, 1).ok, false);
});

test("report with no trades has no NaN", () => {
  const s = session([bar(100, 101, 99, 100, 2)]);
  s.finish();
  const r = R.report(s.state);
  assert.equal(r.ret, 0);
  assert.equal(r.winRate, null);
  assert.equal(r.profitFactor, null);
});
