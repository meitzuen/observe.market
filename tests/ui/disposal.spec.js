const { test, expect } = require("@playwright/test");

// disposal.html: watch list with trigger prices, active disposals, stats on
// demand. API responses come from fixtures (the production API sends no CORS
// headers for localhost).
const WATCH = {
  twse: {
    date: "2026-12-07",
    market: "twse",
    items: [
      { id: "064127", name: "大立光永豐64購01", status: "連續二次" },
      {
        id: "1623",
        name: "大東電",
        status: "115年12月4日至115年12月7日連續二次",
        trigger: {
          close: 172.5, sum6: 32.52, sum5: 25.8, trigger_up: 183.5, trigger_up_pct: 6.38,
          trigger_down: null, limit_up: 189.75, limit_down: 155.25, note: "",
        },
      },
    ],
  },
  tpex: {
    date: "2026-12-07",
    market: "tpex",
    items: [
      {
        id: "6690",
        name: "安碁資訊",
        status: "連續二次",
        trigger: {
          close: 302.5, sum6: 47.45, sum5: 39.64, trigger_up: 268, trigger_up_pct: -11.4,
          trigger_down: null, limit_up: 332.75, limit_down: 272.25, note: "跌停也會觸發",
        },
      },
    ],
  },
};

const FAR = "2099-12-31";
const PUNISH = [
  { publish_date: "2026-12-03", measure: "第一次處置", id: "2313", name: "華通", accumulated: 1,
    condition: "連續三次", from: "2026-12-04", to: FAR },
  { publish_date: "2026-11-01", measure: "第一次處置", id: "9999", name: "已出關", accumulated: 1,
    condition: "連續三次", from: "2026-11-02", to: "2026-11-06" },
];

test.describe("disposal page", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    await page.route("**/daily/disposal_watch", (route) => {
      const m = route.request().url().includes("/tpex/") ? "tpex" : "twse";
      route.fulfill({ json: WATCH[m] });
    });
    await page.route("**/daily/punishment**", (route) =>
      route.fulfill({ json: route.request().url().includes("/twse/") ? PUNISH : [] }),
    );
  });

  test("lists common stocks with trigger prices, hides warrants", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    const rows = page.locator("#watch-list tr");
    await expect(rows).toHaveCount(2);
    // sorted by required move: 安碁 (-11.4%) first
    await expect(rows.nth(0)).toContainText("安碁資訊");
    await expect(rows.nth(0)).toContainText("跌停也會觸發");
    await expect(rows.nth(1)).toContainText("≥ 183.5");
    await expect(page.locator("#watch-date")).toContainText("1 檔權證");
    expect(errors).toEqual([]);
  });

  test("shows only disposals that have not ended", async ({ page }) => {
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    const rows = page.locator("#active-list tr");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("華通");
    await expect(rows.first()).toContainText("處置中");
  });

  test("past day loads the R2 snapshot and marks later disposals", async ({ page }) => {
    await page.route("**/data/*/punish_history.json", (route) =>
      route.fulfill({
        json: route.request().url().includes("/twse/")
          ? [{ publish_date: "2026-12-02", measure: "第一次處置", id: "1623", name: "大東電",
               accumulated: 1, condition: "連續三次", from: "2026-12-09", to: "2026-12-15" }]
          : [],
      }),
    );
    let liveCalls = 0;
    await page.route("**/daily/disposal_watch", (route) => {
      liveCalls++;
      route.fulfill({ json: WATCH.twse });
    });
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    const before = liveCalls;
    await expect(page.locator("#watch-day option[value='2026-12-01']")).toHaveCount(1);
    await page.selectOption("#watch-day", "2026-12-01");
    const rows = page.locator("#watch-list tr");
    await expect(rows).toHaveCount(2);
    await expect(page.locator("#watch-list tr", { hasText: "大東電" })).toContainText("12-02 公告處置");
    await expect(page.locator("#watch-list tr", { hasText: "嘉晶" })).toContainText("未處置");
    expect(liveCalls).toBe(before);
  });

  test("watch API failure shows retry", async ({ page }) => {
    await page.route("**/daily/disposal_watch", (route) => route.fulfill({ status: 502, body: "x" }));
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    await expect(page.locator("#watch-state [data-action=retry]")).toBeVisible();
  });
});
