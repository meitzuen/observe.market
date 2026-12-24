(function (root) {
  "use strict";

  // 策略研究頁：題目清單 docs/research/index.json，每個題目的結果 docs/research/{slug}.json。
  // 結果檔是通用格式（kpis / sections[{title, note, chart, table}]），新題目不用改這支程式。

  const esc = (s) =>
    String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const bad = (v) => v == null || typeof v !== "number" || !Number.isFinite(v);

  // fmt：pct（比率 → 百分比兩位）、pct0（百分比一位）、int、num、text
  function fmtValue(v, fmt, signed) {
    if (fmt === "text" || fmt == null) return v == null ? "—" : String(v);
    if (bad(v)) return "—";
    if (fmt === "int") return Math.round(v).toLocaleString("zh-TW");
    if (fmt === "num") return v.toLocaleString("zh-TW", { maximumFractionDigits: 2 });
    const digits = fmt === "pct0" ? 1 : 2;
    const s = (v * 100).toFixed(digits) + "%";
    return signed && v > 0 ? "+" + s : s;
  }

  function signClass(v, signed) {
    if (!signed || bad(v) || v === 0) return "";
    return v > 0 ? "price-up" : "price-down";
  }

  function renderTable(table) {
    const cols = (table && table.columns) || [];
    const rows = (table && table.rows) || [];
    const head = cols
      .map((c) => `<th class="${c.fmt === "text" ? "" : "num"}">${esc(c.label)}</th>`)
      .join("");
    // 列有 group 時，同組第一列前面加一條小標題
    const groupRow = (r, i) =>
      r.group && (i === 0 || rows[i - 1].group !== r.group)
        ? `<tr class="rt-group"><th colspan="${cols.length}" scope="colgroup"><span>${esc(r.group)}</span></th></tr>`
        : "";
    const body = rows
      .map(
        (r, i) =>
          groupRow(r, i) +
          "<tr>" +
          cols
            .map((c) => {
              const v = r[c.key];
              const cls = [c.fmt === "text" ? "" : "num", signClass(v, c.signed)].filter(Boolean).join(" ");
              return `<td${cls ? ` class="${cls}"` : ""}>${esc(fmtValue(v, c.fmt, c.signed))}</td>`;
            })
            .join("") +
          "</tr>",
      )
      .join("");
    return `<div class="table-container"><table class="research-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  }

  const COLORS = ["var(--accent)", "var(--series-2)", "var(--series-3)"];

  // 座標刻度：1、2、5 的倍數，大約 count 格
  function niceStep(span, count) {
    const raw = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    return [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= raw) || mag * 10;
  }

  // 折線圖：labels 是時間（YYYY-MM），數列設 dash: true 用灰色虛線（基準或對照），tone 1～3 指定顏色。
  // 滑到某一個月會列出全部數列當月的數字。
  function renderLineChart(chart) {
    const labels = chart.labels;
    const series = chart.series;
    const vals = series.flatMap((s) => (s.values || []).filter((v) => !bad(v)));
    if (labels.length < 2 || !vals.length) return "";
    const W = 640, H = 300, padL = 62, padR = 12, padT = 12, padB = 28;
    const step = niceStep(Math.max(...vals) - Math.min(0, ...vals) || 1, 5);
    const lo = Math.floor(Math.min(0, ...vals) / step) * step;
    const hi = Math.ceil(Math.max(...vals) / step) * step;
    const x = (i) => padL + (i / (labels.length - 1)) * (W - padL - padR);
    const y = (v) => padT + ((hi - v) / (hi - lo || 1)) * (H - padT - padB);
    // 刻度用整數百分比；Math.round 後加 0 避免出現 -0
    const tick = (v) => (/^pct/.test(chart.fmt) ? Math.round(v * 100) + 0 + "%" : fmtValue(v, chart.fmt));
    let grid = "";
    for (let v = lo; v <= hi + step / 2; v += step)
      grid +=
        `<line x1="${padL}" x2="${W - padR}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="rc-grid"/>` +
        `<text x="${padL - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" class="rc-lab">${esc(tick(v))}</text>`;
    // 年份多的時候隔幾年標一次，手機字級較大也不會疊在一起
    const yearOf = (lab) => String(lab).slice(0, 4);
    const every = Math.ceil(new Set(labels.map(yearOf)).size / 8);
    labels.forEach((lab, i) => {
      const year = yearOf(lab);
      if (i > 0 && yearOf(labels[i - 1]) !== year && Number(year) % every === 0)
        grid += `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="rc-lab">${esc(year)}</text>`;
    });
    let c = 0;
    const styled = series.map((s) => ({ ...s, color: s.dash ? "var(--text-muted)" : COLORS[(s.tone ? s.tone - 1 : c++) % COLORS.length] }));
    const lines = styled
      .map((s) => {
        let pen = "M";
        const d = labels
          .map((_, i) => {
            const v = (s.values || [])[i];
            if (bad(v)) {
              pen = "M";
              return "";
            }
            const seg = `${pen}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
            pen = "L";
            return seg;
          })
          .join("");
        return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"${s.dash ? ' stroke-dasharray="5 4"' : ""}/>`;
      })
      .join("");
    const slot = (W - padL - padR) / (labels.length - 1);
    const hover = labels
      .map((lab, i) => {
        const tip = [lab, ...styled.map((s) => `${s.name}：${fmtValue((s.values || [])[i], chart.fmt)}`)].join("\n");
        const cx = x(i).toFixed(1);
        return `<g class="rc-hit"><rect x="${(x(i) - slot / 2).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${H - padT - padB}" fill="transparent"/><line x1="${cx}" x2="${cx}" y1="${padT}" y2="${H - padB}"/><title>${esc(tip)}</title></g>`;
      })
      .join("");
    const legend = styled
      .map((s) => `<span class="rc-key"><i class="rc-line${s.dash ? " dash" : ""}" style="border-color:${s.color}"></i>${esc(s.name)}</span>`)
      .join("");
    return `<div class="research-chart rc-lines"><div class="rc-legend">${legend}</div><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.name).join("、"))}">${grid}${lines}${hover}</svg></div>`;
  }

  // 橫條排名：rows [{label, value, text, note, tone}]，tone 1～3 對應主題色，沒給就用灰色（基準）
  function renderBars(chart) {
    const rows = (chart.rows || []).filter((r) => !bad(r.value));
    const max = Math.max(0, ...rows.map((r) => r.value));
    if (!max) return "";
    return `<div class="research-bars">${rows
      .map(
        (r) =>
          `<div class="rb-row"><span class="rb-label">${esc(r.label)}</span><span class="rb-track"><i style="width:${((Math.max(0, r.value) / max) * 100).toFixed(1)}%;background:${r.tone ? COLORS[(r.tone - 1) % COLORS.length] : "var(--text-muted)"}"></i></span><b>${esc(r.text == null ? fmtValue(r.value, chart.fmt) : r.text)}</b>${r.note ? `<small>${esc(r.note)}</small>` : ""}</div>`,
      )
      .join("")}</div>`;
  }

  // 直條圖（可多組數列、可有負值），純 SVG。占比類的圖設 signed: false，數字不加正號。
  function renderChart(chart) {
    if (chart && chart.type === "bars") return renderBars(chart);
    if (chart && chart.type === "line" && chart.labels && chart.series) return renderLineChart(chart);
    const labels = (chart && chart.labels) || [];
    const series = (chart && chart.series) || [];
    if (!labels.length || !series.length) return "";
    const vals = series.flatMap((s) => (s.values || []).filter((v) => !bad(v)));
    if (!vals.length) return "";
    const max = Math.max(0, ...vals);
    const min = Math.min(0, ...vals);
    const span = max - min || 1;
    const W = 640, H = 240, padL = 8, padR = 8, padT = 22, padB = 40;
    const plotH = H - padT - padB;
    const y = (v) => padT + ((max - v) / span) * plotH;
    const groupW = (W - padL - padR) / labels.length;
    const barW = Math.min(36, (groupW * 0.7) / series.length);
    let bars = "";
    labels.forEach((lab, i) => {
      const gx = padL + groupW * i + (groupW - barW * series.length) / 2;
      series.forEach((s, si) => {
        const v = (s.values || [])[i];
        if (bad(v)) return;
        const x = gx + si * barW;
        const top = Math.min(y(v), y(0));
        const h = Math.max(1, Math.abs(y(v) - y(0)));
        const ty = v >= 0 ? top - 4 : top + h + 11;
        bars +=
          `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${(barW - 2).toFixed(1)}" height="${h.toFixed(1)}" fill="${COLORS[si % COLORS.length]}" rx="2"><title>${esc(s.name)} ${esc(lab)}：${esc(fmtValue(v, chart.fmt, chart.signed !== false))}</title></rect>` +
          `<text x="${(x + barW / 2 - 1).toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" class="rc-val">${esc(fmtValue(v, chart.fmt, chart.signed !== false))}</text>`;
      });
      bars += `<text x="${(padL + groupW * i + groupW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="rc-lab">${esc(lab)}</text>`;
    });
    const zero = `<line x1="${padL}" x2="${W - padR}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="rc-zero"/>`;
    const legend = series
      .map((s, si) => `<span class="rc-key"><i style="background:${COLORS[si % COLORS.length]}"></i>${esc(s.name)}</span>`)
      .join("");
    return `<div class="research-chart"><div class="rc-legend">${legend}</div><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.name).join("、"))}">${zero}${bars}</svg></div>`;
  }

  function renderKpis(kpis) {
    if (!kpis || !kpis.length) return "";
    return (
      '<div class="research-kpis">' +
      kpis
        .map(
          (k) =>
            `<div class="stat-item"><span class="stat-label">${esc(k.label)}</span><span class="stat-value ${signClass(k.value, k.signed)}">${esc(fmtValue(k.value, k.fmt, k.signed))}</span></div>`,
        )
        .join("") +
      "</div>"
    );
  }

  // 項目可以是字串，或 {h: 粗體重點, t: 說明}
  const item = (t) => (t && typeof t === "object" ? `<b>${esc(t.h)}</b>${t.t ? `<span>${esc(t.t)}</span>` : ""}` : esc(t));
  function list(items) {
    return items && items.length ? `<ul class="research-list">${items.map((t) => `<li>${item(t)}</li>`).join("")}</ul>` : "";
  }

  // fold: true 的段落預設收合，點標題才展開
  function renderSection(s) {
    const body =
      (s.note ? `<p class="note-box">${esc(s.note)}</p>` : "") +
      (s.chart ? renderChart(s.chart) : "") +
      (s.table ? renderTable(s.table) : "");
    return s.fold
      ? `<details class="research-section research-fold"><summary>${esc(s.title)}</summary>${body}</details>`
      : `<section class="research-section"><h3>${esc(s.title)}</h3>${body}</section>`;
  }

  // meta：index.json 裡的題目（人寫的結論）；report：腳本算出來的結果檔
  function renderReport(meta, report) {
    meta = meta || {};
    report = report || {};
    const range = report.data_range || {};
    const asof = [
      range.start && range.end ? `資料期間 ${range.start} ～ ${range.end}` : "",
      range.trading_days ? `${range.trading_days} 個交易日` : "",
      range.stocks ? `${range.stocks} 檔` : "",
      report.generated_at ? `計算於 ${report.generated_at}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    let html = `<h2 class="research-title">${esc(meta.title || report.title || "")}</h2>`;
    if (asof) html += `<p class="asof">${esc(asof)}</p>`;
    const NAMES = { twse: "上市", tpex: "上櫃" };
    const unadj =
      range.adjusted === false
        ? ["部分"]
        : range.adjusted && typeof range.adjusted === "object"
          ? Object.keys(range.adjusted).filter((m) => range.adjusted[m] === false).map((m) => NAMES[m] || m)
          : [];
    if (unadj.length)
      html += `<div class="warn-box">⚠️ ${esc(unadj.join("、"))}股票的價格未做除權息還原：持有期間遇到除權息，報酬會被低估（除息當天看起來像下跌）。</div>`;
    if (report.question) html += `<p class="research-question">❓ ${esc(report.question)}</p>`;
    if (meta.conclusion && meta.conclusion.length) {
      html += `<div class="research-conclusion"><div class="rs-h">結論${meta.date ? `（${esc(meta.date)}）` : ""}</div>${list(meta.conclusion)}</div>`;
    }
    html += renderKpis(report.kpis);
    html += (report.sections || []).map(renderSection).join("");
    if (report.method && report.method.length) {
      html += `<details class="research-method"${report.foldMethod ? "" : " open"}><summary>研究方法</summary>${list(report.method)}</details>`;
    }
    return html;
  }

  function renderTopicList(topics, current) {
    return (topics || [])
      .map(
        (t) =>
          `<a class="topic-item${t.slug === current ? " active" : ""}" href="?topic=${encodeURIComponent(t.slug)}" data-slug="${esc(t.slug)}"${t.slug === current ? ' aria-current="page"' : ""}><b>${esc(t.title)}</b><span>${esc(t.date || "")}${t.summary ? " · " + esc(t.summary) : ""}</span></a>`,
      )
      .join("");
  }

  // 題目依日期新到舊；網址沒指定或指定不存在時選最新一題
  function sortTopics(topics) {
    return (topics || []).slice().sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  }

  function pickTopic(topics, slug) {
    if (!topics || !topics.length) return null;
    return topics.find((t) => t.slug === slug) || topics[0];
  }

  const api = { fmtValue, renderTable, renderChart, renderSection, renderKpis, renderReport, renderTopicList, sortTopics, pickTopic };
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  if (typeof document === "undefined" || typeof window === "undefined") return;
  root.Research = api;

  const BASE = "research/";
  const $ = (id) => document.getElementById(id);

  async function getJson(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status + " " + url);
    return res.json();
  }

  async function show(topics, slug, push) {
    const meta = pickTopic(topics, slug);
    $("topic-list").innerHTML = renderTopicList(topics, meta && meta.slug);
    const box = $("report");
    if (!meta) {
      box.innerHTML = '<p class="empty-state">目前還沒有研究題目。</p>';
      return;
    }
    if (push) history.pushState({ slug: meta.slug }, "", "?topic=" + encodeURIComponent(meta.slug));
    document.title = `${meta.title} | 策略研究 | Market Observer`;
    box.innerHTML = '<div class="loader">載入中…</div>';
    try {
      const report = await getJson(BASE + encodeURIComponent(meta.slug) + ".json");
      box.innerHTML = renderReport(meta, report);
    } catch (e) {
      box.innerHTML = `<p class="empty-state">結果檔讀取失敗（${esc(e.message)}）。</p>`;
    }
  }

  async function init() {
    let topics = [];
    try {
      topics = sortTopics((await getJson(BASE + "index.json")).topics);
    } catch (e) {
      $("report").innerHTML = `<p class="empty-state">題目清單讀取失敗（${esc(e.message)}）。</p>`;
      return;
    }
    const slug = new URLSearchParams(location.search).get("topic");
    $("topic-list").addEventListener("click", (e) => {
      const a = e.target.closest("a[data-slug]");
      if (!a) return;
      e.preventDefault();
      show(topics, a.dataset.slug, true);
    });
    window.addEventListener("popstate", () => show(topics, new URLSearchParams(location.search).get("topic"), false));
    show(topics, slug, false);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(typeof window !== "undefined" ? window : globalThis);
