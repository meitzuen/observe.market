// 動能策略：前端版的條件判斷與 MomentumAPI（docs/momentum.html）。
// 正本是 src/strategy_momentum.py；兩邊讀同一份 momentum-config.json，並用
// tests/fixtures/momentum_cases.json 做對照測試（tests/ui/unit/momentum.test.js）。
//
// 指標表格式：{date, market, adjusted, fields: ["id", "name", ...], rows: [[...], ...]}
(function (root) {
  "use strict";

  const STRATEGIES = ["trend", "breakout", "volume_a", "volume_b", "meanrev"];

  function num(row, k) {
    const v = row[k];
    return typeof v === "number" && isFinite(v) ? v : null;
  }

  function paramsFor(cfg, strategy, overrides) {
    const p = Object.assign({}, cfg.common.params, cfg.strategies[strategy].params);
    for (const [k, v] of Object.entries(overrides || {})) if (k in p) p[k] = v;
    return p;
  }

  function commonOk(row, p) {
    const c = num(row, "close"), t = num(row, "turnover_ma20"), v = num(row, "volume");
    return c !== null && t !== null && v !== null && v > 0 && c >= p.min_close && t >= p.min_turnover_ma20;
  }

  const anyNull = (...xs) => xs.some((x) => x === null);

  function evaluate(strategy, row, p) {
    const g = (k) => num(row, k);
    const c = g("close");
    if (strategy === "trend") {
      const ma50 = g("ma50"), ma150 = g("ma150"), ma200 = g("ma200"), prev22 = g("ma200_prev22");
      const lo = g("low_52w"), hi = g("high_52w"), rs = g("rs");
      const vals = {
        ma50, ma150, ma200, ma200_prev22: prev22, low_52w: lo, high_52w: hi, rs,
        from_low: c && lo ? c / lo - 1 : null,
        from_high: c && hi ? c / hi - 1 : null,
      };
      if (anyNull(c, ma50, ma150, ma200, prev22, lo, hi, rs)) return [false, vals];
      const ok = c > ma50 && ma50 > ma150 && ma150 > ma200 && ma200 > prev22 &&
        c >= lo * (1 + p.x) && c >= hi * (1 - p.y) && rs >= p.rs_min;
      return [ok, vals];
    }
    if (strategy === "breakout") {
      const n = Math.trunc(Number(p.n));
      const hhv = g("hhv" + n + "_prev"), vr = g("vol_ratio"), clv = g("clv"), ma50 = g("ma50");
      const vals = { hhv, n, vol_ratio: vr, clv, ma50 };
      if (anyNull(c, hhv, vr, clv) || (p.ma50_filter && ma50 === null)) return [false, vals];
      return [c > hhv && vr >= p.vol_ratio_min && clv >= p.clv_min && (!p.ma50_filter || c > ma50), vals];
    }
    if (strategy === "volume_a") {
      const vr = g("vol_ratio"), chg = g("chg"), ma50 = g("ma50"), o = g("open");
      const vals = { vol_ratio: vr, chg, ma50 };
      if (anyNull(c, o, vr, chg, ma50)) return [false, vals];
      return [vr >= p.vol_ratio_min && c > o && chg >= p.chg_min && c > ma50, vals];
    }
    if (strategy === "volume_b") {
      const obv = g("obv"), obvh = g("obv_hhv55_prev"), hhv = g("hhv55_prev"), udvr = g("udvr50"), ma50 = g("ma50");
      const vals = { obv, obv_hhv55_prev: obvh, hhv55_prev: hhv, udvr50: udvr, ma50 };
      if (anyNull(c, obv, obvh, hhv, udvr, ma50)) return [false, vals];
      return [obv > obvh && c <= hhv && udvr >= p.udvr_min && c > ma50, vals];
    }
    if (strategy === "meanrev") {
      const ma200 = g("ma200"), rsi = g("rsi2"), ma5 = g("ma5");
      const vals = { ma200, rsi2: rsi, ma5 };
      if (anyNull(c, ma200, rsi)) return [false, vals];
      return [c > ma200 && rsi < p.rsi_max, vals];
    }
    throw new Error("unknown strategy " + strategy);
  }

  function passes(strategy, row, p) {
    return commonOk(row, p) && evaluate(strategy, row, p)[0];
  }

  function limitLocked(row, threshold) {
    const o = num(row, "open"), h = num(row, "high"), lo = num(row, "low"), c = num(row, "close"), cr = num(row, "chg") ?? num(row, "chg_raw");
    return cr !== null && o === h && h === lo && lo === c && cr >= threshold;
  }

  // 指標表檔案 → {id: row}
  function rowsOf(doc) {
    const out = {};
    if (!doc || !doc.fields) return out;
    for (const r of doc.rows) {
      const o = {};
      doc.fields.forEach((f, i) => (o[f] = r[i]));
      out[o.id] = o;
    }
    return out;
  }

  // today/prev: {id: row}
  function screen(strategy, today, prev, cfg, overrides) {
    const p = paramsFor(cfg, strategy, overrides);
    const sort = cfg.strategies[strategy].sort;
    const out = [];
    for (const id of Object.keys(today).sort()) {
      const row = today[id];
      if (!commonOk(row, p)) continue;
      const [ok, vals] = evaluate(strategy, row, p);
      if (!ok) continue;
      const was = !!prev && id in prev && passes(strategy, prev[id], p);
      const sv = sort.field in vals ? vals[sort.field] : row[sort.field];
      out.push({
        id,
        name: row.name || "",
        close: row.close,
        chg: row.chg ?? row.chg_raw,
        values: vals,
        sort: sv === undefined ? null : sv,
        new: !!prev && !was,
        limit_locked: limitLocked(row, cfg.limit_locked_chg),
        turnover_ma20: row.turnover_ma20,
      });
    }
    out.sort((a, b) => {
      if ((a.sort === null) !== (b.sort === null)) return a.sort === null ? 1 : -1;
      const d = sort.desc ? (b.sort || 0) - (a.sort || 0) : (a.sort || 0) - (b.sort || 0);
      return d || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    return out;
  }

  // ---- MomentumAPI：瀏覽器端的「API」 -------------------------------------
  // screen(strategy, {market, date, overrides}) → {date, prevDate, adjusted, params, rows}
  // date 省略時用最新交易日；資料來自 R2 的 {market}/indicators/{date}.json。
  function createAPI(deps) {
    const load = deps.loadJSON;
    const url = deps.dataUrl;
    const cache = new Map();
    let cfgP = null, manifestP = null;

    function get(path) {
      if (!cache.has(path)) {
        const p = load(url(path)).catch((e) => {
          cache.delete(path);
          throw e;
        });
        cache.set(path, p);
      }
      return cache.get(path);
    }
    function config() {
      return (cfgP = cfgP || load(deps.configUrl || "assets/momentum-config.json"));
    }
    function manifest() {
      return (manifestP = manifestP || get("manifest.json"));
    }
    async function dates(market) {
      const m = await manifest();
      return ((m[market] || {}).indicators || []).slice(); // 新到舊
    }
    async function day(market, date) {
      return get(market + "/indicators/" + date + ".json");
    }
    async function screenAPI(strategy, opts) {
      const o = Object.assign({ market: "twse" }, opts || {});
      if (!STRATEGIES.includes(strategy)) throw new Error("unknown strategy " + strategy);
      const [cfg, ds] = await Promise.all([config(), dates(o.market)]);
      const date = o.date || ds[0];
      if (!date) return { date: null, prevDate: null, adjusted: false, params: paramsFor(cfg, strategy, o.overrides), rows: [] };
      const i = ds.indexOf(date);
      const prevDate = i >= 0 ? ds[i + 1] || null : null;
      const [doc, prevDoc] = await Promise.all([
        day(o.market, date),
        prevDate ? day(o.market, prevDate).catch(() => null) : Promise.resolve(null),
      ]);
      return {
        date,
        prevDate,
        adjusted: !!doc.adjusted,
        params: paramsFor(cfg, strategy, o.overrides),
        rows: screen(strategy, rowsOf(doc), prevDoc ? rowsOf(prevDoc) : null, cfg, o.overrides),
      };
    }
    return { screen: screenAPI, config, dates, day };
  }

  const api = { STRATEGIES, paramsFor, commonOk, evaluate, passes, limitLocked, rowsOf, screen, createAPI };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") {
    window.Momentum = api;
    if (window.UIData) {
      window.MomentumAPI = createAPI({ loadJSON: window.UIData.loadJSON, dataUrl: window.UIData.dataUrl });
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
