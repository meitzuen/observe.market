const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const M = require("../../../docs/assets/momentum.js");

const ROOT = path.join(__dirname, "..", "..", "..");
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/assets/momentum-config.json"), "utf8"));
const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/momentum_cases.json"), "utf8"));

test("boundary cases match the Python reference (剛好符合／差一點不符合)", () => {
  for (const c of cases) {
    const got = M.screen(c.strategy, { [c.row.id]: c.row }, null, cfg, c.overrides);
    assert.equal(got.length > 0, c.expect, c.name);
  }
  for (const s of M.STRATEGIES) {
    assert.ok(cases.some((c) => c.strategy === s && c.expect), s + " pass case");
    assert.ok(cases.some((c) => c.strategy === s && !c.expect), s + " fail case");
  }
});

function row(id, extra) {
  return Object.assign(
    { id, name: id, open: 100, high: 100, low: 100, close: 100.01, volume: 1000, chg_raw: 0,
      turnover_ma20: 1e8, ma200: 100, rsi2: 5 },
    extra,
  );
}

test("sort, new flag and limit-locked note", () => {
  const today = {
    "1101": row("1101", { rsi2: 8 }),
    "2330": row("2330", { rsi2: 3 }),
    "2454": row("2454", { rsi2: 5, open: 110, high: 110, low: 110, close: 110, chg_raw: 0.0995 }),
  };
  const prev = { "1101": row("1101", { rsi2: 9 }), "2330": row("2330", { rsi2: 30 }) };
  const out = M.screen("meanrev", today, prev, cfg);
  assert.deepEqual(out.map((r) => r.id), ["2330", "2454", "1101"]);
  assert.deepEqual(out.map((r) => [r.new, r.limit_locked]), [[true, false], [true, true], [false, false]]);
});

test("MomentumAPI reads latest and previous indicator files", async () => {
  const fields = ["id", "name", "open", "high", "low", "close", "volume", "chg_raw", "turnover_ma20", "ma200", "rsi2"];
  const files = {
    "manifest.json": { twse: { indicators: ["2026-12-17", "2026-12-16"] } },
    "twse/indicators/2026-12-17.json": { date: "2026-12-17", adjusted: false, fields,
      rows: [["2330", "台積電", 100, 100, 100, 100.01, 1000, 0, 1e8, 100, 5]] },
    "twse/indicators/2026-12-16.json": { date: "2026-12-16", adjusted: false, fields,
      rows: [["2330", "台積電", 100, 100, 100, 100.01, 1000, 0, 1e8, 100, 50]] },
    "cfg": cfg,
  };
  const api = M.createAPI({ loadJSON: async (u) => files[u], dataUrl: (p) => p, configUrl: "cfg" });
  const r = await api.screen("meanrev", { market: "twse" });
  assert.equal(r.date, "2026-12-17");
  assert.equal(r.prevDate, "2026-12-16");
  assert.equal(r.adjusted, false);
  assert.deepEqual(r.rows.map((x) => [x.id, x.new]), [["2330", true]]);
  const r2 = await api.screen("meanrev", { market: "twse", overrides: { rsi_max: 4 } });
  assert.equal(r2.rows.length, 0);
  assert.equal(r2.params.rsi_max, 4);
});

test("reduction jump uses adjusted change and is not flagged as limit up", () => {
  const today = { "2330": row("2330", { open: 200, high: 200, low: 200, close: 200, chg_raw: 1, chg: 0 }) };
  const out = M.screen("meanrev", today, null, cfg);
  assert.equal(out[0].chg, 0);
  assert.equal(out[0].limit_locked, false);
});
