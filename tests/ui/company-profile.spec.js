const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");

// 個股名片（B 款）on stock.html, from assets/company-profile.json.
// The fixture snapshot only has 2330's history, so 1101/1109 borrow it.
const history = fs.readFileSync(path.join(__dirname, "fixtures/data/twse/stock_history/2330.json"));
const profiles = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../docs/assets/company-profile.json"), "utf8"),
);

test.describe("stock.html company profile card", () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/\/data\/twse\/stock_history\/(1101|1109)\.json$/, (r) =>
      r.fulfill({ status: 200, contentType: "application/json", body: history }),
    );
  });

  test("1101: tags, one-liner, top-3 revenue, highlights, https sources", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/stock.html?id=1101", { waitUntil: "networkidle" });
    const card = page.locator("#company-profile");
    await expect(card).toBeVisible();
    await expect(card.locator(".pc-chip")).toHaveText(["水泥工業", "上游・營建原物料", /大型股・股本 772\.3 億/]);
    await expect(card.locator(".pc-one")).toContainText("水泥集團");
    await expect(card.locator(".pc-stack > div")).toHaveCount(3);
    await expect(card.locator(".pc-legend")).toContainText("44%");
    await expect(card.locator(".pc-tile")).toHaveCount(2);
    const hrefs = await card.locator(".pc-source a").evaluateAll((as) => as.map((a) => a.href));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(h).toMatch(/^https:\/\//);
    expect(errors).toEqual([]);
  });

  test("card is the first card on the page and does not repeat name or code", async ({ page }) => {
    await page.goto("/stock.html?id=1101", { waitUntil: "networkidle" });
    await expect(page.locator("#content-area")).not.toContainText("近期交易明細");
    await expect(page.locator("#content-area .card").first()).toHaveAttribute("id", "company-profile");
    await expect(page.locator(".page-title")).toContainText("1101");
    await expect(page.locator("#company-profile h2, #company-profile .pc-code")).toHaveCount(0);
    await expect(page.locator("#company-profile")).toContainText("整理日期");
  });

  test("capital size: 34.12 億 is 中型股", async ({ page }) => {
    await page.goto("/stock.html?id=1109", { waitUntil: "networkidle" });
    await expect(page.locator("#company-profile .pc-chip-accent")).toContainText("中型股・股本 34.1 億");
  });

  test("basic profile (no briefing) shows industry, capital and revenue mix only", async ({ page }) => {
    const basic = { ...profiles.stocks["1101"], chain: "", oneLine: "", highlights: [] };
    await page.route("**/assets/company-profile.json", (r) =>
      r.fulfill({ json: { ...profiles, stocks: { 1101: basic } } }),
    );
    await page.goto("/stock.html?id=1101", { waitUntil: "networkidle" });
    const card = page.locator("#company-profile");
    await expect(card.locator(".pc-chip")).toHaveText(["水泥工業", /大型股・股本/]);
    await expect(card.locator(".pc-one")).toHaveCount(0);
    await expect(card.locator(".pc-stack > div")).toHaveCount(3);
    await expect(card.locator(".pc-tile")).toHaveCount(0);
    await expect(card).toContainText("沒有找到 2026 年的法說會摘要");
  });

  test("stock without a profile has no card", async ({ page }) => {
    // Drop 2330's profile here so the test holds whichever stocks have cards.
    const stocks = { ...profiles.stocks };
    delete stocks["2330"];
    await page.route("**/assets/company-profile.json", (r) => r.fulfill({ json: { ...profiles, stocks } }));
    await page.goto("/stock.html?id=2330", { waitUntil: "networkidle" });
    await expect(page.locator(".page-title")).toContainText("2330");
    await expect(page.locator("#company-profile")).toHaveCount(0);
  });

  test("profile load failure never blocks the page", async ({ page }) => {
    await page.route("**/assets/company-profile.json", (r) => r.fulfill({ status: 500 }));
    await page.goto("/stock.html?id=1101", { waitUntil: "networkidle" });
    await expect(page.locator("#priceChart")).toBeVisible();
    await expect(page.locator("#company-profile")).toHaveCount(0);
  });
});

test("company-profile.json entries are complete and sourced", () => {
  expect(profiles.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  for (const [code, p] of Object.entries(profiles.stocks)) {
    expect(code, code).toMatch(/^\d{4}$/);
    expect(p.name && p.industry, code).toBeTruthy();
    // Basic cards (no 2026 briefing) leave chain, oneLine and highlights empty together.
    const written = [p.chain, p.oneLine, p.highlights.length].filter(Boolean).length;
    expect([0, 3], code).toContain(written);
    expect(typeof p.capital, code).toBe("number");
    expect(p.segments.length, code).toBeLessThanOrEqual(3);
    const total = p.segments.reduce((t, s) => t + s.pct, 0);
    expect(total, code).toBeLessThanOrEqual(100.5);
    expect(p.highlights.length, code).toBeLessThanOrEqual(2);
    expect(p.sources.length, code).toBeGreaterThan(0);
    for (const s of p.sources) {
      expect(s.url, code).toMatch(/^https:\/\//);
      expect(s.date, code).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  }
});
