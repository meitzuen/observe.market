// 動能策略頁（docs/momentum.html）。條件判斷在 momentum.js（與 src/strategy_momentum.py 對照測試）。
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const num = (v, d = 2) => (v == null || !isFinite(v) ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
  const pct = (v, d = 2) => (v == null || !isFinite(v) ? "—" : (v > 0 ? "+" : "") + (v * 100).toFixed(d) + "%");
  const cls = (v) => (v > 0 ? "price-up" : v < 0 ? "price-down" : "");
  const lots = (v) => (v == null ? "—" : Math.round(v / 1000).toLocaleString());

  const API = window.MomentumAPI;
  const M = window.Momentum;
  const MARKETS = ["twse", "tpex"];
  const MARKET_LABEL = { twse: "上市", tpex: "上櫃" };

  // 各策略的關鍵欄位：[key, 標題, 格式化(r)]；key 對應 row.values
  const COLS = {
    trend: [
      ["rs", "RS", (v) => num(v, 0)],
      ["from_low", "距 52 週低", (v) => pct(v, 1)],
      ["from_high", "距 52 週高", (v) => pct(v, 1)],
      ["ma50", "MA50", (v) => num(v)],
      ["ma150", "MA150", (v) => num(v)],
      ["ma200", "MA200", (v) => num(v)],
    ],
    breakout: [
      ["vol_ratio", "量比", (v) => num(v)],
      ["hhv", "前 n 日高", (v) => num(v)],
      ["clv", "CLV", (v) => num(v)],
      ["ma50", "MA50", (v) => num(v)],
    ],
    volume_a: [
      ["vol_ratio", "量比", (v) => num(v)],
      ["chg", "還原漲幅", (v) => pct(v)],
      ["ma50", "MA50", (v) => num(v)],
    ],
    volume_b: [
      ["udvr50", "UDVR(50)", (v) => num(v)],
      ["obv", "OBV（張）", (v) => lots(v)],
      ["obv_hhv55_prev", "前 55 日 OBV 高（張）", (v) => lots(v)],
      ["hhv55_prev", "前 55 日高", (v) => num(v)],
      ["ma50", "MA50", (v) => num(v)],
    ],
    meanrev: [
      ["rsi2", "RSI(2)", (v) => num(v)],
      ["ma200", "MA200", (v) => num(v)],
      ["ma5", "MA5（出場線）", (v) => num(v)],
    ],
  };

  // Each strategy: rules [名稱, 門檻, 白話理由?] plus a sort line, shown as a rule-box.
  const RULES = {
    trend: (p) => ({
      rules: [
        ["均線多頭", "收盤 &gt; MA50 &gt; MA150 &gt; MA200"],
        ["長線上彎", "MA200 高於 22 個交易日前", "200 日線往上走"],
        ["遠離低點", `收盤 ≥ 52 週低點 × (1 + ${pctAbs(p.x)})`],
        ["接近高點", `收盤 ≥ 52 週高點 × (1 − ${pctAbs(p.y)})`],
        ["相對強度", `RS ≥ ${p.rs_min}`, "上市＋上櫃一起排名，0～99"],
      ],
      sort: "依 RS 由高到低。",
    }),
    breakout: (p) => ({
      rules: [
        ["突破前高", `收盤 &gt; 前 ${p.n} 日最高價`, "不含當天"],
        ["帶量", `量比 ≥ ${p.vol_ratio_min}`, "量比＝當日量 ÷ 前 20 日均量"],
        ["收得強", `CLV ≥ ${p.clv_min}`, "收在當日區間上半部"],
        ...(p.ma50_filter ? [["趨勢向上", "收盤 &gt; MA50"]] : []),
      ],
      sort: "依量比由高到低。",
    }),
    volume_a: (p) => ({
      rules: [
        ["帶量", `量比 ≥ ${p.vol_ratio_min}`],
        ["收紅K", "收盤 &gt; 開盤"],
        ["漲幅", `≥ ${pctAbs(p.chg_min, 1)}`],
        ["趨勢向上", "收盤 &gt; MA50"],
      ],
      sort: "依量比由高到低。",
    }),
    volume_b: (p) => ({
      rules: [
        ["量先價行", "OBV 創前 55 日新高", "但收盤還沒超過前 55 日最高價"],
        ["多方量能", `UDVR(50) ≥ ${p.udvr_min}`, "近 50 日上漲日量 ÷ 下跌日量"],
        ["趨勢向上", "收盤 &gt; MA50"],
      ],
      sort: "依 UDVR 由高到低。",
    }),
    meanrev: (p) => ({
      rules: [
        ["長期多頭", "收盤 &gt; MA200"],
        ["短線超跌", `RSI(2) &lt; ${p.rsi_max}`],
      ],
      sort: "依 RSI(2) 由低到高。",
      exit: "收盤 &gt; MA5 當天以收盤價出場，最多持有 10 個交易日，到期以收盤價出場（回測使用）。",
    }),
  };
  const COMMON_RULE = (p) =>
    `收盤價 ≥ ${p.min_close} 元、20 日平均成交金額 ≥ ${num(p.min_turnover_ma20 / 1e8, 2)} 億元、當天有成交；只看普通股（排除 ETF）。`;
  const pctAbs = (v, d = 0) => (v == null ? "—" : (v * 100).toFixed(d) + "%");
  const state = {
    cfg: null,
    strategy: "trend",
    market: "all",
    date: null,
    dates: [],
    overrides: {},
    rows: [],
    sort: null,
    adjusted: true,
    backtest: null,
    signalIndex: {},
  };
  let seq = 0;

  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get("s") && M.STRATEGIES.includes(h.get("s"))) state.strategy = h.get("s");
    if (["all", "twse", "tpex"].includes(h.get("m"))) state.market = h.get("m");
  }
  function writeHash() {
    history.replaceState(null, "", "#s=" + state.strategy + "&m=" + state.market);
  }

  function renderTabs() {
    $("tabs").innerHTML = M.STRATEGIES.map(
      (s) => `<button class="tab${s === state.strategy ? " active" : ""}" role="tab" aria-selected="${s === state.strategy}" data-s="${s}">${esc(state.cfg.strategies[s].label)}</button>`,
    ).join("");
  }

  function params() {
    return M.paramsFor(state.cfg, state.strategy, state.overrides);
  }

  function renderRule() {
    const p = params();
    const r = RULES[state.strategy](p);
    const foot = [["排序", r.sort], r.exit && ["出場", r.exit], ["共同前置", COMMON_RULE(p)]].filter(Boolean);
    $("rule").innerHTML =
      '<div class="rule-head">篩選邏輯<span>以下條件須同時成立</span></div><ol class="rule-grid">' +
      r.rules
        .map(([n, v, why]) => `<li class="rule"><b class="rule-name">${n}</b><span class="rule-val">${v}</span>${why ? `<span class="rule-why">${why}</span>` : ""}</li>`)
        .join("") +
      '</ol><div class="rule-foot">' +
      foot.map(([k, t]) => `<p><b>${k}</b>${t}</p>`).join("") +
      "</div>";
  }

  function fieldHtml(key, meta, value) {
    const id = "f-" + key;
    if (meta.type === "bool")
      return `<label class="check"><input type="checkbox" id="${id}" name="${key}"${value ? " checked" : ""} /> ${esc(meta.label)}</label>`;
    if (meta.type === "select")
      return `<label for="${id}">${esc(meta.label)}<select id="${id}" name="${key}">${meta.choices
        .map((c) => `<option value="${c}"${c === value ? " selected" : ""}>${c}</option>`)
        .join("")}</select></label>`;
    if (meta.type === "percent")
      return `<label for="${id}">${esc(meta.label)}（%）<input id="${id}" name="${key}" type="number" step="${meta.step * 100}" value="${+(value * 100).toFixed(4)}" data-percent="1" /></label>`;
    return `<label for="${id}">${esc(meta.label)}<input id="${id}" name="${key}" type="number" step="${meta.step}" value="${value}" /></label>`;
  }

  function renderFields() {
    const p = params();
    const metas = Object.assign({}, state.cfg.strategies[state.strategy].meta, state.cfg.common.meta);
    $("fields").innerHTML = Object.entries(metas).map(([k, m]) => fieldHtml(k, m, p[k])).join("");
  }

  function readFields() {
    const out = {};
    for (const el of $("fields").querySelectorAll("input, select")) {
      const k = el.name;
      if (el.type === "checkbox") out[k] = el.checked;
      else if (el.value === "") continue;
      else if (el.dataset.percent) out[k] = Number(el.value) / 100;
      else out[k] = Number(el.value);
    }
    return out;
  }

  function renderHead() {
    const cols = [
      ["id", "代號"],
      ["name", "名稱"],
      ["close", "收盤"],
      ["chg", "漲跌幅"],
      ...COLS[state.strategy].map(([k, t]) => [k, t]),
      ["turnover_ma20", "20 日均額（億）"],
      ["new", "新進榜"],
    ];
    if (state.market === "all") cols.splice(2, 0, ["market", "市場"]);
    $("result-head").innerHTML = cols
      .map(([k, t]) => `<th data-sort="${k}"${state.sort && state.sort.key === k ? ` data-dir="${state.sort.dir}"` : ""}>${esc(t)}</th>`)
      .join("");
  }

  function flat(r) {
    return Object.assign({ id: r.id, name: r.name, market: r.market, close: r.close, chg: r.chg, turnover_ma20: r.turnover_ma20, new: r.new ? 1 : 0, _r: r }, r.values);
  }

  function renderRows() {
    renderHead();
    let rows = state.rows.map(flat);
    if (state.sort) rows = window.UITable.sortRows(rows, state.sort.key, state.sort.dir);
    $("result-count").textContent = rows.length;
    const cols = COLS[state.strategy];
    $("result-list").innerHTML = rows
      .map((f) => {
        const r = f._r;
        const tags = (r.new ? '<span class="tag tag-new">新進榜</span>' : "") + (r.limit_locked ? '<span class="tag tag-lock" title="一字漲停：開 = 高 = 低 = 收且漲幅 ≥ 9.5%">可能無法買進</span>' : "");
        return `<tr data-id="${esc(r.id)}" data-market="${esc(r.market)}" tabindex="0">
          <td>${esc(r.id)}</td><td>${esc(r.name)}${tags}</td>
          ${state.market === "all" ? `<td>${MARKET_LABEL[r.market]}</td>` : ""}
          <td>${num(r.close)}</td><td class="${cls(r.chg)}">${pct(r.chg)}</td>
          ${cols.map(([k, , fmt]) => `<td>${fmt(r.values[k])}</td>`).join("")}
          <td>${num(r.turnover_ma20 / 1e8, 2)}</td><td>${r.new ? "✓" : ""}</td></tr>`;
      })
      .join("");
    if (rows.length) $("result-state").innerHTML = "";
    else window.UIData.renderState($("result-state"), "empty", { title: "這一天沒有符合條件的個股", hint: "可以放寬參數或換一天看看" });
  }

  async function loadDates() {
    const lists = await Promise.all(MARKETS.map((m) => API.dates(m)));
    const set = new Set();
    lists.forEach((l, i) => (state.market === "all" || state.market === MARKETS[i]) && l.forEach((d) => set.add(d)));
    state.dates = [...set].sort().reverse();
    const sel = $("date-picker");
    sel.innerHTML = state.dates.map((d) => `<option value="${d}">${d}</option>`).join("");
    sel.disabled = !state.dates.length;
    if (!state.dates.includes(state.date)) state.date = state.dates[0] || null;
    sel.value = state.date || "";
  }

  async function refresh() {
    const my = ++seq;
    renderRule();
    window.UIData.renderState($("result-state"), "loading");
    const markets = state.market === "all" ? MARKETS : [state.market];
    try {
      const res = await Promise.all(
        markets.map((m) =>
          API.screen(state.strategy, { market: m, date: state.date, overrides: state.overrides }).catch((e) => {
            if (e && e.status === 404) return { rows: [], adjusted: true, date: state.date };
            throw e;
          }),
        ),
      );
      if (my !== seq) return;
      const sort = state.cfg.strategies[state.strategy].sort;
      state.rows = res.flatMap((r, i) => r.rows.map((x) => Object.assign(x, { market: markets[i] })));
      state.rows.sort((a, b) => (sort.desc ? (b.sort ?? -Infinity) - (a.sort ?? -Infinity) : (a.sort ?? Infinity) - (b.sort ?? Infinity)));
      state.adjusted = res.every((r) => r.adjusted !== false);
      $("unadjusted").hidden = state.adjusted;
      $("asof").textContent = state.date ? "資料日期 " + state.date : "尚無指標資料";
      renderRows();
    } catch (e) {
      if (my !== seq) return;
      state.rows = [];
      renderRows();
      window.UIData.renderState($("result-state"), "error", { message: "資料載入失敗：" + (e && e.message), onRetry: refresh });
    }
  }

  // ---- 歷史績效 -------------------------------------------------------------
  function perfRow(label, s, bench) {
    if (!s || !s.n) return `<tr${bench ? ' class="bench"' : ""}><td>${label}</td><td>0</td><td colspan="5">—</td>${bench ? "<td></td>" : `<td>${s ? s.unfilled ?? 0 : 0}</td>`}</tr>`;
    return `<tr${bench ? ' class="bench"' : ""}><td>${label}</td><td>${s.n.toLocaleString()}</td><td>${pct(s.win_rate, 1).replace("+", "")}</td>
      <td class="${cls(s.mean)}">${pct(s.mean)}</td><td class="${cls(s.median)}">${pct(s.median)}</td><td class="${cls(s.worst5)}">${pct(s.worst5)}</td>
      <td class="${cls(s.excess)}">${bench ? "" : pct(s.excess)}</td><td>${bench ? "" : s.unfilled}</td></tr>`;
  }

  function renderPerf() {
    const bt = state.backtest;
    const el = $("perf");
    const sres = bt && bt.strategies && bt.strategies[state.strategy];
    if (!sres) {
      el.innerHTML = '<p class="note-box">尚未產生績效統計（每週六更新，或等指標回補完成）。</p>';
      return;
    }
    const hl = (h) => (h === "exit" ? "依出場規則" : "持有到 T+" + h);
    const rows = Object.entries(sres.horizons)
      .map(([h, s]) => perfRow(hl(h) + " 策略", s, false) + perfRow(hl(h) + " 基準", s.benchmark, true))
      .join("");
    const notes = [];
    notes.push(`期間 ${esc(bt.period.start)} ～ ${esc(bt.period.end)}；基準＝同一訊號日所有通過共同前置過濾的股票，以相同進出場方式計算的平均報酬。`);
    if (!bt.includes_delisted) notes.push("<b>未含下市股票，績效可能偏高。</b>");
    else notes.push(`資料含 ${bt.delisted_count} 檔期間內下市或停止交易的股票。`);
    if (bt.adjusted === false) notes.push("價格未還原，除權息日附近的訊號可能失真。");
    if (bt.return_basis === "adjusted_price") notes.push("報酬以還原價計算，校正除權息、減資與面額變更造成的價格跳動；非逐筆股息入帳的實際帳戶損益。");
    el.innerHTML = `<div class="table-container"><table class="perf">
      <thead><tr><th>出場</th><th>訊號數</th><th>勝率</th><th>平均報酬</th><th>中位數</th><th>最差 5%</th><th>超額（對基準）</th><th>無法成交</th></tr></thead>
      <tbody>${rows}</tbody></table></div><p class="note-box">${notes.join(" ")}</p>`;
  }

  // ---- K 線圖 --------------------------------------------------------------
  let chart = null;
  let refreshColors = null;
  window.addEventListener("site-theme-change", () => {
    if ($("detail").open && refreshColors) refreshColors();
  });
  async function showChart(id, market) {
    const dlg = $("detail");
    const row = state.rows.find((r) => r.id === id && r.market === market);
    $("detail-title").textContent = `${id}　${row ? row.name : ""}（${MARKET_LABEL[market]}）`;
    $("detail-note").textContent = "載入中…";
    dlg.showModal();
    try {
      const [bars, idx] = await Promise.all([
        window.UIData.loadJSON(window.UIData.dataUrl(`${market}/stock_history/${id}.json`)),
        state.signalIndex[market] ||
          (state.signalIndex[market] = window.UIData.loadJSON(window.UIData.dataUrl(`${market}/momentum_signal_index.json`)).catch(() => ({}))),
      ]);
      const sigDates = new Set(((idx || {})[state.strategy] || {})[id] || []);
      if (row && row.new && state.date) sigDates.add(state.date);
      const box = $("chart-box");
      refreshColors = null;
      if (chart) chart.remove();
      const c = window.ChartTheme ? window.ChartTheme.colors() : { up: "#e5484d", down: "#30a46c", tick: "#888", gridH: "#222" };
      chart = LightweightCharts.createChart(box, {
        width: box.clientWidth,
        height: box.clientHeight,
        layout: { background: { type: "solid", color: "transparent" }, textColor: c.tick },
        grid: { vertLines: { visible: false }, horzLines: { color: c.gridH } },
        rightPriceScale: { borderVisible: false },
        localization: { dateFormat: "yyyy-MM-dd" },
        timeScale: { borderVisible: false, rightOffset: 6 },
      });
      const candles = chart.addCandlestickSeries({ upColor: c.up, downColor: c.down, borderVisible: false, wickUpColor: c.up, wickDownColor: c.down });
      candles.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.25 } });
      const vol = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "" });
      vol.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      const data = bars.filter((b) => b.close > 0);
      candles.setData(data.map((b) => ({ time: b.date, open: b.open, high: b.high, low: b.low, close: b.close })));
      const have = new Set(data.map((b) => b.date));
      function paintSeries(colors) {
        vol.setData(data.map((b) => ({ time: b.date, value: b.volume, color: (b.close >= b.open ? colors.up : colors.down) + "88" })));
        candles.setMarkers(
          [...sigDates].filter((d) => have.has(d)).sort().map((d) => ({ time: d, position: "belowBar", color: colors.seriesA || "#F5B544", shape: "arrowUp", text: d === state.date ? "今日訊號" : "訊號" })),
        );
      }
      paintSeries(c);
      refreshColors = () => {
        const colors = ChartTheme.colors();
        chart.applyOptions({ layout: { textColor: colors.tick }, grid: { horzLines: { color: colors.gridH } } });
        candles.applyOptions({ upColor: colors.up, downColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down });
        paintSeries(colors);
      };
      chart.timeScale().fitContent();
      $("detail-note").textContent = `▲ 標記為「${state.cfg.strategies[state.strategy].label}」預設參數下的訊號日（由不符合轉為符合）；K 線為原始價格。訊號依收盤價計算，最早於下一交易日進場。`;
    } catch (e) {
      $("detail-note").textContent = "K 線資料載入失敗：" + (e && e.message);
    }
  }

  // ---- 事件 ----------------------------------------------------------------
  function bind() {
    $("tabs").addEventListener("click", (e) => {
      const b = e.target.closest("[data-s]");
      if (!b || b.dataset.s === state.strategy) return;
      state.strategy = b.dataset.s;
      state.overrides = {};
      state.sort = null;
      writeHash();
      renderTabs();
      renderFields();
      renderPerf();
      refresh();
    });
    let t = null;
    $("params").addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(() => {
        state.overrides = readFields();
        refresh();
      }, 250);
    });
    $("params").addEventListener("submit", (e) => e.preventDefault());
    $("reset").addEventListener("click", () => {
      state.overrides = {};
      renderFields();
      refresh();
    });
    $("market").addEventListener("change", async (e) => {
      state.market = e.target.value;
      writeHash();
      await loadDates();
      refresh();
    });
    $("date-picker").addEventListener("change", (e) => {
      state.date = e.target.value;
      refresh();
    });
    $("result-head").addEventListener("click", (e) => {
      const th = e.target.closest("[data-sort]");
      if (!th) return;
      const key = th.dataset.sort;
      state.sort = state.sort && state.sort.key === key ? { key, dir: state.sort.dir === "desc" ? "asc" : "desc" } : { key, dir: key === "id" || key === "name" ? "asc" : "desc" };
      renderRows();
    });
    const open = (e) => {
      const tr = e.target.closest("tr[data-id]");
      if (tr) showChart(tr.dataset.id, tr.dataset.market);
    };
    $("result-list").addEventListener("click", open);
    $("result-list").addEventListener("keydown", (e) => e.key === "Enter" && open(e));
    $("detail").querySelector(".dialog-head button").addEventListener("click", () => $("detail").close());
  }

  async function init() {
    readHash();
    $("market").value = state.market;
    try {
      state.cfg = await API.config();
    } catch (e) {
      window.UIData.renderState($("result-state"), "error", { message: "設定檔載入失敗" });
      return;
    }
    renderTabs();
    renderFields();
    bind();
    window.UIData.loadJSON(window.UIData.dataUrl("momentum_backtest.json"))
      .then((b) => (state.backtest = b))
      .catch(() => (state.backtest = null))
      .then(renderPerf);
    try {
      await loadDates();
    } catch (e) {
      window.UIData.renderState($("result-state"), "error", { message: "資料索引載入失敗" });
      return;
    }
    refresh();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
