const { test, expect } = require("@playwright/test");

test.describe("us-bills 美國法案進度", () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date("2027-01-03T04:00:00Z"));
  });

  test("lists bills, switches detail and filters by status", async ({ page }, info) => {
    await page.goto("/us-bills");
    await expect(page.locator("#asof")).toContainText("資料日期");
    // 已過的日期不列
    await expect(page.locator("#dates li").first()).toContainText("01/03");
    await expect(page.locator("#bill-detail .ub-points li")).toHaveCount(10);

    await page.locator('[data-bill="baaja"]').click();
    await expect(page.locator("#bill-detail h2")).toHaveText("能源與基建許可改革法");
    await expect(page.locator("#bill-detail")).toBeInViewport();
    await expect(page).toHaveURL(/bill=baaja/);
    await page.screenshot({ path: `test-results/shots/us-bills-${info.project.name}.png`, fullPage: true });

    await page.locator('[data-status="卡關"]').click();
    const n = await page.locator("#rows [data-bill]").count();
    await expect(page.locator('#rows .ub-pill:text-is("卡關")')).toHaveCount(n);
    await expect(page.locator('#rows [aria-pressed="true"]')).toHaveCount(1);
  });

  test("opens the bill in the URL", async ({ page }) => {
    await page.goto("/us-bills?bill=tax");
    await expect(page.locator("#bill-detail h2")).toHaveText("台美避免雙重課稅法案");
    await expect(page.locator('#bill-detail a[href="stock?id=2330"]')).toBeVisible();
  });

  test("shows an error with retry when data fails", async ({ page }) => {
    await page.route("**/assets/us-bills.json", (r) => r.fulfill({ status: 404, body: "x" }));
    await page.goto("/us-bills");
    await expect(page.locator("#page-state")).toContainText("法案資料載入失敗");
    await page.unroute("**/assets/us-bills.json");
    await page.locator('[data-action="retry"]').click();
    await expect(page.locator("#rows [data-bill]").first()).toBeVisible();
  });
});
