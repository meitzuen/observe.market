const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../../../docs/assets/leaders.js");

const ids = (...a) => a.map((id) => ({ id, label: id }));

test("rank: 依市值排序，只標前 3 名，缺市值的排最後且不標", () => {
  const r = L.rank(ids("1", "2", "3", "4", "5", "6"), { 2: 50, 3: 900, 4: 10, 6: 300 });
  assert.deepEqual(r.map((m) => [m.id, m.rank]), [["3", 1], ["6", 2], ["2", 3], ["4", null], ["1", null], ["5", null]]);
  assert.equal(r[0].cap, 900);
  assert.equal(r[5].cap, null);
});

test("rank: 沒有市值資料時維持原順序；只有一檔有市值時不標", () => {
  assert.deepEqual(L.rank(ids("9", "1"), null).map((m) => [m.id, m.rank]), [["9", null], ["1", null]]);
  assert.deepEqual(L.rank(ids("9", "1"), { 1: 5 }).map((m) => [m.id, m.rank]), [["1", null], ["9", null]]);
});

test("capText: 億與兆", () => {
  assert.equal(L.capText(556249.34), "55.62 兆");
  assert.equal(L.capText(1317.47), "1,317 億");
  assert.equal(L.capText(0.3), "1 億");
  assert.equal(L.capText(null), "");
});
