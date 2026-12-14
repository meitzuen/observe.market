const { test, expect } = require("@playwright/test");

// industry-research.html renders the bundled JSON: summary table, filters
// and one card per industry.
test.describe("industry research page", () => {
  test("table, industry filter and search", async ({ page }) => {
    await page.goto("/industry-research.html");
    await expect(page.locator("#ir-rows tr")).toHaveCount(57);
    await expect(page.locator("#ir-count")).toHaveText("57 檔");
    await expect(page.locator(".ir-ind")).toHaveCount(16);

    await page.locator('#ir-chips [data-ind="pcb"]').click();
    await expect(page.locator('#ir-chips [data-ind="pcb"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('#ir-rows tr[data-code="3037"]')).toBeVisible();
    await expect(page.locator('#ir-rows tr[data-code="2330"]')).toHaveCount(0);

    await page.locator('#ir-chips [data-ind=""]').click();
    await page.locator("#ir-q").fill("FormFactor");
    await expect(page.locator('#ir-rows tr[data-code="6223"]')).toBeVisible();
    await page.locator("#ir-q").fill("zzzz");
    await expect(page.locator("#ir-rows")).toContainText("沒有符合的股票");

    await expect(page.locator("#ind-foundry")).toContainText("TrendForce");
    await page.screenshot({ path: `test-results/shots/industry-research-${test.info().project.name}.png`, fullPage: true });
  });

  test("shows an error when the data file fails", async ({ page }) => {
    await page.route("**/assets/industry-research.json", (r) => r.fulfill({ status: 500, body: "x" }));
    await page.goto("/industry-research.html");
    await expect(page.locator("#ir-banner")).toContainText("研究資料載入失敗");
  });
});
