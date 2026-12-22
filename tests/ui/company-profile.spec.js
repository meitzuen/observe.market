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
  // Collect problems in plain JS: one expect() per field is too slow for thousands of stocks.
  const problems = [];
  const check = (ok, code, rule) => { if (!ok) problems.push(`${code}: ${rule}`); };
  for (const [code, p] of Object.entries(profiles.stocks)) {
    check(/^\d{4}$/.test(code), code, "four-digit code");
    check(p.name && p.industry, code, "name and industry");
    // Basic cards (no 2026 briefing) leave chain, oneLine and highlights empty together.
    const written = [p.chain, p.oneLine, p.highlights.length].filter(Boolean).length;
    check(written === 0 || written === 3, code, "chain, oneLine and highlights all present or all empty");
    check(typeof p.capital === "number", code, "numeric capital");
    check(p.segments.length <= 3, code, "at most 3 segments");
    check(p.segments.reduce((t, s) => t + s.pct, 0) <= 100.5, code, "segments total at most 100.5");
    check(p.highlights.length <= 2, code, "at most 2 highlights");
    check(p.sources.length > 0, code, "at least one source");
    for (const s of p.sources) {
      check(/^https:\/\//.test(s.url), code, "https source url");
      check(/^\d{4}-\d{2}-\d{2}$/.test(s.date), code, "ISO source date");
    }
  }
  expect(problems).toEqual([]);
});
