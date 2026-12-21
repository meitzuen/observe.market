const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../../../docs/assets/surge.js");

const dates = Array.from({ length: 30 }, (_, i) => `2026-${i < 10 ? "01" : "02"}-${String((i % 20) + 1).padStart(2, "0")}`);
const data = {
  asof: dates[29],
  year_start: "2026-01-01",
  dates,
  stocks: [
    { id: "1111", market: "twse", amount20: 1e9, ret20: 30, ev: { c1: [[28, 3], [29, 4]], c2: [[29, 60.5]] } },
    { id: "2222", market: "tpex", amount20: 5e6, ret20: 10, ev: { c2: [[5, 55]], c4: [[27, 6.1]] } },
    { id: "3333", market: "twse", amount20: 2e8, ret20: 80, ev: { c5: [[10, 12], [29, 20]] } },
  ],
};

test("periodStart: last n trading days, year start, everything", () => {
  assert.equal(S.periodStart(data, "5"), 25);
  assert.equal(S.periodStart(data, "60"), 0);
  assert.equal(S.periodStart(data, "all"), 0);
  assert.equal(S.periodStart({ ...data, year_start: "2026-02-01" }, "ytd"), 10);
});

test("summarize: counts, last hit and best value inside the period", () => {
  const h = S.summarize(data.stocks[0], 0);
  assert.deepEqual(h.c1, { count: 2, first: 28, last: 29, best: 4 });
  assert.deepEqual(Object.keys(h), ["c1", "c2"]);
  assert.deepEqual(Object.keys(S.summarize(data.stocks[1], 20)), ["c4"]);
});

test("filterStocks: any vs all, period, market and liquidity", () => {
  const ids = (o) => S.filterStocks(data, o).map((s) => s.id).sort();
  assert.deepEqual(ids({ period: "all", mode: "any" }), ["1111", "2222", "3333"]);
  assert.deepEqual(ids({ period: "5", mode: "any" }), ["1111", "2222", "3333"]);
  assert.deepEqual(ids({ period: "5", conds: ["c2"], mode: "any" }), ["1111"]);
  assert.deepEqual(ids({ period: "all", conds: ["c1", "c2"], mode: "all" }), ["1111"]);
  assert.deepEqual(ids({ period: "all", market: "tpex" }), ["2222"]);
  assert.deepEqual(ids({ period: "all", minAmount: 1e7 }), ["1111", "3333"]);
});

test("filterStocks: score counts only selected conditions; default sort by score then recency", () => {
  const rows = S.filterStocks(data, { period: "all", mode: "any" }).sort(S.defaultSort);
  assert.deepEqual(rows.map((r) => [r.id, r.score]), [["1111", 2], ["2222", 2], ["3333", 1]]);
  assert.equal(rows[0].lastDate, dates[29]);
});

test("countByCond: per condition stock counts", () => {
  assert.deepEqual(S.countByCond(data, { period: "all" }), { c1: 1, c2: 2, c3: 0, c4: 1, c5: 1 });
  assert.deepEqual(S.countByCond(data, { period: "5", minAmount: 1e7 }), { c1: 1, c2: 1, c3: 0, c4: 0, c5: 1 });
});
