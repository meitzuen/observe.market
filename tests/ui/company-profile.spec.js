const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");

// Hand-curated business/outlook card on stock.html (assets/company-profile.json).
// The fixture snapshot only has 2330's history, so 1101 borrows it.
const history = fs.readFileSync(path.join(__dirname, "fixtures/data/twse/stock_history/2330.json"));
const profiles = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../docs/assets/company-profile.json"), "utf8"),
);

test.describe("stock.html company profile card", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/data/twse/stock_history/1101.json", (r) =>
      r.fulfill({ status: 200, contentType: "application/json", body: history }),
    );
  });

  test("1101 shows business, outlook, risks and https sources", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/stock.html?id=1101", { waitUntil: "networkidle" });
    const card = page.locator("#company-profile");
    await expect(card).toBeVisible();
    await expect(card).toContainText("公司業務與展望");
    await expect(card).toContainText("未來展望");
    await expect(card).toContainText("風險因素");
    await expect(card.locator(".profile-seg").first()).toBeVisible();
    expect(await card.locator(".profile-list li").count()).toBeGreaterThan(2);
    const hrefs = await card.locator(".profile-source a").evaluateAll((as) => as.map((a) => a.href));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(h).toMatch(/^https:\/\//);
    // card sits between the header card and the period card
    await expect(page.locator("#company-profile + .card .card-title")).toContainText("區間漲跌幅");
    expect(errors).toEqual([]);
  });

  test("stock without a profile has no card", async ({ page }) => {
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
    expect(p.name && p.business, code).toBeTruthy();
    expect(p.outlook.length, code).toBeGreaterThan(0);
    expect(p.risks.length, code).toBeGreaterThan(0);
    expect(p.sources.length, code).toBeGreaterThan(0);
    for (const s of p.sources) {
      expect(s.url, code).toMatch(/^https:\/\//);
      expect(s.date, code).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  }
});
