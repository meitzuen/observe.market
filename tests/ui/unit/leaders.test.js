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

test("industryLeader: 有依據回傳依據，查無回傳 null，沒查證回傳 undefined", () => {
  const data = { evidence: { a: { id: "1", text: "市占第一" } }, groups: { 甲: "a", 乙: null } };
  assert.equal(L.industryLeader("甲", ids("1", "2"), data).text, "市占第一");
  assert.equal(L.industryLeader("甲", ids("2"), data), null);
  assert.equal(L.industryLeader("乙", ids("1"), data), null);
  assert.equal(L.industryLeader("丙", ids("1"), data), undefined);
  assert.equal(L.industryLeader("甲", ids("1"), null), undefined);
});

test("industry-leaders.json: 每個分類都對得到依據，依據都有來源與日期", () => {
  const data = require("../../../docs/assets/industry-leaders.json");
  assert.match(data.asOf, /^\d{4}-\d{2}-\d{2}$/);
  const used = new Set();
  for (const [name, key] of Object.entries(data.groups)) {
    if (key === null) continue;
    assert.ok(data.evidence[key], `${name} 找不到依據 ${key}`);
    used.add(key);
  }
  for (const [key, e] of Object.entries(data.evidence)) {
    assert.ok(used.has(key), `${key} 沒有分類使用`);
    assert.match(e.id, /^\d{4,6}$/, key);
    assert.ok(e.text && e.title, key);
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/, key);
    assert.ok(e.date <= data.asOf, key);
    assert.match(e.url, /^https:\/\//, key);
  }
});
