// Shared pieces of the market pages (index / twse / tpex): the ticker under
// the header, the big index number on the chart card and the small breadth
// gauge. Everything is built from data the page already has, plus one
// data/breadth/{market}.json fetch for the gauge.
(function (root) {
  "use strict";

  function esc(v) {
    return String(v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function indexPct(entry) {
    const chg = parseFloat(entry.changes) || 0;
    const prev = entry.index - chg;
    return prev ? (chg / prev) * 100 : 0;
  }

  // indices: [{ name, entry }] with entry {index, changes}; stocks: rows with
  // id, name, close, volume and ratio (percent change).
  function renderTicker(el, indices, stocks, limit) {
    if (!el) return;
    const items = [];
    for (const { name, entry } of indices) {
      if (!entry) continue;
      items.push({ name, price: Math.round(entry.index).toLocaleString(), pct: indexPct(entry), href: null });
    }
    const top = [...(stocks || [])]
      .filter((s) => Number(s.volume) > 0)
      .sort((a, b) => b.volume - a.volume)
      .slice(0, limit || 12);
    for (const s of top) {
      items.push({
        name: `${s.id} ${s.name}`,
        price: s.close,
        pct: Number(s.ratio) || 0,
        href: `stock?id=${encodeURIComponent(s.id)}`,
      });
    }
    if (!items.length) {
      el.hidden = true;
      return;
    }
    const one = items
      .map((it) => {
        const cls = it.pct > 0 ? "price-up" : it.pct < 0 ? "price-down" : "";
        const arrow = it.pct > 0 ? "▲" : it.pct < 0 ? "▼" : "";
        const body = `<span class="ticker-name">${esc(it.name)}</span>${esc(it.price)} <span class="${cls}">${arrow} ${Math.abs(it.pct).toFixed(2)}%</span>`;
        return `<span class="ticker-item">${it.href ? `<a href="${it.href}">${body}</a>` : body}</span>`;
      })
      .join("");
    // Two copies so the -50% scroll loops seamlessly; the copy is hidden from AT.
    el.innerHTML = `<div class="ticker-track">${one}<span aria-hidden="true" style="display:contents">${one}</span></div>`;
    el.hidden = false;
  }

  // Copies an index stat (value + change) into the hero number on the chart card.
  function syncHero(valueId, changeId) {
    const v = document.getElementById(valueId);
    const c = document.getElementById(changeId);
    const hv = document.getElementById("hero-index");
    const hc = document.getElementById("hero-change");
    if (!v || !c || !hv || !hc) return;
    hv.textContent = v.textContent;
    hc.textContent = c.textContent;
    hc.className = c.className.replace("stat-change", "hero-change");
  }

  const ZONE = {
    Strong: ["強勁", "z-good"],
    Healthy: ["健康", "z-good"],
    Neutral: ["中性", ""],
    Weakening: ["轉弱", "z-bad"],
    Critical: ["危急", "z-bad"],
  };

  async function loadBreadth(market) {
    const zoneEl = document.getElementById("breadth-zone");
    if (!zoneEl) return;
    try {
      const d = await root.UIData.loadJSON(root.UIData.dataUrl(`breadth/${market}.json`));
      const c = d.composite || {};
      const l = d.latest || {};
      const score = Number(c.composite_score);
      const z = ZONE[c.zone] || [c.zone || "—", ""];
      document.getElementById("breadth-score").textContent = isFinite(score) ? score : "--";
      const arc = document.getElementById("breadth-arc");
      const len = 2 * Math.PI * 44;
      const v = isFinite(score) ? Math.max(0, Math.min(100, score)) : 0;
      arc.setAttribute("stroke-dasharray", `${(len * v) / 100} ${len}`);
      arc.style.stroke = z[1] === "z-bad" ? "var(--up)" : z[1] === "z-good" ? "var(--down)" : "";
      zoneEl.textContent = z[0];
      zoneEl.className = "breadth-zone " + z[1];
      const parts = [];
      if (l.raw != null) parts.push(`站上 200 日均線 ${(l.raw * 100).toFixed(1)}%`);
      if (l.pink_zone) parts.push(`Pink Zone 第 ${l.pink_zone_days} 天`);
      if (d.as_of) parts.push(`資料日期 ${d.as_of}`);
      document.getElementById("breadth-detail").innerHTML = parts.map(esc).join("<br>");
    } catch (e) {
      zoneEl.textContent = "暫無資料";
      zoneEl.className = "breadth-zone";
    }
  }

  root.MarketHero = { renderTicker, syncHero, loadBreadth };
})(window);
