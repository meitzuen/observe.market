const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../../../docs/assets/research.js");

test("fmtValue: percent, signed, int, missing", () => {
  assert.equal(R.fmtValue(0.01234, "pct", true), "+1.23%");
  assert.equal(R.fmtValue(-0.005, "pct", true), "-0.50%");
  assert.equal(R.fmtValue(0.5, "pct0"), "50.0%");
  assert.equal(R.fmtValue(12345, "int"), "12,345");
  assert.equal(R.fmtValue(null, "pct"), "—");
  assert.equal(R.fmtValue("1 天", "text"), "1 天");
});

test("renderTable escapes text and colours signed cells", () => {
  const html = R.renderTable({
    columns: [{ key: "g", label: "<b>", fmt: "text" }, { key: "v", label: "x", fmt: "pct", signed: true }],
    rows: [{ g: "<script>", v: 0.02 }, { g: "b", v: -0.01 }],
  });
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes('class="num price-up">+2.00%'));
  assert.ok(html.includes('class="num price-down">-1.00%'));
});

test("renderChart handles negative values and skips nulls", () => {
  const svg = R.renderChart({ fmt: "pct", labels: ["1", "2"], series: [{ name: "a", values: [0.01, -0.02] }, { name: "b", values: [null, 0.005] }] });
  assert.equal((svg.match(/<rect/g) || []).length, 3);
  assert.equal(R.renderChart({ labels: [], series: [] }), "");
});

test("renderReport shows conclusion, sections and method", () => {
  const html = R.renderReport(
    { title: "T", date: "2026-12-18", conclusion: ["結論一"] },
    { question: "Q", data_range: { start: "2020-01-02", end: "2026-12-17", adjusted: true }, kpis: [{ label: "k", value: 3, fmt: "int" }], sections: [{ title: "S", table: { columns: [], rows: [] } }], method: ["m"] },
  );
  for (const s of ["T", "結論一", "Q", "S", "研究方法", "2020-01-02"]) assert.ok(html.includes(s), s);
  assert.ok(!html.includes("未做除權息還原"));
});

test("sortTopics newest first; pickTopic falls back to first", () => {
  const t = R.sortTopics([{ slug: "a", date: "2026-01-01" }, { slug: "b", date: "2026-12-01" }]);
  assert.deepEqual(t.map((x) => x.slug), ["b", "a"]);
  assert.equal(R.pickTopic(t, "a").slug, "a");
  assert.equal(R.pickTopic(t, "zzz").slug, "b");
  assert.equal(R.pickTopic([], "a"), null);
});

test("renderReport warns per market when a market is unadjusted", () => {
  const html = R.renderReport({}, { data_range: { adjusted: { twse: true, tpex: false } } });
  assert.ok(html.includes("上櫃股票的價格未做除權息還原"));
  assert.ok(!R.renderReport({}, { data_range: { adjusted: { twse: true } } }).includes("未做除權息還原"));
});

test("renderChart: signed false drops the plus sign", () => {
  const chart = { fmt: "pct0", labels: ["1"], series: [{ name: "a", values: [0.25] }] };
  assert.ok(R.renderChart(chart).includes("+25.0%"));
  const plain = R.renderChart({ ...chart, signed: false });
  assert.ok(plain.includes(">25.0%") && !plain.includes("+25.0%"));
});

test("renderChart line: one path per series, dashed baseline, monthly tooltip", () => {
  const svg = R.renderChart({
    type: "line", fmt: "num", labels: ["2020-11", "2020-12", "2021-01"],
    series: [{ name: "0050", values: [100, 110, 130] }, { name: "<大盤>", values: [100, null, 120], dash: true }],
  });
  assert.equal((svg.match(/<path/g) || []).length, 2);
  assert.equal((svg.match(/stroke-dasharray/g) || []).length, 1);
  assert.ok(svg.includes("2020-12\n0050：110\n&lt;大盤&gt;：—"));
  assert.ok(!svg.includes("<大盤>") && !svg.includes("NaN"));
  assert.ok(svg.includes(">2021</text>"));
  assert.equal(R.renderChart({ type: "line", labels: ["2020-01"], series: [{ name: "a", values: [1] }] }), "");
});

test("renderTable inserts one heading per group", () => {
  const html = R.renderTable({
    columns: [{ key: "g", label: "x", fmt: "text" }, { key: "v", label: "y", fmt: "int" }],
    rows: [{ group: "1 倍", g: "a", v: 1 }, { group: "1 倍", g: "b", v: 2 }, { group: "2 倍", g: "c", v: 3 }],
  });
  assert.equal((html.match(/rt-group/g) || []).length, 2);
  assert.ok(html.includes('colspan="2"'));
});

test("renderChart bars: scaled to the largest value, escaped, empty when nothing positive", () => {
  const html = R.renderChart({ type: "bars", rows: [{ label: "<a>", value: 200, text: "200 萬", tone: 1 }, { label: "b", value: 50, fmt: "int" }] });
  assert.ok(html.includes("width:100.0%") && html.includes("width:25.0%"));
  assert.ok(html.includes("&lt;a&gt;") && html.includes("200 萬"));
  assert.equal(R.renderChart({ type: "bars", rows: [] }), "");
});

test("renderReport: bold lead conclusions and folded sections", () => {
  const html = R.renderReport(
    { title: "T", conclusion: [{ h: "重點", t: "說明" }, "一般"] },
    { sections: [{ title: "收合", fold: true, table: { columns: [], rows: [] } }, { title: "展開" }], method: ["m"], foldMethod: true },
  );
  assert.ok(html.includes("<li><b>重點</b><span>說明</span></li><li>一般</li>"));
  assert.ok(html.includes('research-fold"><summary>收合</summary>') && html.includes("<h3>展開</h3>"));
  assert.ok(html.includes('<details class="research-method"><summary>'));
});

test("renderChart line: percent axis uses whole numbers without -0", () => {
  const svg = R.renderChart({ type: "line", fmt: "pct0", labels: ["2020-01", "2020-02"], series: [{ name: "a", values: [0, -0.55] }] });
  assert.ok(svg.includes(">0%</text>") && svg.includes(">-60%</text>"));
  assert.ok(!svg.includes(">-0"));
});

test("renderChart line: long periods label only some years", () => {
  const labels = Array.from({ length: 24 * 12 }, (_, i) => `${2003 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
  const svg = R.renderChart({ type: "line", fmt: "num", labels, series: [{ name: "a", values: labels.map((_, i) => i + 1) }] });
  const years = [...svg.matchAll(/>(20\d\d)<\/text>/g)].map((m) => Number(m[1]));
  assert.deepEqual(years, [2004, 2007, 2010, 2013, 2016, 2019, 2022, 2025]);
});
