const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../../../docs/assets/feedback.js");

test("buildPayload trims, drops empty optional fields and caps lengths", () => {
  assert.deepEqual(F.buildPayload({ content: "  美股熱力圖 ", nickname: " ", contact: "a@b.c ", page: "/heatmap" }), {
    content: "美股熱力圖",
    nickname: null,
    contact: "a@b.c",
    page: "/heatmap",
    website: null,
  });
  assert.equal(F.buildPayload({ content: "x", nickname: "n".repeat(60) }).nickname.length, 40);
});

test("buildPayload refuses an empty or too long wish", () => {
  assert.ok(F.buildPayload({ content: "   " }).error);
  assert.ok(F.buildPayload({}).error);
  assert.ok(F.buildPayload({ content: "x".repeat(1001) }).error);
  assert.equal(F.buildPayload({ content: "x".repeat(1000) }).content.length, 1000);
});

test("submit posts JSON without cookies and surfaces the status on failure", async () => {
  let call;
  const ok = async (url, init) => {
    call = { url, init };
    return { ok: true, json: async () => ({ id: "1" }) };
  };
  assert.deepEqual(await F.submit({ content: "a" }, ok), { id: "1" });
  assert.equal(call.url, F.FEEDBACK_URL);
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.credentials, "omit");
  assert.deepEqual(JSON.parse(call.init.body), { content: "a" });

  await assert.rejects(F.submit({ content: "a" }, async () => ({ ok: false, status: 429 })), (e) => {
    assert.equal(e.status, 429);
    assert.match(e.message, /幾分鐘/);
    return true;
  });
});

test("formatTime shows Taipei time and statusLabel falls back to new", () => {
  assert.equal(F.formatTime("2026-12-21T10:17:44+00:00"), "2026/12/21 18:17");
  assert.equal(F.formatTime(null), "");
  assert.equal(F.formatTime("oops"), "");
  assert.equal(F.statusLabel("done"), "已完成");
  assert.equal(F.statusLabel("???"), "新許願");
});
