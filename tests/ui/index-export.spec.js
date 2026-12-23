const { test, expect } = require("@playwright/test");

// 個股行情 (index.html): 50 rows per page, row selection, 全選 across pages,
// and CSV export with selectable fields (default stock_code only). Desktop only.

async function readDownload(download) {
  const fs = require("node:fs");
  return fs.readFileSync(await download.path(), "utf8");
}

test.describe("index.html stock table selection + CSV export", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
  });

  test("rows-per-page offers 50", async ({ page }) => {
    await page.goto("/index.html", { waitUntil: "networkidle" });
    await page.selectOption("#rows-per-page", "50");
    await expect(page.locator("#stock-list tr")).toHaveCount(50);
  });

  test("rows-per-page works while the side panels are still loading", async ({ page }) => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route("**/daily_punish/**", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto("/index.html");
    await expect(page.locator("#stock-list tr")).toHaveCount(10);
    await page.selectOption("#rows-per-page", "50");
    await expect(page.locator("#stock-list tr")).toHaveCount(50);
    release();
  });

  test("selected rows export as CSV with only stock_code by default", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/index.html", { waitUntil: "networkidle" });
    await expect(page.locator("#export-csv")).toBeDisabled();

    const rows = page.locator("#stock-list tr");
    const codes = [
      (await rows.nth(0).locator("td").nth(1).innerText()).trim(),
      (await rows.nth(2).locator("td").nth(1).innerText()).trim(),
    ];
    await rows.nth(0).locator("input.row-select").check();
    await rows.nth(2).locator("input.row-select").check();
    await expect(page.locator("#selected-info")).toHaveText("已選 2 檔");
    await expect(page.locator("#select-all")).toHaveJSProperty("indeterminate", true);

    await page.click("#export-csv");
    await expect(page.locator("#export-modal")).toHaveClass(/open/);
    const checked = page.locator("#export-fields input:checked");
    await expect(checked).toHaveCount(1);
    await expect(checked).toHaveAttribute("data-field", "stock_code");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#export-confirm"),
    ]);
    expect(download.suggestedFilename()).toMatch(/^stocks_\d{4}-\d{2}-\d{2}\.csv$/);
    const text = await readDownload(download);
    expect(text).toBe("﻿stock_code\r\n" + codes.join("\r\n") + "\r\n");
    expect(errors).toEqual([]);
  });

  test("全選 selects every filtered row across pages; extra fields are exported", async ({ page }) => {
    await page.goto("/index.html", { waitUntil: "networkidle" });
    await page.fill("#price-min", "500");
    const total = Number(await page.locator("#stock-count").innerText());
    expect(total).toBeGreaterThan(10); // spans more than one page of 10

    await page.check("#select-all");
    await expect(page.locator("#selected-info")).toHaveText(`已選 ${total} 檔`);
    await page.click("#next-page");
    await expect(page.locator("#stock-list input.row-select:not(:checked)")).toHaveCount(0);

    await page.click("#export-csv");
    await page.check('#export-fields input[data-field="name"]');
    await page.check('#export-fields input[data-field="close"]');
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#export-confirm"),
    ]);
    const lines = (await readDownload(download)).replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines[0]).toBe("stock_code,name,close");
    expect(lines).toHaveLength(total + 1);
    for (const l of lines.slice(1)) expect(Number(l.split(",").pop())).toBeGreaterThanOrEqual(500);

    await page.uncheck("#select-all");
    await expect(page.locator("#selected-info")).toHaveText("已選 0 檔");
    await expect(page.locator("#export-csv")).toBeDisabled();
  });
});
