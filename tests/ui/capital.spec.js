const { test, expect } = require("@playwright/test");

test.describe("capital 股本分類", () => {
  const list = (info) => (info.project.name === "mobile" ? "#result-cards .cap-card" : "#result-list tr");
  const count = async (page) => parseInt((await page.locator("#result-count").textContent()).replace(",", ""), 10);

  test("switches size, industry and market", async ({ page }, info) => {
    await page.goto("/capital");
    await expect(page.locator('[data-size="large"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#asof")).toContainText("股價 2026-10-22");
    // 預設依股本由大到小，台積電股本最大
    await expect(page.locator(list(info)).first()).toContainText("台積電");
    await expect(page.locator(list(info)).first()).toContainText("%");

    await page.locator('[data-size="small"]').click();
    await expect(page.locator("#result-title")).toHaveText("小型股");
    const small = await count(page);
    expect(small).toBeGreaterThan(100);

    const chip = page.locator("#industry-chips .chip").nth(1);
    const name = await chip.getAttribute("data-industry");
    await chip.click();
    await expect(page.locator("#result-title")).toHaveText("小型股・" + name);
    expect(await count(page)).toBeLessThan(small);

    await page.locator('[data-market="tpex"]').click();
    await expect(page.locator(list(info)).first()).toContainText("上櫃");
    await expect(page).toHaveURL(/size=small.*market=tpex/);

    await page.reload();
    await expect(page.locator('[data-size="small"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-market="tpex"]')).toHaveAttribute("aria-pressed", "true");
  });

  test("searches, shows more and reports an empty result", async ({ page }, info) => {
    await page.goto("/capital?size=mid");
    await expect(page.locator(list(info))).toHaveCount(100);
    await page.locator("#more-btn").click();
    await expect(page.locator(list(info))).toHaveCount(200);
    await page.locator("#query").fill("查不到的公司");
    await expect(page.locator("#result-state")).toContainText("沒有符合的個股");
    await expect(page.locator("#more-btn")).toBeHidden();
  });

  test("still lists stocks when prices fail to load", async ({ page }, info) => {
    await page.route("**/daily_price/*.json", (r) => r.fulfill({ status: 404, body: "x" }));
    await page.goto("/capital");
    await expect(page.locator("#price-note")).toContainText("股價載入失敗");
    await expect(page.locator(list(info)).first()).toContainText("台積電");
  });

  test("sorts by a column", async ({ page }, info) => {
    test.skip(info.project.name === "mobile", "table is desktop only");
    await page.goto("/capital");
    await page.locator('#result-head [data-key="pct"]').click();
    await expect(page.locator('th[aria-sort="descending"]')).toContainText("漲跌");
    const cells = await page.locator("#result-list tr td:nth-child(6)").allTextContents();
    const nums = cells.map(parseFloat).filter((n) => !Number.isNaN(n));
    expect(nums).toEqual([...nums].sort((a, b) => b - a));
  });
});
