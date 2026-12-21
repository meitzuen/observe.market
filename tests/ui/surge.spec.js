const { test, expect } = require("@playwright/test");

// fixtures/data/surge/screen.json：由 src/build_surge.py 在 fixture 日 K 上產生，另加一檔創高範例 9999
test.describe("surge 飆股篩選", () => {
  test("loads, filters by condition, mode, period and market", async ({ page }, info) => {
    await page.goto("/surge.html");
    const count = page.locator("#result-count");
    await expect(page.locator("#asof")).toContainText("資料日期 2026-10-22");
    await expect(count).not.toHaveText("0");

    await page.locator('[data-period="all"]').click();
    const all = Number(await count.textContent());
    expect(all).toBeGreaterThan(5);
    await expect(page.locator('[data-count="c5"]')).toContainText("1");

    // 只留「創高多頭」：只剩範例那檔
    for (const k of ["c1", "c2", "c3", "c4"]) await page.locator(`.rule.cond[data-cond="${k}"]`).click();
    await expect(page.locator('.rule.cond[data-cond="c1"]')).toHaveAttribute("aria-pressed", "false");
    await expect(count).toHaveText("1");
    const visible = info.project.name === "mobile" ? "#result-cards" : "#result-list";
    await expect(page.locator(visible)).toContainText("創高範例");

    // 全部取消 → 提示至少勾一個
    await page.locator('.rule.cond[data-cond="c5"]').click();
    await expect(page.locator("#result-state")).toContainText("請至少勾選一個條件");

    // 連板＋一個月 50% 同時成立 ≤ 只要任一
    await page.locator('.rule.cond[data-cond="c1"]').click();
    await page.locator('.rule.cond[data-cond="c2"]').click();
    const anyN = Number(await count.textContent());
    await page.locator('[data-mode="all"]').click();
    const allN = Number(await count.textContent());
    expect(allN).toBeLessThanOrEqual(anyN);

    await page.locator('[data-mode="any"]').click();
    await page.locator('[data-market="tpex"]').click();
    expect(Number(await count.textContent())).toBeLessThanOrEqual(anyN);
  });

  test("sorts by a column", async ({ page }, info) => {
    test.skip(info.project.name === "mobile", "table is desktop only");
    await page.goto("/surge.html");
    await page.locator('[data-period="all"]').click();
    await page.locator('#result-head [data-key="ret20"]').click();
    await expect(page.locator('#result-head th[aria-sort="descending"]')).toContainText("近 20 日");
    const vals = await page.locator("#result-list tr td:nth-child(5)").allTextContents();
    const nums = vals.map((v) => parseFloat(v));
    expect(nums).toEqual([...nums].sort((a, b) => b - a));
  });
});
