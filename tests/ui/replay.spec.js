const { test, expect } = require("@playwright/test");

// 合成一檔每天漲 1 元的股票，讓損益可以手算；圖表元件走 CDN，擋掉也不影響下單流程。
const day = (i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
const bars = Array.from({ length: 150 }, (_, i) => ({ date: day(i), open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 5_000_000 }));

test.beforeEach(async ({ page }) => {
  await page.route("**/data/stock_info.json", (r) => r.fulfill({ json: { 1234: { name: "測試股", type: "twse" }, 7777: { name: "興櫃股", type: "emerging" } } }));
  await page.route("**/data/twse/stock_history/1234.json", (r) => r.fulfill({ json: bars }));
  await page.route("**/data/twse/adj_factor.json", (r) => r.fulfill({ json: { events: {} } }));
});

async function startPicked(page) {
  await page.goto("/replay");
  await page.locator('[data-mode="pick"]').click();
  await page.locator("#f-stock").fill("1234");
  await page.locator("#f-date").fill(day(80));
  await page.locator("#f-length").selectOption("30");
  await page.locator("#start-btn").click();
  await expect(page.locator("#symbol")).toHaveText("1234 測試股");
}

test("picked stock: order fills at the next open, exits, and the report is saved", async ({ page }) => {
  await startPicked(page);
  await expect(page.locator("#progress-text")).toHaveText("第 0 / 30 根");
  await page.locator('[data-stop="0.05"]').click();
  await expect(page.locator("#o-stop")).toHaveValue("171.00");
  await page.locator("#o-qty").fill("1000");
  await page.locator("#order-btn").click();
  await expect(page.locator("#pending-text")).toContainText("做多 1,000 股");
  await page.locator("#next-btn").click();
  await expect(page.locator("#pos-text")).toContainText("多單 1,000 股");
  await expect(page.locator("#log")).toContainText("@ 181.00");
  await expect(page.locator('#dir-seg [data-dir="-1"]')).toBeDisabled();

  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#progress-text")).toHaveText("第 2 / 30 根");
  await page.locator('[data-exit="1"]').click();
  await page.locator("#next-btn").click();
  await expect(page.locator("#position")).toBeHidden();
  await page.locator("#end-btn").click();

  // 181 買、183 賣 1,000 股：2,000 − 手續費 257.9 − 260.8 − 證交稅 549 = 932
  await expect(page.locator("#report-stats")).toContainText("+932");
  await expect(page.locator("#trades tbody tr")).toHaveCount(1);
  await expect(page.locator("#review")).toContainText("每一筆都有設停損");
  await page.reload();
  await expect(page.locator("#history-table")).toContainText("1234 測試股");
});

test("invalid stop and unknown stock are explained", async ({ page }) => {
  await page.goto("/replay");
  await page.locator('[data-mode="pick"]').click();
  await page.locator("#f-stock").fill("7777");
  await page.locator("#start-btn").click();
  await expect(page.locator("#setup-msg")).toContainText("找不到這檔上市櫃股票");
  await startPicked(page);
  await page.locator("#o-stop").fill("999");
  await page.locator("#o-qty").fill("10");
  await page.locator("#order-btn").click();
  await expect(page.locator("#order-msg")).toHaveText("做多的停損價要低於現價");
});

test("blind mode hides the name and dates until the end", async ({ page }) => {
  await page.goto("/replay");
  await page.locator("#start-btn").click();
  await expect(page.locator("#symbol")).toHaveText("神秘台股");
  const text = await page.locator("#play").innerText();
  expect(text).not.toContain("1234");
  expect(text).not.toContain("測試股");
  expect(text).not.toContain("2026-");
  // 游標停在圖上時 OHLC 會顯示指到的那一根，先移開才會是最新一根
  await page.mouse.move(0, 0);
  await expect(page.locator("#ohlc")).toContainText("收 100.00");
  await page.locator("#speed").selectOption("300");
  await page.locator("#play-btn").click();
  await expect(page.locator("#report")).toBeVisible({ timeout: 80000 });
  await expect(page.locator("#reveal")).toContainText("1234 測試股");
  await expect(page.locator("#reveal")).toContainText("共 60 根");
});
