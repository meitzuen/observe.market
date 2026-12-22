const { test, expect } = require("@playwright/test");

// Behaviour spec for momentum.html（動能策略）. Desktop only.
test.describe("momentum.html behaviour", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
  });

  test("five strategies switch, show results, date and notes", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/momentum.html", { waitUntil: "networkidle" });
    await expect(page.locator("#disclaimer")).toHaveText("訊號依收盤價計算，最早於下一交易日進場；僅供研究參考，非投資建議。");
    await expect(page.locator("#unadjusted")).toBeVisible();
    await expect(page.locator("#asof")).toHaveText("資料日期 2026-10-22");
    await expect(page.locator("#tabs .tab")).toHaveCount(5);

    const expected = { trend: "2330", breakout: "2317", volume_a: "2882", volume_b: "3008", meanrev: "6488" };
    for (const [s, id] of Object.entries(expected)) {
      await page.click(`#tabs [data-s="${s}"]`);
      await expect(page.locator(`#result-list tr[data-id="${id}"]`)).toBeVisible();
    }
    // 趨勢：2330 前一日 RS 不足 → 新進榜；突破：2603 一字漲停註記
    await page.click('#tabs [data-s="trend"]');
    await expect(page.locator('#result-list tr[data-id="2330"]')).toContainText("新進榜");
    await page.click('#tabs [data-s="breakout"]');
    await expect(page.locator('#result-list tr[data-id="2603"]')).toContainText("可能無法買進");
    expect(errors).toEqual([]);
  });

  test("changing a parameter updates the results; sort toggles; market filter", async ({ page }) => {
    await page.goto("/momentum.html#s=meanrev&m=all", { waitUntil: "networkidle" });
    const rows = page.locator("#result-list tr");
    await expect(rows).toHaveCount(2); // 6488（上櫃）與 1101；2412 收盤 < 10 元被共同過濾擋掉
    await expect(rows.first()).toHaveAttribute("data-id", "6488"); // RSI 由低到高
    await expect(page.locator('#result-list tr[data-id="1101"]')).not.toContainText("新進榜");

    await page.locator("#params-box summary").click();
    await page.fill("#f-rsi_max", "3");
    await expect(rows).toHaveCount(1);
    await page.fill("#f-min_close", "5");
    await page.fill("#f-rsi_max", "10");
    await expect(rows).toHaveCount(3);
    await page.click("#reset");
    await expect(rows).toHaveCount(2);

    await page.click('#result-head th[data-sort="rsi2"]');
    await page.click('#result-head th[data-sort="rsi2"]');
    await expect(rows.first()).toHaveAttribute("data-id", "6488");
    await page.click('#result-head th[data-sort="rsi2"]');
    await expect(rows.first()).toHaveAttribute("data-id", "1101");

    await page.selectOption("#market", "twse");
    await expect(rows).toHaveCount(1);
  });

  test("performance card shows strategy next to benchmark and survivorship note", async ({ page }) => {
    await page.goto("/momentum.html#s=trend&m=twse", { waitUntil: "networkidle" });
    const perf = page.locator("#perf");
    await expect(perf.locator("tbody tr")).toHaveCount(6);
    await expect(perf).toContainText("持有到 T+20 基準");
    await expect(perf).toContainText("未含下市股票，績效可能偏高");
    await page.click('#tabs [data-s="breakout"]');
    await expect(perf).toContainText("尚未產生績效統計");
  });

  test("clicking a stock opens its K-line dialog", async ({ page }) => {
    await page.goto("/momentum.html#s=trend&m=twse", { waitUntil: "networkidle" });
    await page.click('#result-list tr[data-id="2330"]');
    await expect(page.locator("#detail")).toBeVisible();
    await expect(page.locator("#detail-title")).toContainText("2330");
  });

  test("verified adjustment hides warning and explains backtest return basis", async ({ page }) => {
    await page.route("**/data/*/indicators/*.json", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ json: { ...data, adjusted: true } });
    });
    await page.route("**/data/momentum_backtest.json", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ json: { ...data, adjusted: true, return_basis: "adjusted_price" } });
    });
    await page.goto("/momentum.html#s=trend&m=all", { waitUntil: "networkidle" });
    await expect(page.locator("#asof")).toHaveText("資料日期 2026-10-22");
    await expect(page.locator("#unadjusted")).toBeHidden();
    await expect(page.locator("#perf")).toContainText("報酬以還原價計算");
    await expect(page.locator("#perf")).not.toContainText("價格未還原");
  });
});
