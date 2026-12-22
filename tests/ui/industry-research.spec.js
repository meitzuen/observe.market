const { test, expect } = require("@playwright/test");

test("高價股研究只顯示可篩選的分頁總表", async ({ page }, info) => {
  await page.goto("/industry-research.html");
  await expect(page.locator("h1")).toContainText("高價股研究");
  await expect(page.locator("#ir-count")).toHaveText("57 檔");
  await expect(page.locator("main .card")).toHaveCount(1);
  await expect(page.locator("main")).not.toContainText("重點結論");
  await expect(page.locator("#ir-rows tr")).toHaveCount(10);
  await page.screenshot({ path: `test-results/shots/research-${info.project.name}.png` });
  if (info.project.name === "mobile") {
    const row = page.locator("#ir-rows tr").first();
    await expect(row.locator("td").last()).toBeHidden();
    await row.getByRole("button").click();
    await expect(row.locator("td").last()).toBeVisible();
  }
  await page.locator("#ir-next").click();
  await expect(page.locator("#ir-page")).toHaveText("2 / 6");
  await page.locator("#ir-industry").selectOption("pcb");
  await expect(page.locator("#ir-prev")).toBeDisabled();
  await expect(page.locator('[data-code="3037"]')).toBeVisible();
  await expect(page.locator('[data-code="2330"]')).toHaveCount(0);
  await page.locator("#ir-industry").selectOption("");
  await page.locator("#ir-size").selectOption("0");
  await expect(page.locator("#ir-rows tr")).toHaveCount(57);
  await page.locator("#ir-q").fill("FormFactor");
  await expect(page.locator('[data-code="6223"]')).toBeVisible();
  await page.locator("#ir-q").fill("zzzz");
  await expect(page.locator("#ir-rows")).toContainText("沒有符合的股票");
});

test("研究資料載入失敗", async ({ page }) => {
  await page.route("**/assets/industry-research.json", (r) => r.fulfill({ status: 500 }));
  await page.goto("/industry-research.html");
  await expect(page.locator("#ir-banner")).toContainText("研究資料載入失敗");
});

test("產業分類支援查詢跨分類股票與個股連結", async ({ page }, info) => {
  const items = [{ stock_id: "2330" }];
  await page.route("**/concept/stock_concepts.json", (r) => r.fulfill({ json: [
    { name: "半導體｜晶圓代工", items },
    { name: "AI概念股", items },
    { name: "建材｜水泥", items: [{ stock_id: "1101" }] },
  ] }));
  await page.route("**/stock_info.json", (r) => r.fulfill({ json: { 2330: { name: "台積電" } } }));
  await page.goto("/industry-classification.html");
  await expect(page.locator("#ir-meta")).toContainText("2 檔");
  await page.locator("#ir-q").fill("臺積電");
  await expect(page.locator("#ir-results details[open]")).toHaveCount(2);
  await expect(page.locator(".match").first()).toHaveAttribute("href", "stock?id=2330");
  await page.screenshot({ path: `test-results/shots/classification-${info.project.name}.png` });
  await page.locator("#ir-industry").selectOption("半導體");
  await expect(page.locator("#ir-results details")).toHaveCount(1);
  await page.locator("#ir-q").fill("晶圓");
  await page.locator("#ir-results summary").click();
  await expect(page.locator(".ir-members a")).toBeVisible();
  await page.locator("#ir-q").fill("1101");
  await expect(page.locator("#ir-results")).toContainText("沒有符合的分類");
});

test("產業分類標出市值前 3 名，第 1 名為龍頭", async ({ page }, info) => {
  const items = ["5347", "2330", "6770", "2303", "9999"].map((stock_id) => ({ stock_id }));
  const names = { 2330: "台積電", 2303: "聯電", 5347: "世界", 6770: "力積電", 9999: "無市值" };
  await page.route("**/concept/stock_concepts.json", (r) => r.fulfill({ json: [
    { name: "半導體｜晶圓代工", items },
    { name: "只有一檔", items: [{ stock_id: "2330" }] },
  ] }));
  await page.route("**/stock_info.json", (r) => r.fulfill({
    json: Object.fromEntries(Object.entries(names).map(([k, name]) => [k, { name }])),
  }));
  await page.route("**/market_cap.json", (r) => r.fulfill({ json: {
    asOf: "2026-12-22", sharesDate: "2026-12-18", caps: { 2330: 556249, 2303: 6000, 5347: 2000, 6770: 1500 },
  } }));
  await page.goto("/industry-classification.html");
  const group = page.locator("#ir-results details").first();
  await expect(group.locator(".ir-leader")).toHaveText("龍頭 2330 台積電");
  await expect(page.locator(".ir-leader")).toHaveCount(1);
  await expect(page.locator("#ir-rule")).toContainText("2026-12-22");
  await group.locator("summary").click();
  await expect(group.locator(".ir-members a")).toHaveText([
    "龍頭2330 台積電55.62 兆", "第 22303 聯電6,000 億", "第 35347 世界2,000 億", "6770 力積電", "9999 無市值",
  ]);
  await page.screenshot({ path: `test-results/shots/leaders-${info.project.name}.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("產業分類沒有市值資料時照常顯示、不標龍頭", async ({ page }) => {
  await page.route("**/market_cap.json", (r) => r.fulfill({ status: 404 }));
  await page.goto("/industry-classification.html");
  await expect(page.locator("#ir-results details").first()).toBeVisible();
  await expect(page.locator(".ir-leader")).toHaveCount(0);
  await expect(page.locator("#ir-rule")).toBeHidden();
});
