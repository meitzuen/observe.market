const { test, expect } = require("@playwright/test");

// 布林回測頁：在瀏覽器用 daily_price 快照計算。Fixture 的上市有 40 個交易日，
// 上櫃只有 3 個檔案（應顯示載入失敗，不顯示殘缺結果）。
test.describe("bollinger.html", () => {
  test("Q4/Q5 use fixed filters, exact index date and the selected volume limit", async ({ page }) => {
    const days = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
    await page.route("**/data/manifest.json", (route) => route.fulfill({
      json: { twse: { daily_price: days }, tpex: { daily_price: [] } },
    }));
    await page.route("**/data/twse/index_history.json", (route) => route.fulfill({
      json: days.slice(0, 39).map((d, i) => ({ date: "115/" + d.slice(5).replace("-", "/"), index: 100 + i })),
    }));
    await page.route("**/data/twse/daily_price/*.json", (route) => {
      const i = days.indexOf(route.request().url().split("/").pop().slice(0, 10));
      const c = 100 + i * 2;
      return route.fulfill({ json: ["1234", "5678"].map((id, j) => ({
        id, name: id, open: c, close: c, high: c + 1, low: i === 38 ? c - 20 : c - 1,
        volume: i === 38 ? [600000, 1000000][j] : 2000000,
      })) });
    });
    await page.goto("/bollinger.html");
    await page.fill("#min-volume", "99999");
    await page.fill("#lookback", "5");
    await page.click('[data-strategy="q4"]');
    await expect(page.locator("#q-market")).toContainText("缺少");
    await page.selectOption("#date-picker", days[38]);
    await expect(page.locator("#result-list tr")).toHaveCount(2);
    await expect(page.locator("#min-volume")).toBeHidden();
    await page.click('[data-strategy="q5"]');
    await expect(page.locator("#result-list tr")).toHaveCount(1);
    await expect(page.locator("#result-list")).toContainText("1234");
    await page.click('[data-strategy="pullback"]');
    await expect(page.locator("#lookback")).toHaveValue("5");
  });

});

test.describe("bollinger.html desktop", () => {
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
    await expect(page.locator("#result-summary")).toContainText("月線斜率");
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
