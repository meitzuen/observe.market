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
