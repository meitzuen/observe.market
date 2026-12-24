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

test("產業分類分開標出市值龍頭與產業龍頭", async ({ page }, info) => {
  const items = (...ids) => ids.map((stock_id) => ({ stock_id }));
  const names = { 2330: "台積電", 2303: "聯電", 5347: "世界", 6770: "力積電", 9999: "無市值" };
  await page.route("**/concept/stock_concepts.json", (r) => r.fulfill({ json: [
    { name: "半導體｜晶圓代工", items: items("5347", "2330", "6770", "2303", "9999") },
    { name: "半導體｜特殊製程", items: items("2330", "2303", "5347") },
    { name: "半導體｜記憶體", items: items("2303", "6770") },
    { name: "只有一檔", items: items("2330") },
  ] }));
  await page.route("**/stock_info.json", (r) => r.fulfill({
    json: Object.fromEntries(Object.entries(names).map(([k, name]) => [k, { name }])),
  }));
  await page.route("**/market_cap.json", (r) => r.fulfill({ json: {
    asOf: "2026-12-22", sharesDate: "2026-12-18", caps: { 2330: 556249, 2303: 6000, 5347: 2000, 6770: 1500 },
  } }));
  const source = { title: "測試來源", date: "2026-12-01", url: "https://example.com/a" };
  await page.route("**/assets/industry-leaders.json", (r) => r.fulfill({ json: {
    asOf: "2026-12-24",
    evidence: { a: { id: "2330", text: "市占第一", ...source }, b: { id: "5347", text: "特殊製程第一", ...source } },
    groups: { "半導體｜晶圓代工": "a", "半導體｜特殊製程": "b", "半導體｜記憶體": null },
  } }));
  await page.goto("/industry-classification.html");
  const groups = page.locator("#ir-results details");
  await expect(groups.nth(0).locator(".ir-leader")).toHaveText(["市值＋產業龍頭 2330 台積電"]);
  await expect(groups.nth(1).locator(".ir-leader")).toHaveText(["市值龍頭 2330 台積電", "產業龍頭 5347 世界"]);
  await expect(groups.nth(2).locator(".ir-leader")).toHaveText(["市值龍頭 2303 聯電", "產業龍頭 查無"]);
  await expect(groups.nth(3).locator(".ir-leader")).toHaveCount(0);
  await expect(page.locator("#ir-rule")).toContainText("2026-12-22");
  await expect(page.locator("#ir-rule")).toContainText("2026-12-24");
  await groups.nth(0).locator("summary").click();
  await expect(groups.nth(0).locator(".ir-members a")).toHaveText([
    "市值龍頭產業龍頭2330 台積電55.62 兆", "市值第 22303 聯電6,000 億", "市值第 35347 世界2,000 億", "6770 力積電", "9999 無市值",
  ]);
  await groups.nth(1).locator("summary").click();
  await expect(groups.nth(1).locator(".ir-why")).toHaveText("產業龍頭依據：5347 世界，特殊製程第一（來源：測試來源，2026-12-01）");
  await expect(groups.nth(1).locator(".ir-why a")).toHaveAttribute("href", "https://example.com/a");
  await page.screenshot({ path: `test-results/shots/leaders-${info.project.name}.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.locator("#ir-differ").check();
  await expect(groups).toHaveCount(1);
  await expect(groups.first()).toContainText("特殊製程");
});

test("產業分類沒有市值與龍頭資料時照常顯示、不標龍頭", async ({ page }) => {
  await page.route("**/market_cap.json", (r) => r.fulfill({ status: 404 }));
  await page.route("**/assets/industry-leaders.json", (r) => r.fulfill({ status: 404 }));
  await page.goto("/industry-classification.html");
  await expect(page.locator("#ir-results details").first()).toBeVisible();
  await expect(page.locator(".ir-leader")).toHaveCount(0);
  await expect(page.locator("#ir-rule")).toBeHidden();
  await expect(page.locator("#ir-differ-box")).toBeHidden();
});
