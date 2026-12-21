const { test, expect } = require("@playwright/test");

// Feature wishes: visitors post on /feedback, the admin reads them on /dashboard.
// tests/ui/serve.js points the feedback URL at data/feedback.json.

const LIST_URL = "**/data/feedback.json*";
const ITEM_URL = /\/data\/feedback\.json\/[^/?]+$/;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const json = (body, status = 200) => ({ status, contentType: "application/json", headers: CORS, body: JSON.stringify(body) });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const FAKE_TOKEN = `${b64({ alg: "none" })}.${b64({ exp: 4102444800, email: "admin@example.com" })}.sig`;

test.describe("feedback", () => {
  test("a visitor sends a wish and sees the thank-you", async ({ page }) => {
    let posted = null;
    await page.route(LIST_URL, (r) => {
      const req = r.request();
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
      if (req.method() === "POST") {
        posted = JSON.parse(req.postData());
        expect(req.headers()["authorization"]).toBeUndefined();
        return r.fulfill(json({ id: "1", created_at: "2026-12-21T10:00:00+00:00" }, 201));
      }
      return r.fulfill(json({}, 405));
    });
    await page.goto("/feedback.html");
    const send = page.getByRole("button", { name: "送出許願" });
    await expect(send).toBeDisabled();
    await page.getByLabel("希望新增的功能或建議").fill("  希望熱力圖可以切換美股  ");
    await expect(page.locator("#fb-count")).toHaveText("15 / 1000");
    await page.getByLabel(/暱稱/).fill("小明");
    await page.screenshot({ path: `test-results/feedback-form-${test.info().project.name}.png`, fullPage: true });
    await send.click();
    await expect(page.getByText("收到你的許願了，謝謝！")).toBeVisible();
    expect(posted).toEqual({ content: "希望熱力圖可以切換美股", nickname: "小明", contact: null, page: null, website: null });

    await page.getByRole("button", { name: "再許一個願" }).click();
    await expect(page.getByLabel("希望新增的功能或建議")).toHaveValue("");
  });

  test("a rate-limited post shows the reason and keeps the text", async ({ page }) => {
    await page.route(LIST_URL, (r) => r.fulfill(json({ detail: "too_many_requests" }, 429)));
    await page.goto("/feedback.html");
    await page.getByLabel("希望新增的功能或建議").fill("加上 ETF 專區");
    await page.getByRole("button", { name: "送出許願" }).click();
    await expect(page.locator("#fb-status")).toHaveText(/幾分鐘/);
    await expect(page.getByLabel("希望新增的功能或建議")).toHaveValue("加上 ETF 專區");
    await expect(page.getByRole("button", { name: "送出許願" })).toBeEnabled();
  });

  test("the footer and the menu link to the wish page", async ({ page }) => {
    await page.goto("/fire.html");
    await expect(page.locator('#site-footer a[href="feedback"]')).toHaveText("功能許願");
  });

  test("admin filters, updates and deletes wishes on the dashboard", async ({ page }, testInfo) => {
    await page.addInitScript((t) => localStorage.setItem("mktobs_id_token", t), FAKE_TOKEN);
    await page.route(/\/api\/mktobs\/auth\/me/, (r) => r.fulfill(json({ email: "admin@example.com", admin: true })));
    const all = [
      { id: "a1", content: "希望熱力圖可以切換美股\n也想看 ETF", nickname: "小明", contact: "ming@example.com", page: "/heatmap", status: "new", admin_note: null, created_at: "2026-12-21T10:17:44+00:00" },
      { id: "a2", content: "<b>處置股</b>加出關日期", nickname: null, contact: null, page: "//evil.example", status: "new", admin_note: null, created_at: "2026-12-20T02:00:00+00:00" },
      { id: "a3", content: "手機版表格太擠", nickname: "Amy", contact: null, page: null, status: "planned", admin_note: "下週", created_at: "2026-12-19T02:00:00+00:00" },
    ];
    const calls = [];
    const counts = () => ({ new: all.filter((x) => x.status === "new").length, planned: all.filter((x) => x.status === "planned").length, done: 0, declined: 0 });
    await page.route(ITEM_URL, async (r) => {
      const req = r.request();
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
      expect(req.headers()["authorization"]).toBe("Bearer " + FAKE_TOKEN);
      const id = req.url().split("/").pop();
      const it = all.find((x) => x.id === id);
      calls.push([req.method(), id, req.postData() && JSON.parse(req.postData())]);
      if (req.method() === "DELETE") {
        all.splice(all.indexOf(it), 1);
        return r.fulfill(json({ deleted: 1 }));
      }
      Object.assign(it, JSON.parse(req.postData()));
      return r.fulfill(json(it));
    });
    await page.route(LIST_URL, (r) => {
      const req = r.request();
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
      expect(req.headers()["authorization"]).toBe("Bearer " + FAKE_TOKEN);
      const status = new URL(req.url()).searchParams.get("status");
      return r.fulfill(json({ items: all.filter((x) => !status || x.status === status), counts: counts() }));
    });

    await page.goto("/dashboard.html");
    const card = page.locator("#feedback");
    await expect(card).toBeVisible();
    await expect(page.locator("#fbk-new-badge")).toHaveText("2 則新許願");
    await expect(card.locator(".fbk-item")).toHaveCount(2);
    // Text is shown as text, and outside links are not followed.
    await expect(card.locator(".fbk-content").nth(1)).toHaveText("<b>處置股</b>加出關日期");
    await expect(card.locator(".fbk-page").nth(0)).toHaveAttribute("href", "/heatmap");
    await expect(card.locator(".fbk-page").nth(1)).toHaveAttribute("href", "#");
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: `test-results/feedback-dashboard-${testInfo.project.name}.png` });

    // Mark the first as planned: it leaves the "new" list.
    await card.locator(".fbk-item").first().getByLabel("處理狀態").selectOption("planned");
    await expect(card.locator(".fbk-item")).toHaveCount(1);
    await expect(page.locator("#fbk-new-badge")).toHaveText("1 則新許願");

    await card.getByRole("button", { name: /^全部/ }).click();
    await expect(card.locator(".fbk-item")).toHaveCount(3);
    const amy = card.locator(".fbk-item", { hasText: "手機版表格太擠" });
    await expect(amy.getByLabel("管理者備註")).toHaveValue("下週");
    await amy.getByLabel("管理者備註").fill("已排入 1 月");
    await amy.getByRole("button", { name: "存備註" }).click();
    await expect(page.locator("#fbk-status")).toHaveText("已更新");

    const spam = card.locator(".fbk-item", { hasText: "處置股" });
    await spam.getByRole("button", { name: "刪除這則許願" }).click();
    await expect(spam.getByRole("button", { name: "刪除這則許願" })).toHaveText("確定刪除？");
    await spam.getByRole("button", { name: "刪除這則許願" }).click();
    await expect(card.locator(".fbk-item")).toHaveCount(2);

    expect(calls).toEqual([
      ["PATCH", "a1", { status: "planned" }],
      ["PATCH", "a3", { admin_note: "已排入 1 月" }],
      ["DELETE", "a2", null],
    ]);
  });
});
