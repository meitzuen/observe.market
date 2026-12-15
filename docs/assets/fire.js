(function (root) {
  "use strict";

  // FIRE / Die-with-Zero maths. Everything is simulated yearly in today's
  // money: the portfolio grows at the real rate (nominal return net of
  // inflation); savings are added and spending is withdrawn at the end of
  // each year. Pure functions, unit tested in tests/ui/unit/fire.test.js.

  function realRate(retPct, inflPct) {
    return (1 + retPct / 100) / (1 + inflPct / 100) - 1;
  }

  // Present value of 1 paid at the end of each of n years at rate r.
  function annuityFactor(r, n) {
    if (n <= 0) return 0;
    if (Math.abs(r) < 1e-12) return n;
    return (1 - Math.pow(1 + r, -n)) / r;
  }

  // Normalised inputs. retired=true means no more saving from today.
  function normalize(p) {
    const age = Math.max(0, Math.round(p.age));
    const lifeAge = Math.max(age + 1, Math.round(p.lifeAge));
    const retireAge = p.retired
      ? age
      : Math.min(lifeAge, Math.max(age, Math.round(p.retireAge)));
    return {
      age,
      retireAge,
      lifeAge,
      netWorth: Math.max(0, p.netWorth || 0),
      monthlySave: p.retired ? 0 : Math.max(0, p.monthlySave || 0),
      monthlySpend: Math.max(0, p.monthlySpend || 0),
      r: realRate(p.returnPct, p.inflationPct),
      infl: p.inflationPct / 100,
    };
  }

  // Year-by-year path from today to lifeAge. `real` is in today's money,
  // `nominal` is the same amount in that year's money. Once the money runs
  // out it stays at 0 and depletedAge records when that happened.
  function simulate(p) {
    const q = normalize(p);
    const rows = [];
    let a = q.netWorth;
    let depletedAge = null;
    rows.push({ age: q.age, real: a, nominal: a, working: q.age < q.retireAge });
    for (let age = q.age; age < q.lifeAge; age++) {
      const working = age < q.retireAge;
      a = a * (1 + q.r) + (working ? 12 * q.monthlySave : -12 * q.monthlySpend);
      if (a < 0) {
        // under 1 元 short is float noise from an exact zero-ending plan
        if (a < -1 && depletedAge == null) depletedAge = age + 1;
        a = 0;
      }
      const t = age + 1 - q.age;
      rows.push({
        age: age + 1,
        real: a,
        nominal: a * Math.pow(1 + q.infl, t),
        working: age + 1 < q.retireAge,
      });
    }
    return { rows, depletedAge, inputs: q };
  }

  // Assets at retirement age (today's money), saving until then.
  function assetsAtRetirement(q) {
    const n = q.retireAge - q.age;
    const g = Math.pow(1 + q.r, n);
    return q.netWorth * g + 12 * q.monthlySave * (n > 0 ? (Math.abs(q.r) < 1e-12 ? n : (g - 1) / q.r) : 0);
  }

  // The headline numbers.
  //  fireNumber: assets needed to retire TODAY and reach 0 exactly at lifeAge.
  //  neededAtRetire: assets needed at retireAge to reach 0 at lifeAge.
  //  maxMonthlySpend: highest monthly spend that, with today's assets and
  //    the planned saving until retireAge, ends exactly at 0 at lifeAge.
  //  earliestRetireAge: first age at which retiring still lasts to lifeAge.
  function analyze(p) {
    const sim = simulate(p);
    const q = sim.inputs;
    const yearlySpend = 12 * q.monthlySpend;
    const fireNumber = yearlySpend * annuityFactor(q.r, q.lifeAge - q.age);
    const neededAtRetire = yearlySpend * annuityFactor(q.r, q.lifeAge - q.retireAge);
    const atRetire = assetsAtRetirement(q);
    const retYears = q.lifeAge - q.retireAge;
    const maxMonthlySpend = retYears > 0 ? atRetire / annuityFactor(q.r, retYears) / 12 : null;

    let earliestRetireAge = null;
    // Retiring at lifeAge itself means never retiring, so it is not counted;
    // a retired user can only "retire" today.
    const lastRa = q.monthlySave > 0 || q.retireAge > q.age ? q.lifeAge - 1 : q.age;
    for (let ra = q.age; ra <= lastRa; ra++) {
      const qq = Object.assign({}, q, { retireAge: ra });
      const need = yearlySpend * annuityFactor(q.r, q.lifeAge - ra);
      if (assetsAtRetirement(qq) >= need - 1e-6) {
        earliestRetireAge = ra;
        break;
      }
    }
    const last = sim.rows[sim.rows.length - 1];
    return {
      rows: sim.rows,
      inputs: q,
      realRate: q.r,
      fireNumber,
      neededAtRetire,
      assetsAtRetire: atRetire,
      maxMonthlySpend,
      earliestRetireAge,
      depletedAge: sim.depletedAge,
      leftover: last.real,
      leftoverNominal: last.nominal,
    };
  }

  const api = { realRate, annuityFactor, simulate, analyze };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Fire = api;
})(typeof window !== "undefined" ? window : globalThis);
