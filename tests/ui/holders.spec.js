const { test, expect } = require("@playwright/test");

// holders.html: ranking from data/tdcc/summary.json, presets, and the per-stock chart.
test.describe("big holders page", () => {
  test("lists stocks, filters and opens a chart", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/holders.html");
    await expect(page.locator("#hd-date")).toHaveText("2026-12-18");
    await expect(page.locator("#hd-count")).toHaveText("6");
    // default sort: 1-week change, largest first
    await expect(page.locator("#hd-list tr").first()).toHaveAttribute("data-id", "2367");

    await page.locator('[data-preset="distribute"]').click();
    await expect(page.locator("#hd-count")).toHaveText("2");
    await expect(page).toHaveURL(/f=distribute/);

    await page.locator('[data-market="tpex"]').click();
    await expect(page.locator("#hd-list tr")).toHaveCount(1);
    await page.locator('#hd-list tr[data-id="3491"] td').nth(2).click();
    await expect(page.locator("#hd-detail")).toBeVisible();
    await expect(page.locator("#hd-detail-title")).toHaveText("3491 昇達科");
    await expect(page.locator("#hd-chart .hd-b1000")).toHaveCount(1);
    await expect(page).toHaveURL(/id=3491/);

    await page.locator('[data-window="4"]').click();
    await expect(page.locator("#hd-head")).toContainText("4 週變化");
    await page.screenshot({ path: `test-results/shots/holders-${test.info().project.name}.png`, fullPage: true });

    await page.locator("#hd-close").click();
    await expect(page.locator("#hd-detail")).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("search and sort by column", async ({ page }) => {
    await page.goto("/holders.html?m=all");
    await page.locator("#hd-search").fill("台");
    await expect(page.locator("#hd-list tr")).toHaveCount(2);
    await page.locator("#hd-search").fill("");
    await page.locator('th[data-sort="big"]').click();
    await expect(page.locator("#hd-list tr").first()).toHaveAttribute("data-id", "2330");
  });

  test("shows the empty state before the first run and an error on failure", async ({ page }) => {
    await page.route("**/data/tdcc/summary.json", (r) => r.fulfill({ status: 404, body: "x" }));
    await page.goto("/holders.html");
    await expect(page.locator("#hd-state")).toContainText("集保資料還沒產生");
    await page.unroute("**/data/tdcc/summary.json");
    await page.route("**/data/tdcc/summary.json", (r) => r.fulfill({ status: 500, body: "x" }));
    await page.reload();
    await expect(page.locator("#hd-state")).toContainText("集保資料載入失敗");
  });
});
