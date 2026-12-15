const { test, expect } = require("@playwright/test");

// Behaviour spec for tech-signals.html. Desktop only; asserts behaviours,
// not specific stock values.

test.describe("tech-signals.html behaviour", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
  });

  const sigData = (u) => /\/data\/(twse|tpex)\/(new_high_breakout|rsi2_oversold|nr7_breakout)\/.+\.json$/.test(u.pathname);

  test("rows render, type tabs switch dataset, columns and note; sort toggles", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/tech-signals.html", { waitUntil: "networkidle" });
    await expect(page.locator("#result-list tr").first()).toBeVisible();
    await expect(page.locator("#result-head")).toContainText("前高");
    await expect(page.locator('[data-note="new_high_breakout"]')).toBeVisible();

    const req = page.waitForRequest((r) => /\/twse\/rsi2_oversold\/.+\.json$/.test(r.url()));
    await page.click('.type-tab[data-type="rsi2_oversold"]');
    await req;
    await expect(page.locator("#result-head")).toContainText("RSI(2)");
    await expect(page.locator('[data-note="rsi2_oversold"]')).toBeVisible();
    await expect(page.locator('[data-note="new_high_breakout"]')).toBeHidden();

    await page.click('.type-tab[data-type="nr7_breakout"]');
    await expect(page.locator("#result-list tr")).toHaveCount(2);
    const first = await page.locator("#result-list tr td:first-child").first().textContent();
    await page.click('#result-head th[data-sort="breakout_pct"]');
    const flipped = await page.locator("#result-list tr td:first-child").first().textContent();
    expect(flipped).not.toBe(first);

    const tpexReq = page.waitForRequest((r) => /\/tpex\/nr7_breakout\/.+\.json$/.test(r.url()));
    await page.click('.market-tab[data-market="tpex"]');
    await tpexReq;
    expect(errors).toEqual([]);
  });

  test("failed data request shows error banner, Retry recovers", async ({ page }) => {
    await page.route(sigData, (route) => route.abort());
    await page.goto("/tech-signals.html", { waitUntil: "networkidle" });
    await expect(page.locator(".banner-error")).toContainText("資料載入失敗");
    await page.unroute(sigData);
    await page.click('.banner-error [data-action="retry"]');
    await expect(page.locator("#result-list tr").first()).toBeVisible();
  });
});
