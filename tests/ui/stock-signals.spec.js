const { test, expect } = require("@playwright/test");

// 個股頁「訊號總覽」. The fixture twse/stock_signals.json has signals for 2330 only.
const open = (page, id = "2330") => page.goto(`/stock.html?id=${id}`, { waitUntil: "networkidle" });
const row = (page, name) => page.locator("#signal-overview").locator("tr, .sg-item").filter({ hasText: name });

test("lists signals newest first with marks on the chart", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await open(page);
  const card = page.locator("#signal-overview");
  await expect(card).toBeVisible();
  await expect(card.locator(".sg-summary strong")).toHaveText("10/22 符合 3 個策略：偏多 3、偏空 0");
  await expect(card.locator(".sg-name a")).toHaveText([
    "向上跳空", "動能：趨勢", "頭肩頂跌破", "動能：均值回歸", "動能：趨勢", "VCP 型態",
  ]);
  await expect(card.locator(".sg-chart .sg-long")).toHaveCount(4);
  await expect(card.locator(".sg-chart .sg-short")).toHaveCount(1);
  await expect(card).toContainText("剛觸發");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test("holding-period buttons switch the backtest numbers", async ({ page }) => {
  await open(page);
  const gap = row(page, "向上跳空");
  const before = await gap.textContent();
  await page.locator('#signal-overview [data-hold="60"]').click();
  await expect(page.locator('#signal-overview [data-hold="60"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('#signal-overview [data-hold="60"]')).toBeFocused();
  expect(await gap.textContent()).not.toBe(before);
});

test("a stock with no recent signals says so", async ({ page }) => {
  await page.route(/twse\/stock_signals\.json$/, (r) =>
    r.fulfill({ json: { dates: ["2026-10-21", "2026-10-22"], stocks: {} } }),
  );
  await open(page);
  await expect(page.locator("#signal-overview")).toContainText("10/21～10/22 這 2 個交易日沒有觸發任何策略");
});

test("missing signal file hides the card, missing backtests keep the signals", async ({ page }) => {
  await page.route(/\/(backtest|momentum_backtest)\.json$/, (r) => r.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator("#signal-overview .sg-name a")).toHaveCount(6);
  await expect(page.locator("#signal-overview .sg-badge")).toHaveCount(0);
  await expect(page.locator("#signal-overview .sg-note")).toContainText("暫時載入不到");

  await page.route(/twse\/stock_signals\.json$/, (r) => r.fulfill({ status: 404 }));
  await open(page);
  await expect(page.locator("#priceChart")).toBeVisible();
  await expect(page.locator("#signal-overview")).toBeHidden();
});
