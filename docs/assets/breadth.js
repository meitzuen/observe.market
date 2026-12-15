// Market breadth page (docs/breadth.html). Pure helpers are exported for the
// unit tests; render() draws the page from data/breadth/{market}.json.
(function (root) {
  "use strict";

  const MARKETS = { twse: "上市", tpex: "上櫃" };
  const INDEX_NAME = { twse: "加權指數", tpex: "櫃買指數" };

  const ZONES = {
    Strong: { label: "強勁", cls: "zone-strong" },
    Healthy: { label: "健康", cls: "zone-healthy" },
    Neutral: { label: "中性", cls: "zone-neutral" },
    Weakening: { label: "轉弱", cls: "zone-weak" },
    Critical: { label: "危急", cls: "zone-critical" },
  };

  const COMPONENTS = [
    ["breadth_level_trend", "寬度水準與趨勢"],
    ["ma_crossover", "8MA 與 200MA 交叉"],
    ["cycle_position", "高低點循環位置"],
    ["bearish_signal", "空頭訊號（Pink Zone）"],
    ["historical_percentile", "歷史百分位"],
    ["divergence", "指數與寬度背離"],
  ];

  const DIVERGENCE_ZH = [
    [/Dangerous bearish/i, "嚴重空頭背離（指數漲、寬度大跌）"],
    [/Moderate bearish/i, "空頭背離（指數漲、寬度跌）"],
    [/Strong bullish/i, "強烈多頭背離（指數跌、寬度大升）"],
    [/Moderate bullish/i, "多頭背離（指數跌、寬度升）"],
    [/Near-flat/i, "幾乎持平"],
    [/Healthy alignment/i, "同步上漲"],
    [/Consistent decline/i, "同步下跌"],
    [/Mixed/i, "方向不一"],
  ];

  function zone(name) {
    return ZONES[name] || { label: name || "—", cls: "zone-neutral" };
  }

  function pct(v, digits) {
    return v == null || !isFinite(v) ? "—" : (v * 100).toFixed(digits == null ? 1 : digits) + "%";
  }

  function num(v, digits) {
    return v == null || !isFinite(v) ? "—" : Number(v).toFixed(digits == null ? 3 : digits);
  }

  function signed(v, digits, suffix) {
    if (v == null || !isFinite(v)) return "—";
    return (v > 0 ? "+" : "") + Number(v).toFixed(digits) + (suffix || "");
  }

  function trendZh(t) {
    return t > 0 ? "上彎" : t < 0 ? "下彎" : "持平";
  }

  function divergenceZh(type) {
    if (!type) return "—";
    for (const [re, zh] of DIVERGENCE_ZH) if (re.test(type)) return zh;
    return type;
  }

  // One line of plain Chinese per component, built from its numbers. The
  // upstream English signal stays available as a tooltip.
  function componentSummary(key, c) {
    if (!c || c.data_available === false) return "資料不足，此項不列入綜合分數";
    switch (key) {
      case "breadth_level_trend":
        return `8MA ${num(c.current_8ma)}，200MA ${trendZh(c.trend)}，8MA ${c.ma8_direction === "rising" ? "上升" : "下降"}中`;
      case "ma_crossover":
        return `8MA − 200MA = ${signed(c.gap, 3)}，8MA ${c.ma8_direction === "rising" ? "上升" : "下降"}中`;
      case "cycle_position": {
        const type = c.latest_marker_type === "PEAK" ? "高點" : c.latest_marker_type === "TROUGH" ? "低點" : null;
        const when = type ? `最近${type}在 ${c.days_since_marker} 天前` : "近 120 天沒有高低點";
        return when + (c.extreme_trough ? "（8MA 低於 0.4 的極端低點）" : "");
      }
      case "bearish_signal":
        return c.in_pink_zone
          ? `Pink Zone 第 ${c.pink_zone_days} 天（200MA 下彎且 8MA 在其下）`
          : c.signal_active
            ? "空頭訊號亮起"
            : "無空頭訊號";
      case "historical_percentile":
        return `8MA 位於歷史第 ${Math.round(c.percentile_rank)} 百分位（平均高點 ${num(c.avg_peak)}、平均低點 ${num(c.avg_trough)}）`;
      case "divergence": {
        const w = c.window_60d || {};
        return `60 日：指數 ${signed(w.benchmark_pct_change, 1, "%")}、8MA ${signed(w.breadth_change, 3)}，${divergenceZh(w.divergence_type)}` +
          (c.early_warning ? "；20 日出現早期警訊" : "");
      }
      default:
        return "";
    }
  }

  // Index range [from, to) of the last `days` points; days <= 0 keeps all.
  function sliceRange(n, days) {
    if (!days || days <= 0 || days >= n) return [0, n];
    return [n - days, n];
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function scoreBar(score) {
    const v = Math.max(0, Math.min(100, Number(score) || 0));
    return `<div class="br-bar" role="img" aria-label="${v} / 100"><span style="width:${v}%"></span></div>`;
  }

  function renderHeadline(el, data) {
    const c = data.composite || {};
    const z = zone(c.zone);
    const l = data.latest || {};
    el.innerHTML = `
      <div class="br-hero">
        <div class="br-score">
          <span class="stat-label">綜合分數（0–100，越高越健康）</span>
          <span class="br-score-value">${esc(c.composite_score)}</span>
          <span class="br-zone ${z.cls}">${esc(z.label)}</span>
        </div>
        <div class="stats br-stats">
          <div class="stat-item"><span class="stat-label">寬度（站上 200 日均線）</span><span class="stat-value">${pct(l.raw)}</span><span class="stat-change">${esc(l.above)} / ${esc(l.eligible)} 檔</span></div>
          <div class="stat-item"><span class="stat-label">8MA</span><span class="stat-value">${num(l.ma8)}</span></div>
          <div class="stat-item"><span class="stat-label">200MA</span><span class="stat-value">${num(l.ma200)}</span><span class="stat-change">${trendZh(l.trend)}</span></div>
          <div class="stat-item"><span class="stat-label">Pink Zone</span><span class="stat-value">${l.pink_zone ? "是" : "否"}</span><span class="stat-change">${l.pink_zone ? `第 ${esc(l.pink_zone_days)} 天` : "200MA 下彎＋8MA 在下"}</span></div>
        </div>
      </div>
      <p class="hint">資料日期 ${esc(data.as_of)}・指數背離：${esc(divergenceZh(l.divergence_type))}${l.early_warning ? "（20 日早期警訊）" : ""}</p>`;
  }

  function renderComponents(el, data) {
    const scores = (data.composite && data.composite.component_scores) || {};
    const comps = data.components || {};
    el.innerHTML = COMPONENTS.map(([key, label]) => {
      const s = scores[key] || {};
      const c = comps[key] || {};
      const weight = Math.round((s.effective_weight != null ? s.effective_weight : s.weight || 0) * 100);
      return `
        <div class="br-comp${s.data_available === false ? " br-off" : ""}" title="${esc(c.signal)}">
          <div class="br-comp-head"><span>${esc(label)}</span><span class="br-comp-score">${esc(s.score)}</span></div>
          ${scoreBar(s.score)}
          <div class="br-comp-meta">權重 ${weight}%</div>
          <div class="br-comp-text">${esc(componentSummary(key, c))}</div>
        </div>`;
    }).join("");
  }

  const api = {
    MARKETS,
    INDEX_NAME,
    COMPONENTS,
    zone,
    pct,
    num,
    trendZh,
    divergenceZh,
    componentSummary,
    sliceRange,
    renderHeadline,
    renderComponents,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.Breadth = api;
})(typeof window !== "undefined" ? window : globalThis);
