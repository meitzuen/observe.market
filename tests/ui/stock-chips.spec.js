const { test, expect } = require("@playwright/test");
const { chips, brokers } = require("./fixtures/chips-2330.json");

// 個股頁「籌碼」與「分點買賣超排行」。後端 API 用 fixture 回應，借券與集保讀 data/ 的 fixture。
const API = /market\.smallplum\.xyz\/api\/mktobs\/stock\//;
async function open(page, answer = {}) {
  const calls = [];
  await page.route(API, async (r) => {
    const u = new URL(r.request().url());
    calls.push(u.pathname.split("/").pop() + u.search);
    if (u.pathname.endsWith("/chips")) return answer.chips ? answer.chips(r) : r.fulfill({ json: chips });
    const days = Number(u.searchParams.get("days"));
    return answer.brokers ? answer.brokers(r, days) : r.fulfill({ json: { ...brokers, window: days } });
  });
  await page.goto("/stock.html?id=2330", { waitUntil: "networkidle" });
  return calls;
}
const trend = (page) => page.locator("#stock-chips");
const board = (page) => page.locator("#stock-brokers");

test("shows chips against price and the broker ranking", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await open(page);
  await trend(page).scrollIntoViewIfNeeded();
  await expect(trend(page).locator(".ck-stat")).toHaveCount(5);
  await expect(trend(page).locator(".ck-stat").nth(0)).toContainText("連賣 3 日");
  await expect(trend(page).locator(".ck-stat").nth(2)).toContainText("5 日 +50");
  await expect(trend(page).locator(".ck-stat").nth(4)).toContainText("88.62%");
  await expect(trend(page).locator(".ck-readout strong")).toHaveText("2026-10-22");
  await expect(trend(page).locator(".ck-readout")).toContainText("2385");

  await board(page).scrollIntoViewIfNeeded();
  await expect(board(page).locator("tbody tr")).toHaveCount(20);
  await board(page).locator("[data-more]").click();
  await expect(board(page).locator("tbody tr")).toHaveCount(30);
  await expect(board(page)).toContainText("外資甲<b>");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test("pointing at or arrowing along the chart reads out that day", async ({ page }) => {
  await open(page);
  await trend(page).scrollIntoViewIfNeeded(); // 手機上要先捲到附近才會載入
  const svg = trend(page).locator(".ck-chart");
  await svg.scrollIntoViewIfNeeded();
  await svg.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(trend(page).locator(".ck-readout strong")).toHaveText("2026-10-21");
  await expect(trend(page).locator(".ck-readout")).toContainText("借券 —"); // 缺值不補
  await svg.hover({ position: { x: 3, y: 60 } });
  await expect(trend(page).locator(".ck-readout strong")).toHaveText(chips.days[chips.days.length - 44].date);
  await trend(page).locator('[data-range="1m"]').click();
  await expect(trend(page).locator('[data-range="1m"]')).toBeFocused();
  await expect(trend(page).locator(".ck-chart rect.ck-up, .ck-chart rect.ck-down").first()).toBeVisible();
});

test("a slow earlier window never replaces the one picked last", async ({ page }) => {
  await open(page, {
    brokers: async (r, days) => {
      if (days === 20) await new Promise((ok) => setTimeout(ok, 800));
      await r.fulfill({ json: { ...brokers, window: days } });
    },
  });
  await board(page).scrollIntoViewIfNeeded();
  await expect(board(page).locator(".ck-note")).toContainText("近 5 個交易日");
  await board(page).locator('[data-window="20"]').click();
  await board(page).locator('[data-window="60"]').click();
  await expect(board(page).locator(".ck-note")).toContainText("近 60 個交易日");
  await page.waitForTimeout(1000);
  await expect(board(page).locator(".ck-note")).toContainText("近 60 個交易日");
});

test("API failure offers a retry and leaves the rest of the page alone", async ({ page }) => {
  let down = true;
  await open(page, {
    chips: (r) => (down ? r.fulfill({ status: 502, json: {} }) : r.fulfill({ json: chips })),
    brokers: (r) => r.fulfill({ json: { ...brokers, date: null, buy: [], sell: [] } }),
  });
  await expect(page.locator("#priceChart")).toBeVisible();
  await trend(page).scrollIntoViewIfNeeded();
  await expect(trend(page)).toContainText("籌碼資料暫時載入不到");
  await board(page).scrollIntoViewIfNeeded();
  await expect(board(page)).toContainText("查無分點資料");
  down = false;
  await trend(page).getByRole("button", { name: "重試" }).click();
  await expect(trend(page).locator(".ck-chart")).toBeVisible();
});

test("nothing is requested until the section is near the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 300 });
  const calls = await open(page);
  expect(calls).toEqual([]);
  await board(page).scrollIntoViewIfNeeded();
  await expect(board(page).locator("tbody tr")).toHaveCount(20);
  expect(calls).toContain("brokers?days=5");
});
