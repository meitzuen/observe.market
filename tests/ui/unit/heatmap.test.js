const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../../../docs/assets/heatmap.js");

const info = { 2330: { industry: "半導體業" }, 6488: { industry: "半導體業" } };
const sample = [
  { id: "2330", close: 90, volume: 300, change_percent: 2 },
  { id: "6488", close: 30, volume: 100, change_percent: -2 },
  { id: "0050", close: 70, volume: 100, change_percent: -1 },
  { id: "1101", close: 30, volume: 0, change_percent: 0 },
];
const current = H.snapshot(sample, info);

test("dates stay aligned across both exchanges", () => {
  const m = { twse: { daily_price: ["04", "02", "03"] }, tpex: { daily_price: ["03", "02"] } };
  assert.deepEqual(H.datesFor(m, "all"), ["03", "02"]);
  assert.deepEqual(H.datesFor(m, "twse"), ["04", "03", "02"]);
});

test("one sector per stock, turnover weighting, median and no duplication within a theme", () => {
  const stocks = H.measure(current, {}, 1);
  const [sector] = H.sectors(stocks);
  assert.equal(stocks.length, 2);
  assert.equal(sector.amount, 30000);
  assert.equal(sector.pct, 1.6);
  assert.equal(sector.median, 0);
  assert.equal(sector.status, "資料不足");
  const themes = H.themes(stocks, [
    { name: "A", items: [{ stock_id: 2330 }, { stock_id: "2330" }] },
    { name: "B", items: [{ stock_id: "2330" }, { stock_id: "6488" }] },
  ]);
  assert.deepEqual(themes.map((r) => r.members.length), [1, 2]);
});

test("incomplete history never becomes a flat return or inflates turnover growth", () => {
  const prior = H.snapshot([{ id: "2330", close: 60, volume: 300 }], info);
  const history = { 1: prior, 2: prior, 3: prior, 4: prior, 5: prior };
  const [sector] = H.sectors(H.measure(current, history, 5));
  assert.equal(sector.pct, 50);
  assert.equal(sector.flow, 50);
  assert.equal(sector.status, "升溫");
  assert.equal(sector.flat, 0);
  assert.equal(sector.twenty, null);
  const [today] = H.sectors(H.measure(current, history, 1));
  assert.equal(today.status, "分化");
  delete history[1];
  assert.equal(H.sectors(H.measure(current, history, 1))[0].flow, null);
  assert.equal(H.sectors(H.measure(current, history, 20))[0].pct, null);
});

test("map partitions exactly cover the viewport with largest by amount first", () => {
  const rows = H.rank([{ amount: 1 }, { amount: 6 }, { amount: 3 }], "amount");
  for (const [w, h] of [[340, 420], [900, 480]]) {
    const tiles = H.tiles(rows, w, h);
    assert.equal(tiles.reduce((a, t) => a + t.w * t.h, 0), w * h);
    assert.equal(tiles[0].w * tiles[0].h, 0.6 * w * h);
    for (const t of tiles) {
      assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= w && t.y + t.h <= h);
    }
  }
});

test("turnover prefers a plausible exchange trade value", () => {
  const s = H.snapshot([
    { id: "2330", close: 100, volume: 10, change_percent: 1, trade_value: 1200 },
    { id: "2303", close: 100, volume: 10, change_percent: 1, trade_value: 9e9 },
  ], {});
  assert.equal(s.get("2330").amount, 1200);
  assert.equal(s.get("2303").amount, 1000);
});

test("small tiles fall back to a one-line or vertical label instead of going blank", () => {
  const stock = { id: "2330", name: "台積電" };
  assert.equal(H.label(stock, 200, 120, "+1.00%").mode, "full");
  assert.equal(H.label(stock, 60, 50, "+1.00%").mode, "two");
  assert.deepEqual(H.label(stock, 40, 20, "+1.00%"), { mode: "line", size: 11, text: "台積電" });
  assert.equal(H.label(stock, 26, 18, "+1.00%").text, "2330");
  assert.deepEqual(H.label(stock, 14, 40, "+1.00%"), { mode: "vertical", size: 9, text: "台積電" });
  assert.equal(H.label(stock, 8, 8, "+1.00%"), null);
  assert.equal(H.label({ name: "記憶體" }, 30, 16, "-2.00%").text, "記憶體");
});
