const test = require("node:test");
const assert = require("node:assert/strict");
const { realRate, annuityFactor, simulate, analyze } = require("../../../docs/assets/fire.js");

const BASE = {
  age: 30,
  retireAge: 65,
  lifeAge: 84,
  netWorth: 1000000,
  monthlySave: 20000,
  monthlySpend: 40000,
  returnPct: 7,
  inflationPct: 3,
  retired: false,
};

test("realRate: Fisher, not simple subtraction", () => {
  assert.ok(Math.abs(realRate(7, 3) - (1.07 / 1.03 - 1)) < 1e-12);
  assert.equal(realRate(5, 5), 0);
});

test("annuityFactor: zero rate and zero years", () => {
  assert.equal(annuityFactor(0, 10), 10);
  assert.equal(annuityFactor(0.05, 0), 0);
  assert.ok(Math.abs(annuityFactor(0.05, 1) - 1 / 1.05) < 1e-12);
});

test("analyze: FIRE number = spending for 54 years discounted at the real rate", () => {
  const r = analyze(BASE);
  // 480,000/yr × annuity(3.8835%, 54) ≈ 10.78M
  assert.ok(Math.abs(r.fireNumber / 10780518 - 1) < 1e-4, String(r.fireNumber));
});

test("analyze: max monthly spend ends exactly at zero", () => {
  const r = analyze(BASE);
  // ≈ 21.06M at 65 spread over 19 years
  assert.ok(Math.abs(r.maxMonthlySpend / 132324 - 1) < 1e-4, String(r.maxMonthlySpend));
  const sim = simulate(Object.assign({}, BASE, { monthlySpend: r.maxMonthlySpend }));
  assert.ok(Math.abs(sim.rows[sim.rows.length - 1].real) < 1);
  assert.equal(sim.depletedAge, null);
});

test("analyze: applying the FIRE number as net worth lets you retire today", () => {
  const r = analyze(BASE);
  const again = analyze(Object.assign({}, BASE, { netWorth: r.fireNumber, retired: true }));
  assert.ok(Math.abs(again.leftover) < 1);
  assert.equal(again.earliestRetireAge, 30);
});

test("simulate: money running out is clamped at 0 with the depletion age", () => {
  const sim = simulate(Object.assign({}, BASE, { netWorth: 0, monthlySave: 0, retired: true }));
  assert.equal(sim.depletedAge, 31);
  assert.ok(sim.rows.every((row) => row.real >= 0));
  assert.equal(sim.rows.length, 84 - 30 + 1);
});

test("simulate: nominal = real grown by inflation", () => {
  const sim = simulate(BASE);
  const row = sim.rows[10];
  assert.ok(Math.abs(row.nominal - row.real * Math.pow(1.03, 10)) < 1e-6);
});

test("analyze: earliest retire age is the first age that lasts to lifeAge", () => {
  const r = analyze(BASE);
  const ea = r.earliestRetireAge;
  assert.ok(ea > 30 && ea < 65);
  const at = (ra) => simulate(Object.assign({}, BASE, { retireAge: ra }));
  assert.equal(at(ea).depletedAge, null);
  assert.notEqual(at(ea - 1).depletedAge, null);
});

test("analyze: retired mode ignores retire age and saving", () => {
  const r = analyze(Object.assign({}, BASE, { retired: true, retireAge: 60, monthlySave: 99999 }));
  assert.equal(r.inputs.retireAge, 30);
  assert.equal(r.inputs.monthlySave, 0);
});
