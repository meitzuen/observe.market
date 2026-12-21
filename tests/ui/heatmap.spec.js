const { test, expect } = require("@playwright/test");

test("sector map, ticker search, drilldown and list link", async ({ page }) => {
  await page.goto("/heatmap");
  await expect(page.locator("#treemap .tile").first()).toBeVisible();
  await page.getByRole("button", { name: "等大顯示" }).click();
  await expect(page.locator("#treemap.equal strong")).toHaveCount(await page.locator(".rank-item").count());
  await page.getByRole("button", { name: "依金額縮放" }).click();
  await page.locator("#query").fill("2330");
  await page.locator("#treemap").getByRole("button", { name: /半導體業/ }).click();
  await expect(page.locator("#group-name")).toHaveText("半導體業");
  await page.getByRole("button", { name: "列表" }).click();
  await expect(page.locator('table a[href="stock?id=2330"]')).toContainText("台積電");
  await page.locator("#back").click();
  await expect(page.locator("#query")).toHaveValue("2330");
  await expect(page.locator("#treemap .tile")).toHaveCount(1);
  await page.locator("#market").selectOption("tpex");
  await expect(page.locator(".empty-title")).toBeVisible();
  await page.getByRole("button", { name: "清除篩選" }).click();
  await expect(page.locator("#treemap .tile").first()).toBeVisible();
});

test("theme filters survive opening the constituents, sorting and returning", async ({ page }) => {
  await page.goto("/heatmap?view=themes&market=twse");
  await page.locator("#minimum").selectOption("3");
  await page.locator("#sort").selectOption("twenty");
  await expect(page.locator(".theme-card").first()).toContainText("近 20 日");
  const name = await page.locator(".theme-title strong").first().textContent();
  await page.locator(".theme-card").first().click();
  await expect(page.locator("#group-name")).toHaveText(name);
  await page.getByRole("button", { name: "5 日", exact: true }).click();
  await expect(page.locator("#treemap .tile").first()).toBeVisible();
  await page.locator("#back").click();
  await expect(page.locator(".theme-title strong").first()).toHaveText(name);
  await expect(page.locator("#minimum")).toHaveValue("3");
  await expect(page.locator("#sort")).toHaveValue("twenty");
  await expect(page.locator("#market")).toHaveValue("twse");
  await expect(page.locator("#date")).toHaveValue("2026-10-22");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("a missing historical file preserves the theme board and can be retried", async ({ page }) => {
  const past = "**/data/twse/daily_price/2026-10-21.json";
  await page.route(past, (r) => r.fulfill({ status: 404, body: "" }));
  await page.goto("/heatmap?view=themes&market=twse");
  await expect(page.locator("#notice")).toContainText("2026-10-21");
  await expect(page.locator(".theme-card").first()).toContainText("資料不足");
  await page.unroute(past);
  await page.locator("#notice button").click();
  await expect(page.locator("#notice")).toBeEmpty();
  await expect(page.locator(".theme-card").first()).not.toContainText("資料不足");
});

test("daily file retry and live industry metadata override the seed", async ({ page }) => {
  const url = "**/data/twse/daily_price/2026-10-22.json";
  await page.route(url, (r) => r.fulfill({ status: 404, body: "" }));
  await page.route("**/data/stock_info.json", (r) => r.fulfill({ json: { 2330: { industry: "測試分類" } } }));
  await page.goto("/heatmap?market=twse&q=2330");
  await expect(page.locator("#notice .banner-error")).toBeVisible();
  await page.unroute(url);
  await page.locator("#notice button").click();
  await expect(page.locator("#treemap")).toContainText("測試分類");
});

test("rotation view: RRG, flows, sortable table, drilldown and return", async ({ page }) => {
  await page.goto("/heatmap?view=rotation&market=twse");
  await expect(page.locator("#rrg .series").first()).toBeVisible();
  await expect(page.locator(".flow.into li").first()).toBeVisible();
  await expect(page.locator("#date")).toBeHidden();
  await page.getByRole("button", { name: /^成交比重/ }).click();
  const shares = await page.locator(".rotation-table tbody tr td:nth-child(3)").allTextContents();
  const values = shares.slice(0, 5).map(parseFloat);
  expect(values).toEqual([...values].sort((a, b) => b - a));
  await page.getByRole("button", { name: "產業", exact: true }).click();
  await expect(page).toHaveURL(/layer=industry/);
  const name = await page.locator(".rotation-table tbody tr:first-child .item-link").textContent();
  await page.locator(".rotation-table tbody tr:first-child .item-link").click();
  await expect(page.locator("#group-name")).toHaveText(name);
  await expect(page.locator("#treemap .tile").first()).toBeVisible();
  await page.locator("#back").click();
  await expect(page.locator(".rotation-table")).toBeVisible();
  await expect(page.locator("#layer [aria-pressed=true]")).toHaveText("產業");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("theme cards and sector list show rotation columns for the latest date", async ({ page }) => {
  await page.goto("/heatmap?view=themes&market=twse");
  // Index membership lists are not themes, so only some cards carry rotation data.
  await expect(page.locator(".theme-card", { hasText: "比重較 20 日" }).first()).toBeVisible();
  await page.goto("/heatmap?market=twse&mode=list");
  await expect(page.locator("table th", { hasText: "RRG" })).toBeVisible();
});

test("rotation view explains a missing file and retries", async ({ page }) => {
  const url = "**/data/rotation/twse.json";
  await page.route(url, (r) => r.fulfill({ status: 404, body: "" }));
  await page.goto("/heatmap?view=rotation&market=twse");
  await expect(page.locator("#notice")).toContainText("資金輪動資料");
  await page.unroute(url);
  await page.locator("#notice button").click();
  await expect(page.locator(".rotation-table")).toBeVisible();
});
