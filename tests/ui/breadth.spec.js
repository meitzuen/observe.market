const { test, expect } = require("@playwright/test");

// breadth.html: score, six components and the two charts from
// data/breadth/{market}.json; TPEx without data shows the empty state.
test.describe("market breadth page", () => {
  test("renders the TWSE score and components", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/breadth.html");
    await expect(page.locator(".br-score-value")).toHaveText("18.5");
    await expect(page.locator(".br-zone")).toHaveText("危急");
    await expect(page.locator(".br-comp")).toHaveCount(6);
    await expect(page.locator("#br-headline")).toContainText("12.8%");
    await expect(page.locator("#br-headline")).toContainText("Pink Zone");
    await expect(page.locator("#br-chart-note")).toContainText("2026-12-14");
    await expect(page.locator("#main")).not.toContainText("持股");
    await page.locator('.br-range [data-days="0"]').click();
    await expect(page.locator('.br-range [data-days="0"]')).toHaveClass(/active/);
    await page.screenshot({ path: `test-results/shots/breadth-${test.info().project.name}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });

  test("switching to TPEx without data shows the empty state", async ({ page }) => {
    await page.goto("/breadth.html");
    await expect(page.locator(".br-score-value")).toHaveText("18.5");
    await page.locator('.tab[data-market="tpex"]').click();
    await expect(page.locator("#br-state")).toContainText("上櫃的寬度資料還沒產生");
    await expect(page).toHaveURL(/m=tpex/);
    await page.locator('.tab[data-market="twse"]').click();
    await expect(page.locator(".br-score-value")).toHaveText("18.5");
  });

  test("shows an error when the file fails", async ({ page }) => {
    await page.route("**/data/breadth/twse.json", (r) => r.fulfill({ status: 500, body: "x" }));
    await page.goto("/breadth.html");
    await expect(page.locator("#br-state")).toContainText("寬度資料載入失敗");
  });
});
