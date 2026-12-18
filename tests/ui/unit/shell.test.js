const test = require("node:test");
const assert = require("node:assert/strict");
const Shell = require("../../../docs/assets/shell.js");

const stocks = {
  "2330": { name: "台積電", type: "twse" },
  "2454": { name: "聯發科", type: "twse" },
  "00835B": { name: "第一金科技債10+", type: "tpex" },
  "6488": { name: "環球晶", type: "tpex" },
};

test("NAV has 6 groups and 37 pages, with market heatmap and Bollinger screener", () => {
  assert.equal(Shell.NAV.length, 6);
  assert.equal(Shell.NAV.reduce((n, g) => n + g.items.length, 0), 37);
  assert.equal(Shell.searchPages("熱門題材", Shell.NAV)[0].href, "heatmap");
  assert.ok(Shell.NAV.find((g) => g.label === "選股").items.some((p) => p.href === "bollinger-screener"));
});

test("searchStocks: exact code ranks first", () => {
  const r = Shell.searchStocks("2330", stocks);
  assert.equal(r[0].id, "2330");
});

test("searchStocks: matches Chinese name substring", () => {
  const r = Shell.searchStocks("聯發", stocks);
  assert.deepEqual(r.map((s) => s.id), ["2454"]);
});

test("searchStocks: lowercase input matches letter-suffixed codes", () => {
  const r = Shell.searchStocks("00835b", stocks);
  assert.equal(r[0].id, "00835B");
});

test("searchStocks: regex metacharacters and markup do not throw or match", () => {
  for (const q of [".*", "(", "\\", "[a-", "<img src=x onerror=1>", "'; drop"]) {
    assert.deepEqual(Shell.searchStocks(q, stocks), [], `query ${q}`);
  }
});

test("searchStocks: empty query or missing data returns []", () => {
  assert.deepEqual(Shell.searchStocks("", stocks), []);
  assert.deepEqual(Shell.searchStocks("2330", null), []);
});

test("searchPages: matches label, then description", () => {
  assert.equal(Shell.searchPages("跳空", Shell.NAV)[0].href, "gap");
  assert.ok(Shell.searchPages("VCP", Shell.NAV).some((p) => p.href === "vcp"));
});

test("searchPages: hostile text returns []", () => {
  assert.deepEqual(Shell.searchPages("<script>", Shell.NAV), []);
});

test("latestDate picks the newest across markets (arrays are newest-first)", () => {
  const m = {
    twse: { daily_price: ["2026-10-08", "2026-10-07"] },
    tpex: { daily_price: ["2026-10-09", "2026-10-08"] },
  };
  assert.equal(Shell.latestDate(m), "2026-10-09");
});

test("latestDate tolerates missing or malformed manifest", () => {
  assert.equal(Shell.latestDate(null), null);
  assert.equal(Shell.latestDate({}), null);
  assert.equal(Shell.latestDate({ twse: { daily_price: "nope" } }), null);
});

test("isStale: more than 3 calendar days is stale, exactly 3 is not", () => {
  assert.equal(Shell.isStale("2026-10-06", "2026-10-09"), false);
  assert.equal(Shell.isStale("2026-10-05", "2026-10-09"), true);
  assert.equal(Shell.isStale("2026-10-09", "2026-10-09"), false);
});

test("isStale: unknown latest date is not reported as stale", () => {
  assert.equal(Shell.isStale(null, "2026-10-09"), false);
});

test("mount is exported as a function (no-op outside the browser)", () => {
  assert.equal(typeof Shell.mount, "function");
});

test("applyNavOrder: reorders groups and items, ignores unknowns, keeps the rest", () => {
  const order = {
    groups: [
      { label: "策略", items: ["vcp", "nope", "punish"] },
      { label: "不存在", items: ["x"] },
      { label: "當沖", items: [] },
    ],
  };
  const nav = Shell.applyNavOrder(Shell.NAV, order);
  assert.deepEqual(nav.map((g) => g.label), ["策略", "當沖", "市場", "權證", "選股", "工具"]);
  const hrefs = nav[0].items.map((i) => i.href);
  assert.deepEqual(hrefs.slice(0, 3), ["vcp", "punish", "disposal"]);
  assert.equal(hrefs.length, 14);
  // Pages never move between groups and nothing is lost.
  assert.equal(nav.reduce((n, g) => n + g.items.length, 0), 37);
  // The default NAV is untouched.
  assert.equal(Shell.NAV[0].label, "市場");
  assert.equal(Shell.NAV[1].items[0].href, "punish");
});

test("applyNavOrder: empty, missing or malformed order returns the default", () => {
  for (const o of [null, undefined, {}, { groups: [] }, { groups: "x" }, { groups: [null, 3] }]) {
    const nav = Shell.applyNavOrder(Shell.NAV, o);
    assert.deepEqual(Shell.navToOrder(nav), Shell.navToOrder(Shell.NAV));
  }
});

test("navToOrder round-trips through applyNavOrder", () => {
  const order = Shell.navToOrder(Shell.NAV.slice().reverse());
  assert.deepEqual(Shell.navToOrder(Shell.applyNavOrder(Shell.NAV, order)), order);
});

test("applyNavOrder: a page missing from a saved order (fire) stays in its group, last", () => {
  const personal = Shell.NAV.find((g) => g.label === "工具");
  const saved = { groups: [{ label: "工具", items: personal.items.map((it) => it.href).filter((h) => h !== "fire").reverse() }] };
  const out = Shell.applyNavOrder(Shell.NAV, saved).find((g) => g.label === "工具");
  assert.equal(out.items.length, personal.items.length);
  assert.equal(out.items[out.items.length - 1].href, "fire");
});

test("applyNavOrder marks hidden pages; visibleNav drops them and emptied groups", () => {
  const tools = Shell.NAV.find((g) => g.label === "工具");
  const order = { groups: [], hidden: ["vcp", "nope", ...tools.items.map((it) => it.href)] };
  const nav = Shell.applyNavOrder(Shell.NAV, order);
  assert.equal(nav.find((g) => g.label === "策略").items.find((it) => it.href === "vcp").hidden, true);
  assert.equal(Shell.NAV.flatMap((g) => g.items).some((it) => it.hidden), false, "NAV itself is untouched");
  const vis = Shell.visibleNav(nav);
  assert.equal(vis.some((g) => g.label === "工具"), false);
  assert.equal(vis.flatMap((g) => g.items).some((it) => it.href === "vcp"), false);
  assert.equal(Shell.searchPages("VCP", vis, 5).length, 0);
  const saved = Shell.navToOrder(nav);
  assert.deepEqual(saved.hidden.slice().sort(), ["vcp", ...tools.items.map((it) => it.href)].sort());
  assert.deepEqual(Shell.navToOrder(Shell.applyNavOrder(Shell.NAV, saved)), saved);
});

test("hidden pages keep their place in a saved order", () => {
  const order = { groups: [{ label: "策略", items: ["vcp", "punish"] }], hidden: ["punish"] };
  const g = Shell.applyNavOrder(Shell.NAV, order).find((x) => x.label === "策略");
  assert.deepEqual(g.items.slice(0, 2).map((it) => [it.href, !!it.hidden]), [["vcp", false], ["punish", true]]);
});
