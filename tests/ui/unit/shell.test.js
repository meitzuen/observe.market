const test = require("node:test");
const assert = require("node:assert/strict");
const Shell = require("../../../docs/assets/shell.js");

const stocks = {
  "2330": { name: "台積電", type: "twse" },
  "2454": { name: "聯發科", type: "twse" },
  "00835B": { name: "第一金科技債10+", type: "tpex" },
  "6488": { name: "環球晶", type: "tpex" },
};

test("NAV has 38 distinct pages grouped by purpose", () => {
  const hrefs = Shell.NAV.flatMap((g) => g.items.map((it) => it.href));
  assert.equal(hrefs.length, 38);
  assert.equal(new Set(hrefs).size, hrefs.length);
  assert.deepEqual(Shell.NAV.map((g) => g.label), ["市場", "選股", "技術", "策略", "權證", "當沖", "工具"]);
  assert.equal(Shell.searchPages("熱門題材", Shell.NAV)[0].href, "heatmap");
  for (const [label, group] of Object.entries({
    處置股: "市場", 處置策略: "策略", 布林選股: "選股", 布林回測: "策略",
    玩股基本面: "選股", VCP型態: "技術", 區間波動率: "技術",
  })) {
    assert.equal(Shell.searchPages(label, Shell.NAV)[0].group, group, label);
  }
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
  assert.equal(Shell.searchPages("縮量回踩", Shell.NAV)[0].href, "bollinger-screener");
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
      { label: "技術", items: ["vcp", "nope", "punish", "gap"] },
      { label: "不存在", items: ["x"] },
      { label: "當沖", items: [] },
    ],
  };
  const nav = Shell.applyNavOrder(Shell.NAV, order);
  assert.deepEqual(nav.map((g) => g.label), ["技術", "當沖", "市場", "選股", "策略", "權證", "工具"]);
  const hrefs = nav[0].items.map((i) => i.href);
  assert.deepEqual(hrefs.slice(0, 3), ["vcp", "gap", "tech-signals"]);
  assert.equal(hrefs.length, 6);
  // Pages never move between groups and nothing is lost.
  assert.equal(nav.reduce((n, g) => n + g.items.length, 0), 38);
  // The default NAV is untouched.
  assert.equal(Shell.NAV[0].label, "市場");
  assert.equal(Shell.NAV[2].items[0].href, "tech-signals");
});

test("old default order adopts the new groups and retains saved ranks and hidden pages", () => {
  const groups = ["市場", "策略", "權證", "選股", "工具", "當沖"].map((label) => ({ label, items: [] }));
  groups[1].items = ["bollinger", "punish", "vcp", "disposal"];
  const nav = Shell.applyNavOrder(Shell.NAV, { groups, hidden: ["vcp", "dashboard"] });
  assert.deepEqual(nav.map((g) => g.label), Shell.NAV.map((g) => g.label));
  assert.deepEqual(nav.find((g) => g.label === "策略").items.slice(0, 2).map((it) => it.href), ["bollinger", "disposal"]);
  assert.deepEqual(Shell.navToOrder(nav).hidden, ["vcp", "dashboard"]);
  assert.deepEqual(Shell.navToOrder(Shell.visibleNav(nav)).groups.flatMap((g) => g.items).length, 36);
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
  assert.equal(nav.find((g) => g.label === "技術").items.find((it) => it.href === "vcp").hidden, true);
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
  const order = { groups: [{ label: "技術", items: ["vcp", "gap"] }], hidden: ["gap"] };
  const g = Shell.applyNavOrder(Shell.NAV, order).find((x) => x.label === "技術");
  assert.deepEqual(g.items.slice(0, 2).map((it) => [it.href, !!it.hidden]), [["vcp", false], ["gap", true]]);
});
