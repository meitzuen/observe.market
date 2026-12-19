const { test, expect } = require("@playwright/test");

// Trading reminders: written on /dashboard, pop up at random on other pages.
// tests/ui/serve.js points the reminders URL at data/reminders.json (no items).

const URL = "**/data/reminders.json";
const CORS = { "access-control-allow-origin": "*" };
const json = (body, status = 200) => ({ status, contentType: "application/json", headers: CORS, body: JSON.stringify(body) });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const FAKE_TOKEN = `${b64({ alg: "none" })}.${b64({ exp: 4102444800, email: "admin@example.com" })}.sig`;

const CONFIG = {
  enabled: true,
  admin_only: false,
  interval_minutes: 30,
  items: [
    { text: "月線以下不要做多，多是反彈居多。", enabled: true },
    { text: "融資不要開太大，金額不要超過 100 萬。", enabled: true },
    { text: "比特幣是領先指標", enabled: false },
  ],
  updated_at: "2026-12-19T08:00:00+00:00",
};

test.describe("reminders", () => {
  test("a random enabled reminder pops up, then waits for the interval", async ({ page }) => {
    await page.route(URL, (r) => r.fulfill(json(CONFIG)));
    await page.goto("/ui-gallery.html");
    const card = page.locator(".rmd");
    await expect(card).toBeVisible({ timeout: 10000 });
    const first = await card.locator(".rmd-text").textContent();
    expect(CONFIG.items.slice(0, 2).map((i) => i.text)).toContain(first);
    await expect(card.locator(".rmd-count")).toHaveText(/^[12] \/ 2$/);

    await card.getByRole("button", { name: "下一則 →" }).click();
    await expect(card.locator(".rmd-text")).not.toHaveText(first);

    // Card stays within the viewport on both projects.
    const box = await card.boundingBox();
    const vp = page.viewportSize();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width);

    await card.getByRole("button", { name: "關閉提醒" }).click();
    await expect(card).toHaveCount(0);

    await page.reload();
    await page.waitForTimeout(5500);
    await expect(page.locator(".rmd")).toHaveCount(0);
  });

  test("today's snooze and the master switch stop pop-ups", async ({ page }) => {
    await page.route(URL, (r) => r.fulfill(json({ ...CONFIG, interval_minutes: 0 })));
    await page.goto("/ui-gallery.html");
    await page.locator(".rmd").getByRole("button", { name: "今天不再提醒" }).click({ timeout: 10000 });
    await page.reload();
    await page.waitForTimeout(5500);
    await expect(page.locator(".rmd")).toHaveCount(0);

    await page.evaluate(() => localStorage.clear());
    await page.unroute(URL);
    await page.route(URL, (r) => r.fulfill(json({ ...CONFIG, enabled: false, interval_minutes: 0 })));
    await page.reload();
    await page.waitForTimeout(5500);
    await expect(page.locator(".rmd")).toHaveCount(0);
  });

  test("admin pastes, edits and saves reminders on the dashboard", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    await page.addInitScript((t) => localStorage.setItem("mktobs_id_token", t), FAKE_TOKEN);
    await page.route(/\/api\/mktobs\/auth\/me/, (r) => r.fulfill(json({ email: "admin@example.com", admin: true })));
    let saved = null;
    await page.route(URL, async (r) => {
      const req = r.request();
      expect(req.headers()["authorization"]).toBe("Bearer " + FAKE_TOKEN);
      if (req.method() === "PUT") {
        saved = JSON.parse(req.postData());
        return r.fulfill(json({ ...saved, updated_at: "2026-12-19T09:00:00+00:00" }));
      }
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: { ...CORS, "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
      return r.fulfill(json({ enabled: true, admin_only: false, interval_minutes: 30, items: [], updated_at: null }));
    });
    await page.goto("/dashboard.html");
    const card = page.locator("#reminders");
    await expect(card).toBeVisible();
    await expect(page.locator("#rmd-status")).toHaveText("尚未設定提醒");

    await card.getByText("一次貼上多則", { exact: true }).click();
    await page.locator("#rmd-bulk").fill("【1) 月線以下不要做多，多是反彈居多。 2) 融資不要開太大，金額不要出過 100萬。3) 比特幣是領先指標】");
    await page.getByRole("button", { name: "拆成多則加入" }).click();
    await expect(page.locator(".rmd-item")).toHaveCount(3);
    await expect(page.locator("#rmd-count")).toHaveText("共 3 則，3 則會隨機跳出");

    await page.getByRole("button", { name: "第 3 則上移" }).click();
    await expect(page.getByLabel("第 2 則提醒")).toHaveValue("比特幣是領先指標");
    await page.locator(".rmd-item").nth(2).getByLabel("啟用").uncheck();
    await page.locator("#rmd-interval").selectOption("60");
    await page.locator("#rmd-admin-only").check();

    await page.getByRole("button", { name: "預覽跳出效果" }).click();
    await expect(page.locator(".rmd")).toBeVisible();
    await expect(page.locator(".rmd .rmd-count")).toHaveText(/ \/ 2$/);

    await page.getByRole("button", { name: "儲存提醒" }).click();
    await expect(page.locator("#rmd-status")).toHaveText(/已儲存/);
    expect(saved).toEqual({
      enabled: true,
      admin_only: true,
      interval_minutes: 60,
      items: [
        { text: "月線以下不要做多，多是反彈居多。", enabled: true },
        { text: "比特幣是領先指標", enabled: true },
        { text: "融資不要開太大，金額不要出過 100萬。", enabled: false },
      ],
    });
    await expect(page.getByRole("button", { name: "儲存提醒" })).toBeDisabled();
  });
});
