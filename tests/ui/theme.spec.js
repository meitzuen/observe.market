const { test, expect } = require("@playwright/test");
const url = "**/data/theme.json";
const token = "e30." + Buffer.from(JSON.stringify({ exp: 4102444800 })).toString("base64url") + ".sig";
const blue = {
  bg: "#07111f", surface: "#102139", text: "#e5f1ff", accent: "#70beff", up: "#ff8083", down: "#41dda3",
};

test("long and short controls choose text contrast independently of the accent", async ({ page }) => {
  const colors = { ...blue, up: "#950022", down: "#aaffbb" };
  await page.route(url, (r) => r.fulfill({ json: { colors } }));
  for (const [path, prefix] of [["day-trade-calculator", "dir"], ["margin-calculator", "mode"]]) {
    await page.goto("/" + path);
    for (const [direction, text] of [["long", "rgb(255, 255, 255)"], ["short", "rgb(0, 0, 0)"]]) {
      const tab = page.locator(`.${prefix}-${direction}`);
      await tab.click();
      await expect(tab).toHaveCSS("color", text);
    }
  }
});

test("heatmap follows custom up/down colors in the legend and tiles", async ({ page }) => {
  const colors = { ...blue, up: "#00ff00", down: "#ff0000" };
  await page.route(url, (r) => r.fulfill({ json: { colors } }));
  await page.goto("/heatmap");
  await expect(page.locator("#treemap .tile").first()).toBeVisible();
  const backgrounds = (selector) => page.locator(selector).evaluateAll((els) =>
    els.map((el) => getComputedStyle(el).backgroundColor));
  const legend = await backgrounds(".legend i");
  expect(new Set(legend).size).toBe(9);
  const tiles = await backgrounds("#treemap .tile");
  expect(tiles.some((c) => c !== legend[4] && legend.includes(c))).toBe(true);
  await page.route(url, (r) => r.fulfill({ json: { colors: { ...colors, up: colors.down, down: colors.up } } }));
  await page.reload();
  await expect(page.locator("#treemap .tile").first()).toBeVisible();
  expect(await backgrounds(".legend i")).toEqual(legend.reverse());
});

test("open momentum chart updates when site colors load late", async ({ page }) => {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  await page.route(url, async (r) => {
    await waiting;
    await r.fulfill({ json: { colors: { ...blue, up: "#ff00ff", down: "#ff00ff" } } });
  });
  await page.goto("/momentum#s=trend&m=twse", { waitUntil: "domcontentloaded" });
  try {
    await page.locator('#result-list tr[data-id="2330"]').click();
    await expect(page.locator("#chart-box canvas").first()).toBeVisible();
  } finally {
    release();
  }
  await expect.poll(() => page.locator("#chart-box canvas").evaluateAll((canvases) =>
    canvases.some((canvas) => {
      const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 255 && pixels[i + 1] === 0 && pixels[i + 2] === 255) return true;
      }
      return false;
    }))).toBe(true);
});

test("stock chart and period controls work with a published custom palette", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(url, (r) => r.fulfill({ json: { colors: blue } }));
  await page.goto("/stock?id=2330", { waitUntil: "networkidle" });
  await expect(page.locator("#priceChart canvas").first()).toBeVisible();
  const colors = await page.evaluate(() => ChartTheme.colors());
  expect(colors.tick).toMatch(/^rgba\(176, 189, 20[56], 1\)$/);
  expect(colors.gridH).toMatch(/^rgba\(/);
  await page.locator('[data-period="1w"]').click();
  await expect(page.locator('[data-period="1w"]')).toHaveClass(/active/);
  await expect(page.locator("#period-stats")).not.toBeEmpty();
  expect(errors).toEqual([]);
});

test("period controls still work if the chart library is unavailable", async ({ page }) => {
  await page.route("**/lightweight-charts.standalone.production.js", (r) => r.abort());
  await page.goto("/stock?id=2330");
  await expect(page.locator("#priceChart")).toContainText("走勢圖暫時無法顯示");
  await page.locator('[data-period="1w"]').click();
  await expect(page.locator("#period-stats")).not.toBeEmpty();
});

async function signIn(page) {
  await page.addInitScript((t) => localStorage.setItem("mktobs_id_token", t), token);
  await page.route("**/api/mktobs/auth/me", (r) => r.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { email: "admin@example.com", admin: true },
  }));
  await page.goto("/dashboard");
  await expect(page.locator("#site-theme")).toBeVisible();
}

test("admin previews, publishes to a new visitor and restores defaults", async ({ page, browser }) => {
  let data = { colors: null };
  await page.route(url, (r) => {
    if (r.request().method() === "PUT") {
      expect(r.request().headers().authorization).toBe("Bearer " + token);
      data = r.request().postDataJSON();
    }
    return r.fulfill({ json: data });
  });
  await signIn(page);
  await expect(page.locator(".theme-preset")).toHaveCount(5);
  for (const button of await page.locator(".theme-preset").all()) {
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#theme-status")).not.toHaveClass(/err/);
  }
  await page.getByRole("button", { name: "深海冰藍" }).click();
  await expect(page.locator("#theme-preview")).toHaveCSS("background-color", "rgb(7, 17, 31)");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(9, 13, 22)");
  expect(data.colors).toBeNull();
  await page.locator("#theme-save").click();
  await expect(page.locator("#theme-status")).toHaveText("已儲存全站配色");
  expect(data.colors).toEqual(blue);
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(7, 17, 31)");
  const visitor = await browser.newPage();
  try {
    await visitor.route(url, (r) => r.fulfill({ json: data }));
    await visitor.goto(new URL("/ui-gallery", page.url()).href);
    await expect(visitor.locator("body")).toHaveCSS("background-color", "rgb(7, 17, 31)");
    expect(await visitor.evaluate(() => ChartTheme.colors().seriesA)).toBe(blue.accent);
    await page.locator("#theme-default").click();
    await page.locator("#theme-save").click();
    await expect(page.locator("#theme-status")).toHaveText("已儲存全站配色");
    expect(data.colors).toBeNull();
    await visitor.reload();
    await expect(visitor.locator("body")).toHaveCSS("background-color", "rgb(9, 13, 22)");
    expect(await visitor.evaluate(() => localStorage.getItem("mktobs_theme"))).toBeNull();
  } finally {
    await visitor.close();
  }
});

test("admin can correct invalid input, retry reads and cancel a failed save", async ({ page }) => {
  let fail = true;
  await page.route(url, (r) => fail || r.request().method() === "PUT"
    ? r.fulfill({ status: 503 }) : r.fulfill({ json: { colors: blue } }));
  await signIn(page);
  await expect(page.locator("#theme-retry")).toBeVisible();
  fail = false;
  await page.locator("#theme-retry").click();
  const hex = page.getByLabel("主色色碼");
  await expect(hex).toHaveValue("#70BEFF");
  await hex.fill("#bad");
  await expect(page.locator("#theme-save")).toBeDisabled();
  await hex.fill("ff9900");
  await expect(page.locator("#picker-accent")).toHaveValue("#ff9900");
  await page.locator("#theme-save").click();
  await expect(page.locator("#theme-status")).toContainText("儲存失敗");
  await expect(hex).toHaveValue("#FF9900");
  await page.locator("#theme-revert").click();
  await expect(hex).toHaveValue("#70BEFF");
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("invalid server colors keep the cached palette and do not expose admin controls", async ({ page }) => {
  await page.addInitScript((colors) => localStorage.setItem("mktobs_theme", JSON.stringify({ colors })), blue);
  await page.route(url, (r) => r.fulfill({ json: { colors: { ...blue, bg: "url(x)" } } }));
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(7, 17, 31)");
  await expect(page.locator("#site-theme")).toBeHidden();
});

test("a late response repaints an already rendered market chart", async ({ page }) => {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  await page.route(url, async (r) => {
    await waiting;
    await r.fulfill({ json: { colors: blue } });
  });
  await page.goto("/twse", { waitUntil: "domcontentloaded" });
  const line = () => page.evaluate(() => window.Chart?.getChart("indexChart")?.data.datasets[0].borderColor);
  try {
    await expect.poll(line).toBe("#f5b544");
  } finally {
    release();
  }
  await expect.poll(line).toBe(blue.accent);
});
