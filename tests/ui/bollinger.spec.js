const { test, expect } = require("@playwright/test");

// 布林回測頁：在瀏覽器用 daily_price 快照計算。Fixture 的上市有 40 個交易日，
// 上櫃只有 3 個檔案（應顯示載入失敗，不顯示殘缺結果）。
test.describe("bollinger.html", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
  });

  test("computes from daily_price, filters by zone, handles short history", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/bollinger.html", { waitUntil: "networkidle" });
    await expect(page.locator("#range-hint")).toContainText("觀察期間 20 個交易日");

    // Loosen conditions so the fixture yields rows in both halves.
    await page.fill("#min-tests", "1");
    await page.fill("#min-volume", "0");
    await page.fill("#min-in-zone", "0");
    await page.click("#btn-calc");
    await page.click('.zone-tab[data-zone="all"]');
    await expect(page.locator("#result-list tr").first()).toBeVisible();
    const total = Number(await page.locator("#result-count").textContent());
    expect(total).toBeGreaterThan(0);

    await page.click('.zone-tab[data-zone="upper"]');
    const up = Number(await page.locator("#result-count").textContent());
    await page.click('.zone-tab[data-zone="lower"]');
    const low = Number(await page.locator("#result-count").textContent());
    expect(up + low).toBe(total);

    // impossible condition -> empty state
    await page.fill("#min-tests", "99");
    await page.click("#btn-calc");
    await expect(page.locator(".empty-state")).toBeVisible();

    // tpex fixture lists many dates but has only 3 files: the page reports the
    // gap instead of showing a partial result.
    await page.click('.market-tab[data-market="tpex"]');
    await expect(page.locator("#range-hint")).toContainText("上櫃部分日期資料載入失敗");
    await expect(page.locator(".banner-error")).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe("bollinger.html 權證小哥條件", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
  });

  test("C narrows to upper half; A switches controls and lists squeeze breakouts", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/bollinger.html", { waitUntil: "networkidle" });
    await page.fill("#min-volume", "0");
    await page.dispatchEvent("#min-volume", "change");
    await expect(page.locator("#result-list tr").first()).toBeVisible();
    const before = Number(await page.locator("#result-count").textContent());

    await page.check("#xg-mid");
    await expect(page.locator("#result-summary")).toContainText("小哥 C");
    const withC = Number(await page.locator("#result-count").textContent());
    expect(withC).toBeLessThanOrEqual(before);
    await expect(page.locator("#result-summary")).toContainText("下軌～月線 0 檔");

    await page.click('.strategy-tab[data-strategy="squeeze"]');
    await expect(page.locator("#mode")).toBeHidden();
    await expect(page.locator("#max-bw")).toBeVisible();
    await expect(page.locator("#result-summary")).toContainText("上軌斜率");
    await expect(page.locator("#result-list tr").first()).toBeVisible();

    await page.fill("#min-upper-slope", "999");
    await page.dispatchEvent("#min-upper-slope", "change");
    await expect(page.locator(".empty-state")).toBeVisible();
    expect(errors).toEqual([]);
  });
});
