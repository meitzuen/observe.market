const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../../../docs/assets/us-bills.js");
const C = require("../../../docs/assets/econ-calendar.js");
const data = require("../../../docs/assets/us-bills.json");

const DATE = /^\d{4}-\d{2}-\d{2}$/;

test("us-bills.json is complete", () => {
  assert.match(data.asOf, DATE);
  const ids = data.bills.map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const b of data.bills) {
    assert.ok(B.STATUSES.includes(b.status), b.id);
    assert.equal(b.stages.length, B.STEPS.length, b.id);
    assert.ok(b.stages.every((s) => B.STAGES[s]), b.id);
    assert.equal(b.points.length, 10, b.id);
    assert.ok(b.points.every((p) => p.title && p.fact && p.tw), b.id);
    assert.ok(b.risks.length && b.risks.every((r) => B.DIRS.includes(r.dir) && r.stocks.length), b.id);
    assert.ok(b.sources.length && b.sources.every((s) => /^https:\/\//.test(s.url)), b.id);
  }
  for (const e of data.events) {
    assert.match(e.date, DATE);
    assert.ok(ids.includes(e.bill), e.title);
  }
});

test("filters, falls back to the first bill and drops past dates", () => {
  const bills = [{ id: "a", status: "卡關" }, { id: "b", status: "已立法" }];
  assert.deepEqual(B.filterBills(bills, "已立法").map((b) => b.id), ["b"]);
  assert.equal(B.filterBills(bills, "").length, 2);
  assert.equal(B.pickBill(bills, "b").id, "b");
  assert.equal(B.pickBill(bills, "zzz").id, "a");
  assert.equal(B.pickBill([], "a"), null);
  const ev = [{ date: "2027-03-01" }, { date: "2026-12-01" }, { date: "2027-01-02" }];
  assert.deepEqual(B.upcoming(ev, "2027-01-02").map((e) => e.date), ["2027-01-02", "2027-03-01"]);
});

test("bill dates work as calendar events but cannot be uploaded", () => {
  const evs = B.calendarEvents(data);
  assert.equal(C.filterEvents(evs, { cats: ["bill"] }).length, data.events.length);
  assert.match(C.toICS(evs), /美國法案/);
  assert.match(C.normalizeEvent({ date: "2027-01-01", category: "bill", title: "x" }, 1).error, /類別/);
});
