const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../../../docs/assets/reminders.js");

test("activeItems keeps enabled, non-empty reminders and respects the master switch", () => {
  const items = [
    { text: " 月線以下不要做多 ", enabled: true },
    { text: "融資不要超過 100 萬", enabled: false },
    { text: "   " },
    { text: "比特幣是領先指標" },
  ];
  assert.deepEqual(R.activeItems({ items }), ["月線以下不要做多", "比特幣是領先指標"]);
  assert.deepEqual(R.activeItems({ enabled: false, items }), []);
  assert.deepEqual(R.activeItems(null), []);
  assert.deepEqual(R.activeItems({}), []);
});

test("pick never repeats the last reminder when there is another", () => {
  const texts = ["A", "B", "C"];
  for (const r of [0, 0.4, 0.99]) assert.notEqual(R.pick(texts, "A", () => r), "A");
  assert.equal(R.pick(["A"], "A", () => 0.5), "A");
  assert.equal(R.pick([], "A"), null);
  assert.equal(R.pick(texts, null, () => 0.999999), "C");
});

test("isDue waits interval_minutes and honours today's snooze", () => {
  const now = Date.UTC(2026, 11, 19, 6);
  const today = R.taipeiDate(now);
  assert.equal(R.isDue(null, 30, now, null, today), true);
  assert.equal(R.isDue({ at: now - 29 * 60000 }, 30, now, null, today), false);
  assert.equal(R.isDue({ at: now - 30 * 60000 }, 30, now, null, today), true);
  assert.equal(R.isDue({ at: now - 1000 }, 0, now, null, today), true);
  assert.equal(R.isDue(null, 30, now, today, today), false);
  assert.equal(R.isDue(null, 30, now, "2026-12-18", today), true);
});

test("taipeiDate rolls over at Taipei midnight", () => {
  assert.equal(R.taipeiDate(Date.UTC(2026, 11, 19, 15, 59)), "2026-12-19");
  assert.equal(R.taipeiDate(Date.UTC(2026, 11, 19, 16, 0)), "2026-12-20");
});

test("splitText splits numbered and line-separated reminders", () => {
  assert.deepEqual(
    R.splitText("【1) 月線以下不要做多，多是反彈居多。 2) 融資不要開太大，金額不要出過 100萬。3) 比特幣是領先指標】"),
    ["月線以下不要做多，多是反彈居多。", "融資不要開太大，金額不要出過 100萬。", "比特幣是領先指標"],
  );
  assert.deepEqual(R.splitText("- 停損要設\n\n• 不追高\n"), ["停損要設", "不追高"]);
  assert.deepEqual(R.splitText("①不追高 ②要停損"), ["不追高", "要停損"]);
  assert.deepEqual(R.splitText("年線 240 日，停損 1.5 倍"), ["年線 240 日，停損 1.5 倍"]);
  assert.deepEqual(R.splitText("1. 不追高\n2. 要停損"), ["不追高", "要停損"]);
  assert.deepEqual(R.splitText(""), []);
});
