const { test, expect } = require("@playwright/test");

// Admin-set nav order: the header applies the cached order at once and the
// server's order in the background; /dashboard edits and saves it.
// tests/ui/serve.js points the nav order URL at data/nav_order.json.

const NAV_URL = "**/data/nav_order.json";
const CORS = { "access-control-allow-origin": "*" };
const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  headers: CORS,
  body: JSON.stringify(body),
});
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const FAKE_TOKEN = `${b64({ alg: "none" })}.${b64({ exp: 4102444800, email: "admin@example.com" })}.sig`;

const ORDER = {
  groups: [
    { label: "策略", items: ["vcp", "disposal", "bollinger"] },
    { label: "市場", items: [] },
  ],
  updated_at: "2026-12-15T08:00:00+00:00",
};

test.describe("nav order", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
  });

  test("header follows the server order", async ({ page }) => {
    await page.route(NAV_URL, (r) => r.fulfill(json(ORDER)));
    await page.goto("/ui-gallery.html", { waitUntil: "networkidle" });
    const buttons = page.locator("#site-header .nav-group-btn");
    await expect(buttons.first()).toHaveText("策略");
    await expect(buttons.nth(1)).toHaveText("市場");
    await buttons.first().click();
    const items = page.locator("#mega-0 .mega-item b");
    await expect(items).toHaveCount(6);
    await expect(items.nth(0)).toHaveText("處置策略");
    await expect(items.nth(1)).toHaveText("布林回測");
    await expect(items.nth(2)).toHaveText("策略回測");
  });

  test("cached order renders before the API answers; API failure keeps it", async ({ page }) => {
    await page.addInitScript((o) => localStorage.setItem("mktobs_nav_order", JSON.stringify(o)), ORDER);
    await page.route(NAV_URL, (r) => r.abort());
    await page.goto("/ui-gallery.html");
    await expect(page.locator("#site-header .nav-group-btn").first()).toHaveText("策略");
  });

  test("admin reorders and saves on the dashboard", async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem("mktobs_id_token", t), FAKE_TOKEN);
    await page.route(/\/api\/mktobs\/auth\/me/, (r) => r.fulfill(json({ email: "admin@example.com", admin: true })));
    let saved = null;
    await page.route(NAV_URL, async (r) => {
      const req = r.request();
      if (req.method() === "PUT") {
        expect(req.headers()["authorization"]).toBe("Bearer " + FAKE_TOKEN);
        saved = JSON.parse(req.postData());
        return r.fulfill(json({ ...saved, updated_at: "2026-12-15T08:05:00+00:00" }));
      }
      return r.fulfill(json({ groups: [], updated_at: null }));
    });
    await page.goto("/dashboard.html");
    const card = page.locator("#nav-order");
    await expect(card).toBeVisible();
    await expect(page.locator("#no-save")).toBeDisabled();

    await card.getByRole("button", { name: "選股 上移", exact: true }).click();
    await card.getByRole("button", { name: "布林選股 上移", exact: true }).click();
    await expect(page.locator("#no-save")).toBeEnabled();
    await page.locator("#no-save").click();
    await expect(page.locator("#no-status")).toHaveText("已儲存");

    expect(saved.groups[0].label).toBe("選股");
    expect(saved.groups[0].items.slice(0, 2)).toEqual(["bollinger-screener", "screener"]);
    expect(saved.groups[1].label).toBe("市場");
    // The header updates without a reload, and the order is cached for next time.
    await expect(page.locator("#site-header .nav-group-btn").first()).toHaveText("選股");
    const cached = await page.evaluate(() => JSON.parse(localStorage.getItem("mktobs_nav_order")));
    expect(cached.groups[0].label).toBe("選股");
  });

  test("hidden pages leave the menu and search; an all-hidden group disappears", async ({ page }) => {
    const order = { groups: [], hidden: ["vcp", "day-trade-calculator", "xiaoge-strategy"] };
    await page.route(NAV_URL, (r) => r.fulfill(json(order)));
    await page.goto("/ui-gallery.html", { waitUntil: "networkidle" });
    const buttons = page.locator("#site-header .nav-group-btn");
    await expect(buttons).toHaveCount(6);
    await expect(buttons.filter({ hasText: "當沖" })).toHaveCount(0);
    await page.locator("[data-open-search]").click();
    await page.locator("#search-input").fill("型態");
    await expect(page.locator(".search-item").first()).toContainText("頭肩型態");
    await expect(page.locator(".search-item", { hasText: "VCP型態" })).toHaveCount(0);
    await expect(page.locator('#site-header .mega-item[href="vcp"]')).toHaveCount(0);
    await expect(page.locator('#site-header .mega-item[href="disposal"]')).toHaveCount(1);
  });

  test("admin hides a page on the dashboard and saves", async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem("mktobs_id_token", t), FAKE_TOKEN);
    await page.route(/\/api\/mktobs\/auth\/me/, (r) => r.fulfill(json({ email: "admin@example.com", admin: true })));
    let saved = null;
    await page.route(NAV_URL, async (r) => {
      const req = r.request();
      if (req.method() === "PUT") {
        saved = JSON.parse(req.postData());
        return r.fulfill(json({ ...saved, updated_at: "2026-12-17T08:05:00+00:00" }));
      }
      return r.fulfill(json({ groups: [], hidden: [], updated_at: null }));
    });
    await page.goto("/dashboard.html");
    const card = page.locator("#nav-order");
    await expect(card).toBeVisible();
    await expect(page.locator('#site-header .mega-item[href="surge"]')).toHaveCount(1);
    await card.getByRole("button", { name: "飆股 隱藏", exact: true }).click();
    await expect(card.getByRole("button", { name: "飆股 顯示", exact: true })).toBeVisible();
    await page.locator("#no-save").click();
    await expect(page.locator("#no-status")).toHaveText("已儲存");
    expect(saved.hidden).toEqual(["surge"]);
    // The header drops it without a reload; the dashboard still lists it to show again.
    await expect(page.locator('#site-header .mega-item[href="surge"]')).toHaveCount(0);
    await card.getByRole("button", { name: "飆股 顯示", exact: true }).click();
    await expect(page.locator("#no-save")).toBeEnabled();
  });
});
