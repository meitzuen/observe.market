const { test, expect } = require("@playwright/test");

const dates = Array.from({ length: 85 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
const last = dates.at(-1);
const url = "/bollinger-screener.html";

test.beforeEach(async ({ page }) => {
  await page.route("**/data/manifest.json", (r) => r.fulfill({ json: {
    twse: { daily_price: dates.slice().reverse() }, tpex: { daily_price: dates.slice(0, -1) },
  } }));
  await page.route("**/data/concept/stock_concepts.json", (r) => r.fulfill({ json: [
    { name: "資訊｜雲端", items: [{ stock_id: "1234" }] },
  ] }));
  await page.route("**/data/*/daily_price/*.json", (r) => {
    const i = dates.indexOf(r.request().url().split("/").pop().slice(0, 10));
    const bar = (id, close, volume = 1e6, low = close) =>
      ({ id, name: "測試" + id, open: close, high: close, low, close, volume });
    const price = 100 + i % 2;
    const rows = [
      bar("1234", i === 84 ? 110 : price, i === 84 ? 2e6 : 1e6),
      bar("0050", i === 84 ? 110 : price, i === 84 ? 2e6 : 1e6),
      bar("2345", i === 84 ? 101 : price),
      bar("3456", i === 84 ? 98 : i === 83 ? 90 : price),
      i === 84 ? bar("4567", 167, 5e5, 163) : bar("4567", 90 + i),
    ];
    return r.fulfill({ json: rows });
  });
});

test("all five modes, union, new signals, chart, search and date changes", async ({ page }) => {
  const requests = [];
  page.on("request", (req) => { if (req.url().includes("daily_price")) requests.push(req.url()); });
  await page.goto(url);
  const count = page.locator("#result-count");
  const mode = (key) => page.locator(`#modes [data-mode="${key}"]`);
  await expect(count).toHaveText("4");
  await expect(page.locator("#modes strong")).toHaveText(["4", "1", "1", "2", "1", "1"]);
  await mode("squeeze").click();
  await expect(count).toHaveText("1");
  await page.check("#new-only");
  await expect(page.locator(".empty-state")).toBeVisible();
  await mode("breakout").click();
  await expect(count).toHaveText("1");
  await expect(page.locator("#result-list")).toContainText("收斂後突破");
  await expect(page.locator("#result-list")).toContainText("前日　布林收斂");
  await page.uncheck("#new-only");
  await mode("ride").click();
  await expect(count).toHaveText("2");
  await mode("all").click();
  await page.check("#after-only");
  await expect(count).toHaveText("1");
  await page.uncheck("#after-only");
  await page.fill("#query", "雲端");
  await expect(count).toHaveText("1");
  await page.locator(".spark button").click();
  await expect(page.locator("#detail")).toContainText("共 60 日");
  await expect(page.locator("#detail")).toContainText("最近一次收斂在 " + dates[83]);
  await expect(page.locator("#detail")).toContainText("近 5 日有 3 日");
  await expect(page.locator("#detail polyline")).toHaveCount(4);
  await expect(page.locator("#detail")).toContainText("資訊｜雲端");
  await page.keyboard.press("Escape");
  await expect(page.locator(".add")).toHaveCount(0);
  await page.fill("#query", "");
  await page.click("#older");
  await expect(page.locator("#date-picker")).toHaveValue(dates[83]);
  await expect(page.locator("#result-list")).not.toContainText("收斂後突破");
  await page.click("#newer");
  await expect(count).toHaveText("4");
  expect(requests).toHaveLength(85);
  await page.selectOption("#market", "all");
  await expect(page.locator("#notes")).toContainText("上櫃缺少所選日期");
  await expect(count).toHaveText("4");
  await page.selectOption("#market", "tpex");
  await expect(page.locator("#date-picker")).toHaveValue(dates[83]);
  await expect(page.locator("#result-list")).toContainText("上櫃");
});

test("advanced filters, exact index day, punishment period and short history", async ({ page }) => {
  await page.route("**/data/twse/punish_history.json", (r) => r.fulfill({ json: [
    { id: "1234", from: last, to: last },
  ] }));
  await page.route("**/data/twse/index_history.json", (r) => r.fulfill({ json: dates.slice(0,-1).map((d, i) =>
    ({ date: "115/" + d.slice(5).replace("-", "/"), index: 100 + i })) }));
  await page.goto(url);
  const count = page.locator("#result-count");
  await expect(count).toHaveText("4");
  await page.click("#filters-toggle");
  await page.uncheck('[name="commonOnly"]');
  await page.click("#btn-calc");
  await expect(count).toHaveText("5");
  await page.check('[name="excludePunish"]');
  await page.click("#btn-calc");
  await expect(count).toHaveText("4");
  await expect(page.locator("#result-list")).not.toContainText("1234");
  await page.check('[name="aboveIndex"]');
  await page.click("#btn-calc");
  await expect(page.locator("#notes")).toContainText("指數或月線資料不足");
  await page.click("#older");
  await expect(page.locator("#result-list")).toContainText("1234");
  await page.click("#reset");
  await page.selectOption("#date-picker", dates[39]);
  await expect(page.locator("#notes")).toContainText("未滿 79 日");
  await page.selectOption('[name="widthMode"]', "fixed");
  await page.click("#btn-calc");
  await expect(page.locator('#modes [data-mode="squeeze"] strong')).toHaveText("3");
  await page.fill('[name="minPrice"]', "110");
  await page.fill('[name="maxPrice"]', "100");
  await page.click("#btn-calc");
  await expect(page.locator('[name="maxPrice"]:invalid')).toHaveCount(1);
  await page.selectOption("#date-picker", dates[5]);
  await expect(page.locator("#notes")).toContainText("至少需 21 日");
});

test("a failed snapshot can be retried without leaking partial rows", async ({ page }) => {
  const fail = "**/data/twse/daily_price/" + dates[81] + ".json";
  await page.route(fail, (r) => r.fulfill({ json: [] }));
  await page.goto(url);
  await expect(page.locator("#result-state .banner-error")).toBeVisible();
  await page.check("#after-only");
  await expect(page.locator("#result-list tr")).toHaveCount(0);
  await page.unroute(fail);
  await page.click('[data-action="retry"]');
  await expect(page.locator("#result-count")).toHaveText("1");
});

test("changed dates supersede pending data and stale requests cannot replace results", async ({ page }) => {
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const path = "**/data/twse/daily_price/" + last + ".json";
  await page.route(path, async (r) => {
    await wait;
    await r.fulfill({ status: 404 });
  });
  const requested = page.waitForRequest(path);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await requested;
  await page.click("#older");
  await expect(page.locator("#result-list")).toContainText("1234");
  const finished = page.waitForResponse(path);
  release();
  await finished;
  await page.waitForLoadState("networkidle");
  await expect(page.locator("#result-state .banner-error")).toHaveCount(0);
  await expect(page.locator("#result-list")).toContainText("1234");
  await expect(page.locator("#date-picker")).toHaveValue(dates[83]);
});

test("admin can add the selected stock to a list once", async ({ page }) => {
  const token = "a." + Buffer.from(JSON.stringify({ exp: 4102444800 })).toString("base64url") + ".sig";
  await page.addInitScript((t) => localStorage.setItem("mktobs_id_token", t), token);
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type",
    "access-control-allow-methods": "GET,PATCH,OPTIONS" };
  const writes = [];
  await page.route("**/api/mktobs/**", (r) => {
    const req = r.request();
    if (req.method() === "OPTIONS") return r.fulfill({ headers, status: 204 });
    if (req.url().endsWith("/auth/me")) return r.fulfill({ headers, json: { admin: true } });
    if (req.method() === "PATCH") {
      writes.push([req.url(), req.headers().authorization, req.postDataJSON().stock_id]);
      return r.fulfill({ headers, json: {} });
    }
    return r.fulfill({ headers, json: [{ name: "A", items: [] }, { name: "B", items: [{ stock_id: "1234" }] }] });
  });
  await page.goto(url);
  await page.fill("#query", "1234");
  await page.locator(".add").click();
  const buttons = page.locator("#lists button");
  await expect(buttons.last()).toBeDisabled();
  await buttons.first().click();
  await expect(buttons.first()).toContainText("已加入");
  await expect(buttons.first()).toBeDisabled();
  expect(writes).toEqual([["https://market.smallplum.xyz/api/mktobs/watchlist/A/items", "Bearer " + token, "1234"]]);
});
