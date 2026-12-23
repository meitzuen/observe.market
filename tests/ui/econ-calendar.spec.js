const { test, expect } = require("@playwright/test");

// econ-calendar.html: events from the API (fixture), seed fallback when the
// API fails, filters and views. The clock is pinned so "today" is stable.
const API = "**/api/mktobs/econ_calendar";
const BILLS = "**/assets/us-bills.json";
const EVENTS = [
  { uid: "a", date: "2026-12-17", time: null, category: "cb", importance: 3, title: "台灣央行 理監事會", note: "", estimated: false, source: "", origin: "manual" },
  { uid: "b", date: "2026-12-23", time: "21:30", category: "us", importance: 3, title: "美國 PCE（11月）", note: "", estimated: false, source: "https://www.bea.gov/", origin: "manual" },
  { uid: "c", date: "2026-12-25", time: null, category: "usm", importance: 2, title: "美股休市", note: "聖誕節", estimated: false, source: "", origin: "auto" },
  { uid: "d", date: "2027-01-14", time: "14:00", category: "er", importance: 3, title: "<b>台積電</b> Q4 法說會", note: "", estimated: true, source: "", origin: "manual" },
];

test.describe("econ calendar page", () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-14T04:00:00Z"));
    await page.addInitScript(() => localStorage.removeItem("econcal"));
    await page.route(BILLS, (r) => r.fulfill({ json: { events: [] } }));
  });

  test("shows US bill dates from us-bills.json, also with an old saved filter", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("econcal", JSON.stringify({ view: "list", cats: ["us"], hi: false })));
    await page.route(API, (r) => r.fulfill({ json: EVENTS }));
    await page.route(BILLS, (r) => r.fulfill({ json: { events: [{ date: "2027-01-03", importance: 3, bill: "ndaa", title: "國會結束" }] } }));
    await page.goto("/econ-calendar.html");
    await expect(page.locator(".ec-day")).toHaveCount(2);
    const day = page.locator('.ec-day[data-day="2027-01-03"]');
    await expect(day).toContainText("美國法案");
    await expect(day.locator("a")).toHaveAttribute("href", "us-bills?bill=ndaa");
  });

  test("renders API events in the month grid and next-event card", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    await page.route(API, (r) => r.fulfill({ json: EVENTS }));
    await page.goto("/econ-calendar.html");
    await expect(page.locator("#m-title")).toHaveText("2026 年 12 月");
    await expect(page.locator("#ec-next")).toContainText("台灣央行 理監事會");
    await expect(page.locator("#ec-next")).toContainText("3 天後");
    await expect(page.locator('.ec-cell[data-d="2026-12-23"] .ec-ev')).toHaveText("美國 PCE（11月）");
    await expect(page.locator("#ec-banner")).toBeEmpty();
    await expect(page.locator("#ec-admin")).toBeHidden();

    await page.locator('.ec-cell[data-d="2026-12-23"]').click();
    await expect(page.locator("#ec-detail")).toContainText("21:30");

    await page.locator('.ec-chip[data-c="us"]').click();
    await expect(page.locator('.ec-cell[data-d="2026-12-23"] .ec-ev')).toHaveCount(0);

    await page.locator("#m-next").click();
    await expect(page.locator("#m-title")).toHaveText("2027 年 1 月");
    // Titles from data are text, never markup.
    await expect(page.locator('.ec-cell[data-d="2027-01-14"] .ec-ev')).toHaveText("<b>台積電</b> Q4 法說會");
    await expect(page.locator("#m-next")).toBeDisabled();
  });

  test("list view and ★★★ filter", async ({ page }) => {
    await page.route(API, (r) => r.fulfill({ json: EVENTS }));
    await page.goto("/econ-calendar.html");
    await page.locator("#v-list").click();
    await expect(page.locator(".ec-day")).toHaveCount(4);
    await page.locator("#ec-hi").click();
    await expect(page.locator(".ec-day")).toHaveCount(3);
    await expect(page.locator("#list-view .tag-warn")).toHaveText("預估");
  });

  test("falls back to the bundled seed when the API fails", async ({ page }) => {
    await page.route(API, (r) => r.fulfill({ status: 500, body: "x" }));
    await page.goto("/econ-calendar.html");
    await expect(page.locator("#ec-banner")).toContainText("內建資料");
    await expect(page.locator("#ec-next")).toContainText("天後");
    await page.screenshot({ path: `test-results/shots/econ-calendar-${test.info().project.name}.png`, fullPage: true });
  });

  test("admin can upload a CSV and import it", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = "x." + Buffer.from(JSON.stringify({ exp })).toString("base64url") + ".y";
    await page.addInitScript((t) => localStorage.setItem("mktobs_id_token", t), token);
    await page.route("**/api/mktobs/auth/me", (r) => r.fulfill({ json: { email: "a@b.c", admin: true } }));
    let posted = null;
    await page.route(API + "/import", (r) => {
      posted = r.request().postDataJSON();
      r.fulfill({ json: { inserted: 1, updated: 0, removed: 0 } });
    });
    await page.route(API, (r) => r.fulfill({ json: EVENTS }));
    await page.goto("/econ-calendar.html");
    await expect(page.locator("#ec-admin")).toBeVisible();
    await expect(page.locator(".ec-del").first()).toBeVisible();
    await page.locator("#ec-input").setInputFiles({
      name: "new.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("date,time,category,importance,title\n2027-03-18,02:00,cb,3,FOMC\n2027-13-01,,tw,2,bad\n"),
    });
    await expect(page.locator("#ec-file")).toContainText("可匯入 1 筆，1 筆有問題");
    await expect(page.locator("#ec-errors")).toContainText("第 2 筆");
    await page.locator("#ec-merge").click();
    await expect(page.locator("#ec-up-msg")).toContainText("新增 1");
    expect(posted.replace_manual).toBe(false);
    expect(posted.events[0]).toMatchObject({ date: "2027-03-18", time: "02:00", category: "cb", title: "FOMC" });
  });
});
