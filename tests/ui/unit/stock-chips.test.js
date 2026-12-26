const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../../../docs/assets/stock-chips.js");
const { chips, brokers } = require("../fixtures/chips-2330.json");

const day = (date, o) => Object.assign({ date, foreign: null, trust: null, dealer: null, margin: null, short: null }, o);

test("merge lines prices and lending up by date and never fills gaps", () => {
  const out = C.merge(
    [day("2026-12-22"), day("2026-12-23"), day("2026-12-24")],
    [
      { date: "2026-12-22", open: 1, high: 2, low: 1, close: 2 },
      { date: "2026-12-24", open: 0, high: 0, low: 0, close: 5 }, // 沒有成交的日子不能畫成 K 棒
    ],
    { dates: ["2026-12-23", "2026-12-24"], values: [10, null] },
  );
  assert.deepEqual(out.map((d) => d.price && d.price.close), [2, null, null]);
  assert.deepEqual(out.map((d) => d.sbl), [null, 10, null]);
  assert.deepEqual(C.merge([day("2026-12-24")], [], null)[0].sbl, null);
});

test("sumLast and streak", () => {
  const f = (...v) => v.map((x, i) => day(String(i), { foreign: x }));
  assert.equal(C.sumLast(f(9, 1, 2, null, 4, 5), "foreign", 5), 12);
  assert.equal(C.sumLast(f(null, null), "foreign", 5), null);
  assert.equal(C.streak(f(5, -1, -2, -3), "foreign"), -3);
  assert.equal(C.streak(f(1, 2), "foreign"), 2);
  assert.equal(C.streak(f(1, 2, 0), "foreign"), 0);
  assert.equal(C.streak(f(1, null, 2), "foreign"), 1);
  assert.equal(C.streak([], "foreign"), 0);
});

test("level uses the latest known balance and needs both ends for a change", () => {
  const m = (...v) => v.map((x, i) => day(String(i), { margin: x }));
  assert.deepEqual(C.level(m(1, 2, 3, 4, 5, 60, null), "margin", 5), { value: 60, date: "5", change: 59 });
  assert.equal(C.level(m(null, 2, 3, 4, 5, 6), "margin", 5).change, null);
  assert.equal(C.level(m(1, 2), "margin", 5).change, null);
  assert.equal(C.level(m(null), "margin", 5), null);
});

test("bigHolder needs the latest week", () => {
  const s = { dates: ["a", "b"], stocks: { 2330: { b1000: [50, 48.5] }, 1101: { b1000: [50, null] } } };
  assert.deepEqual(C.bigHolder(s, "2330"), { value: 48.5, date: "b", change: -1.5 });
  assert.equal(C.bigHolder(s, "1101"), null);
  assert.equal(C.bigHolder(s, "constructor"), null);
  assert.equal(C.bigHolder(null, "2330"), null);
});

test("chart never emits NaN, with full, sparse or missing data", () => {
  const cases = [
    C.merge(chips.days, [], null),
    [day("2026-12-24")],
    [day("2026-12-24", { foreign: 0, trust: 0, margin: 5 })],
  ];
  for (const days of cases) {
    for (const mobile of [true, false]) assert.doesNotMatch(C.chartSvg(days, mobile, 0), /NaN|undefined|Infinity/);
  }
  assert.match(C.chartSvg(cases[0], false, 1000), /查無資料/); // 沒有股價與借券
});

test("brokers show ten a side until expanded and names are escaped", () => {
  const rows = (h) => (h.match(/<tr><td>/g) || []).length;
  assert.equal(rows(C.brokersHtml(brokers, false)), 20);
  assert.equal(rows(C.brokersHtml(brokers, true)), 30);
  assert.match(C.brokersHtml(brokers, false), /外資甲&lt;b&gt;/);
  const few = Object.assign({}, brokers, { buy: brokers.buy.slice(0, 2), sell: [] });
  assert.doesNotMatch(C.brokersHtml(few, false), /data-more/);
  assert.match(C.brokersHtml(few, false), /沒有賣超分點/);
});
