// 大戶籌碼頁（docs/holders.html）：讀 data/tdcc/summary.json（集保戶股權分散表每週摘要）。
// 純函式匯出給 tests/ui/unit/holders.test.js；render 部分只在瀏覽器跑。
(function (root) {
  "use strict";

  const WINDOWS = [1, 4, 12];
  const PRESETS = {
    all: { label: "全部", test: () => true },
    accumulate: {
      label: "千張大戶連 3 週增加",
      test: (r) => r.streak >= 3,
    },
    concentrate: {
      label: "大戶增、股東人數減",
      test: (r) => r.dBig > 0 && r.dHoldersPct != null && r.dHoldersPct < 0,
    },
    quiet: {
      label: "大戶增、股價沒漲",
      test: (r) => r.dBig >= 0.5 && r.dPrice != null && r.dPrice <= 3,
    },
    distribute: {
      label: "千張大戶連 3 週減少",
      test: (r) => r.streak <= -3,
    },
  };

  function lastIndex(arr) {
    for (let i = (arr || []).length - 1; i >= 0; i--) if (arr[i] != null) return i;
    return -1;
  }

  function round(v, d) {
    if (v == null || !isFinite(v)) return null;
    const k = Math.pow(10, d);
    return Math.round(v * k) / k;
  }

  // 連續幾週增加（正）或減少（負）；持平或缺資料就停。
  function streak(arr, end) {
    let n = 0;
    let dir = 0;
    for (let i = end; i > 0; i--) {
      const a = arr[i];
      const b = arr[i - 1];
      if (a == null || b == null) break;
      const d = round(a - b, 2);
      const s = d > 0 ? 1 : d < 0 ? -1 : 0;
      if (s === 0 || (dir && s !== dir)) break;
      dir = s;
      n++;
    }
    return n * dir;
  }

  // 一檔股票在最新一週的指標；window = 與幾週前比較。
  function metrics(series, window) {
    const w = window || 1;
    const end = lastIndex(series.b1000);
    if (end < 0) return null;
    const at = (key, i) => (i >= 0 && series[key] ? series[key][i] : null);
    const diff = (key, back) => {
      const a = at(key, end);
      const b = at(key, end - back);
      return a == null || b == null ? null : round(a - b, 2);
    };
    const pctChg = (key, back) => {
      const a = at(key, end);
      const b = at(key, end - back);
      return a == null || b == null || !b ? null : round(((a - b) / b) * 100, 2);
    };
    return {
      end,
      big: at("b1000", end),
      b400: at("b400", end),
      holders: at("holders", end),
      close: at("close", end),
      d1: diff("b1000", 1),
      dBig: diff("b1000", w),
      d400: diff("b400", w),
      dHoldersPct: pctChg("holders", w),
      dPrice: pctChg("close", w),
      streak: streak(series.b1000, end),
    };
  }

  function marketOf(info, code) {
    const t = (info && info[code] && info[code].type) || "";
    return t === "twse" || t === "tpex" ? t : "";
  }

  // 表格的列：已套用市場、搜尋、條件。
  function buildRows(summary, info, opts) {
    const o = Object.assign({ market: "all", window: 1, preset: "all", query: "" }, opts || {});
    const latest = (summary.dates || []).length - 1;
    const test = (PRESETS[o.preset] || PRESETS.all).test;
    const q = String(o.query || "").trim().toLowerCase();
    const out = [];
    for (const [code, series] of Object.entries(summary.stocks || {})) {
      const m = metrics(series, o.window);
      if (!m || m.end !== latest) continue; // 最新一週沒資料（下市、暫停）不列
      const market = marketOf(info, code);
      if (o.market !== "all" && market !== o.market) continue;
      const name = (info && info[code] && info[code].name) || "";
      if (q && !code.includes(q) && !name.toLowerCase().includes(q)) continue;
      const row = Object.assign({ id: code, name, market }, m);
      if (!test(row)) continue;
      out.push(row);
    }
    return out;
  }

  function sortRows(rows, key, dir) {
    const sign = dir === "asc" ? 1 : -1;
    return rows.slice().sort((a, b) => {
      const x = a[key];
      const y = b[key];
      if (x == null && y == null) return a.id < b.id ? -1 : 1;
      if (x == null) return 1;
      if (y == null) return -1;
      if (typeof x === "string") return sign * x.localeCompare(y);
      return sign * (x - y) || (a.id < b.id ? -1 : 1);
    });
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function fmt(v, d) {
    return v == null || !isFinite(v) ? "—" : Number(v).toFixed(d == null ? 2 : d);
  }

  function signed(v, d, suffix) {
    if (v == null || !isFinite(v)) return "—";
    return (v > 0 ? "+" : "") + Number(v).toFixed(d == null ? 2 : d) + (suffix || "");
  }

  function cls(v) {
    return v > 0 ? "price-up" : v < 0 ? "price-down" : "";
  }

  // 走勢圖：千張、400 張大戶比例（左軸 %）與收盤價（右軸）。回傳 SVG 字串。
  function chartSvg(dates, series, opts) {
    const o = Object.assign({ width: 720, height: 260 }, opts || {});
    const W = o.width;
    const H = o.height;
    const pad = { l: 44, r: 52, t: 14, b: 28 };
    const n = dates.length;
    if (!n) return "";
    const x = (i) => pad.l + (n === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (n - 1));
    const vals = [].concat(series.b1000 || [], series.b400 || []).filter((v) => v != null);
    const prices = (series.close || []).filter((v) => v != null);
    const range = (arr, padFrac) => {
      if (!arr.length) return [0, 1];
      let lo = Math.min.apply(null, arr);
      let hi = Math.max.apply(null, arr);
      if (hi === lo) {
        hi += 1;
        lo -= 1;
      }
      const p = (hi - lo) * padFrac;
      return [lo - p, hi + p];
    };
    const [lo, hi] = range(vals, 0.1);
    const [plo, phi] = range(prices, 0.1);
    const y = (v) => pad.t + ((hi - v) * (H - pad.t - pad.b)) / (hi - lo);
    const py = (v) => pad.t + ((phi - v) * (H - pad.t - pad.b)) / (phi - plo);
    const path = (arr, fy) => {
      let d = "";
      let pen = false;
      (arr || []).forEach((v, i) => {
        if (v == null) {
          pen = false;
          return;
        }
        d += (pen ? "L" : "M") + x(i).toFixed(1) + " " + fy(v).toFixed(1);
        pen = true;
      });
      return d;
    };
    const ticks = 4;
    let grid = "";
    for (let k = 0; k <= ticks; k++) {
      const v = lo + ((hi - lo) * k) / ticks;
      const yy = y(v).toFixed(1);
      grid += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}" class="hd-grid"/>`;
      grid += `<text x="${pad.l - 6}" y="${yy}" class="hd-axis" text-anchor="end" dominant-baseline="middle">${v.toFixed(1)}%</text>`;
      if (prices.length) {
        const pv = plo + ((phi - plo) * k) / ticks;
        grid += `<text x="${W - pad.r + 6}" y="${y(lo + ((hi - lo) * k) / ticks).toFixed(1)}" class="hd-axis" dominant-baseline="middle">${pv.toFixed(pv >= 100 ? 0 : 1)}</text>`;
      }
    }
    const labelIdx = n <= 2 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1];
    const xl = Array.from(new Set(labelIdx))
      .map((i) => `<text x="${x(i).toFixed(1)}" y="${H - 8}" class="hd-axis" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${esc(String(dates[i]).slice(5))}</text>`)
      .join("");
    const dots = (series.b1000 || [])
      .map((v, i) => (v == null ? "" : `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.5" class="hd-dot"><title>${esc(dates[i])} 千張大戶 ${fmt(v)}%</title></circle>`))
      .join("");
    return (
      `<svg viewBox="0 0 ${W} ${H}" class="hd-svg" role="img" aria-label="大戶持股比例與股價走勢">` +
      grid +
      xl +
      `<path d="${path(series.close, py)}" class="hd-price"/>` +
      `<path d="${path(series.b400, y)}" class="hd-b400"/>` +
      `<path d="${path(series.b1000, y)}" class="hd-b1000"/>` +
      dots +
      `</svg>`
    );
  }

  const api = { WINDOWS, PRESETS, lastIndex, streak, metrics, buildRows, sortRows, chartSvg, signed, fmt };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window === "undefined" || typeof document === "undefined") return;
  root.Holders = api;

  // ── 頁面 ──────────────────────────────────────────────────────────
  const PAGE = 50;
  const state = { market: "all", window: 1, preset: "all", query: "", sort: "dBig", dir: "desc", page: 1, selected: null };
  let summary = null;
  let info = {};
  let rows = [];

  const COLS = [
    ["id", "代號", (r) => `<a class="stock-link" href="stock?id=${encodeURIComponent(r.id)}">${esc(r.id)}</a>`],
    ["name", "名稱", (r) => `<b>${esc(r.name || "—")}</b>`],
    ["big", "千張大戶", (r) => fmt(r.big) + "%"],
    ["dBig", () => `${state.window} 週變化`, (r) => `<span class="${cls(r.dBig)}">${signed(r.dBig, 2, " pp")}</span>`],
    ["streak", "連續週數", (r) => (r.streak ? `<span class="${cls(r.streak)}">${r.streak > 0 ? "增 " : "減 "}${Math.abs(r.streak)}</span>` : "—")],
    ["b400", "400 張大戶", (r) => fmt(r.b400) + "%"],
    ["holders", "股東人數", (r) => (r.holders == null ? "—" : Number(r.holders).toLocaleString())],
    ["dHoldersPct", () => `人數 ${state.window} 週`, (r) => `<span class="${cls(-r.dHoldersPct)}">${signed(r.dHoldersPct, 2, "%")}</span>`],
    ["close", "收盤", (r) => fmt(r.close, r.close >= 100 ? 1 : 2)],
    ["dPrice", () => `股價 ${state.window} 週`, (r) => `<span class="${cls(r.dPrice)}">${signed(r.dPrice, 2, "%")}</span>`],
  ];

  const $ = (id) => document.getElementById(id);

  function readUrl() {
    const p = new URLSearchParams(location.search);
    if (["all", "twse", "tpex"].includes(p.get("m"))) state.market = p.get("m");
    if (WINDOWS.includes(Number(p.get("w")))) state.window = Number(p.get("w"));
    if (PRESETS[p.get("f")]) state.preset = p.get("f");
    if (p.get("id")) state.selected = p.get("id");
  }

  function writeUrl() {
    const p = new URLSearchParams();
    if (state.market !== "all") p.set("m", state.market);
    if (state.window !== 1) p.set("w", state.window);
    if (state.preset !== "all") p.set("f", state.preset);
    if (state.selected) p.set("id", state.selected);
    const qs = p.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
  }

  function syncControls() {
    document.querySelectorAll("[data-market]").forEach((b) => {
      const on = b.dataset.market === state.market;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll("[data-window]").forEach((b) => b.classList.toggle("active", Number(b.dataset.window) === state.window));
    document.querySelectorAll("[data-preset]").forEach((b) => {
      const on = b.dataset.preset === state.preset;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function renderTable() {
    rows = sortRows(buildRows(summary, info, state), state.sort, state.dir);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    state.page = Math.min(state.page, pages);
    $("hd-count").textContent = rows.length.toLocaleString();
    $("hd-head").innerHTML = COLS.map(([key, title]) => {
      const t = typeof title === "function" ? title() : title;
      const arrow = state.sort === key ? (state.dir === "asc" ? " ▲" : " ▼") : "";
      return `<th data-sort="${key}" aria-sort="${state.sort === key ? (state.dir === "asc" ? "ascending" : "descending") : "none"}" style="cursor:pointer">${esc(t)}${arrow}</th>`;
    }).join("");
    const slice = rows.slice((state.page - 1) * PAGE, state.page * PAGE);
    $("hd-list").innerHTML = slice
      .map((r) => `<tr data-id="${esc(r.id)}" class="${r.id === state.selected ? "hd-sel" : ""}">${COLS.map(([, , f]) => `<td>${f(r)}</td>`).join("")}</tr>`)
      .join("");
    $("hd-empty").hidden = rows.length > 0;
    $("hd-page-info").textContent = `第 ${state.page} / ${pages} 頁`;
    $("hd-prev").disabled = state.page <= 1;
    $("hd-next").disabled = state.page >= pages;
  }

  function renderDetail() {
    const box = $("hd-detail");
    const series = state.selected && summary.stocks[state.selected];
    if (!series) {
      box.hidden = true;
      return;
    }
    const m = metrics(series, state.window) || {};
    const name = (info[state.selected] && info[state.selected].name) || "";
    $("hd-detail-title").textContent = `${state.selected} ${name}`;
    $("hd-detail-meta").innerHTML =
      `千張大戶 <b>${fmt(m.big)}%</b>（${state.window} 週 <span class="${cls(m.dBig)}">${signed(m.dBig, 2, " pp")}</span>）　` +
      `400 張大戶 <b>${fmt(m.b400)}%</b>　股東 <b>${m.holders == null ? "—" : Number(m.holders).toLocaleString()}</b> 人`;
    box.hidden = false;
    const w = Math.max(300, Math.round($("hd-chart").clientWidth || 720));
    $("hd-chart").innerHTML = chartSvg(summary.dates, series, { width: w, height: w < 560 ? 220 : 280 });
    $("hd-stock-link").href = "stock?id=" + encodeURIComponent(state.selected);
  }

  function render() {
    syncControls();
    renderTable();
    renderDetail();
    writeUrl();
  }

  function bind() {
    document.querySelectorAll("[data-market]").forEach((b) =>
      b.addEventListener("click", () => {
        state.market = b.dataset.market;
        state.page = 1;
        render();
      }),
    );
    document.querySelectorAll("[data-window]").forEach((b) =>
      b.addEventListener("click", () => {
        state.window = Number(b.dataset.window);
        state.page = 1;
        render();
      }),
    );
    document.querySelectorAll("[data-preset]").forEach((b) =>
      b.addEventListener("click", () => {
        state.preset = b.dataset.preset;
        state.page = 1;
        render();
      }),
    );
    $("hd-search").addEventListener("input", (e) => {
      state.query = e.target.value;
      state.page = 1;
      render();
    });
    $("hd-head").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]");
      if (!th) return;
      const key = th.dataset.sort;
      if (state.sort === key) state.dir = state.dir === "asc" ? "desc" : "asc";
      else {
        state.sort = key;
        state.dir = key === "id" || key === "name" ? "asc" : "desc";
      }
      render();
    });
    $("hd-list").addEventListener("click", (e) => {
      if (e.target.closest("a")) return;
      const tr = e.target.closest("tr[data-id]");
      if (!tr) return;
      state.selected = tr.dataset.id;
      render();
      $("hd-detail").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    $("hd-close").addEventListener("click", () => {
      state.selected = null;
      render();
    });
    $("hd-prev").addEventListener("click", () => {
      state.page--;
      render();
    });
    $("hd-next").addEventListener("click", () => {
      state.page++;
      render();
    });
  }

  async function init() {
    const st = $("hd-state");
    UIData.renderState(st, "loading");
    try {
      summary = await UIData.loadJSON(UIData.dataUrl("tdcc/summary.json"));
    } catch (e) {
      if (e && e.status === 404) {
        UIData.renderState(st, "empty", { title: "集保資料還沒產生", hint: "每週六中午會自動抓取，或手動執行 Weekly TDCC Holders。" });
      } else {
        UIData.renderState(st, "error", { message: "集保資料載入失敗", onRetry: init });
      }
      return;
    }
    info = await UIData.loadJSON(UIData.dataUrl("stock_info.json")).catch(() => ({}));
    st.innerHTML = "";
    const dates = summary.dates || [];
    $("hd-date").textContent = dates.length ? dates[dates.length - 1] : "—";
    $("hd-weeks").textContent = dates.length;
    $("hd-short").hidden = dates.length > 1;
    $("hd-body").hidden = false;
    readUrl();
    render();
  }

  bind();
  init();
})(typeof window !== "undefined" ? window : globalThis);
