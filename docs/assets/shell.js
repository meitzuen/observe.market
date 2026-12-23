(function (global) {
  "use strict";

  // At 200px, each card must fit one title line and one full subtitle line.
  const NAV = [
    {
      label: "市場",
      items: [
        { href: "./", label: "全部", desc: "上市櫃整合大盤" },
        { href: "twse", label: "上市", desc: "上市大盤與個股行情" },
        { href: "tpex", label: "上櫃", desc: "上櫃大盤與個股行情" },
        { href: "heatmap", label: "市場熱力圖", desc: "熱門題材、產業與個股量價排行" },
        { href: "breadth", label: "市場寬度", desc: "上市櫃漲跌家數與市場健康度" },
        { href: "punish", label: "處置股", desc: "最新處置股票名單" },
        { href: "econ-calendar", label: "經濟行事曆", desc: "台美股關鍵經濟數據" },
        { href: "us-bills", label: "美國法案進度", desc: "國會法案進程與對台股的風險", keywords: "美國國會 法案 MATCH 出口管制 NDAA CLARITY 生物安全法 雙重課稅 BIOSECURE" },
      ],
    },
    {
      label: "選股",
      items: [
        { href: "screener", label: "股票篩選", desc: "區間漲跌幅與成交量排行" },
        { href: "bollinger-screener", label: "布林選股", desc: "收斂、突破等五種布林訊號", keywords: "布林收斂、帶量突破、沿上軌走、縮量回踩與下軌反彈" },
        { href: "watchlist", label: "精選類股", desc: "自選股清單與即時價格" },
        { href: "holders", label: "大戶籌碼", desc: "集保千張大戶持股比例週變化", keywords: "集保 股權分散 大戶 散戶 籌碼 股東人數" },
        { href: "wantgoo", label: "玩股基本面", desc: "玩股網基本面數據排行" },
        { href: "capital", label: "股本分類", desc: "大型、中型與小型股一覽", keywords: "股本 大型股 中型股 小型股 類股" },
        { href: "industry-classification", label: "產業分類", desc: "依產業或概念查詢成分股" },
        { href: "industry-research", label: "高價股研究", desc: "高價股的業務、產品與競爭對手" },
      ],
    },
    {
      label: "技術",
      items: [
        { href: "tech-signals", label: "技術訊號", desc: "新高突破、RSI 超跌與 NR7", keywords: "RSI(2) 超跌與 NR7 突破" },
        { href: "head-shoulders", label: "頭肩型態", desc: "頭肩底與頭肩頂型態選股" },
        { href: "vcp", label: "VCP型態", desc: "股價波動收縮型態選股" },
        { href: "gap", label: "跳空缺口", desc: "開盤跳空強弱勢個股" },
        { href: "volume-candle", label: "爆量紅黑K", desc: "爆量長紅與長黑 K 線個股" },
        { href: "volatility", label: "區間波動率", desc: "日波動率、年化波動率與漲跌幅" },
      ],
    },
    {
      label: "策略",
      items: [
        { href: "backtest", label: "策略回測", desc: "策略訊號的事後報酬與回撤" },
        { href: "bollinger", label: "布林回測", desc: "布林通道區間、開口與月線回踩" },
        { href: "momentum", label: "動能策略", desc: "趨勢、突破、量能與均值回歸" },
        { href: "disposal", label: "處置策略", desc: "處置預警、觸發價與歷史表現" },
        { href: "surge", label: "飆股", desc: "連板、月漲 50%、爆量創高" },
        { href: "research", label: "策略研究", desc: "追漲停等策略的回測研究報告" },
      ],
    },
    {
      label: "權證",
      items: [
        { href: "warrant-filter", label: "權證篩選", desc: "依條件篩選權證" },
        { href: "premium-warrant", label: "精選權證", desc: "精選權證清單" },
      ],
    },
    {
      label: "當沖",
      items: [
        { href: "day-trade-calculator", label: "當沖計算機", desc: "當沖損益與成本試算" },
        { href: "xiaoge-strategy", label: "小哥策略", desc: "小哥當沖策略選股" },
      ],
    },
    {
      label: "工具",
      items: [
        { href: "bookmark", label: "常用連結", desc: "常用外部連結" },
        { href: "portfolio", label: "持股試算", desc: "持股損益試算" },
        { href: "margin-calculator", label: "融資計算機", desc: "融資融券維持率與追繳價試算" },
        { href: "gain-calculator", label: "漲跌幅計算機", desc: "連續n天漲跌後股價試算" },
        { href: "replay", label: "K 棒回放", desc: "歷史 K 棒逐根練習進出場", keywords: "K線回放 模擬交易 盲測 停損 練習 replay sim" },
        { href: "fire", label: "FIRE 退休試算", desc: "財富自由退休數字" },
        { href: "screenshot-ocr", label: "辨識工具", desc: "從截圖辨識台股代號與名稱" },
        { href: "watchlist-sync", label: "自選股工具", desc: "國泰自選股轉成富邦匯入檔" },
        { href: "feedback", label: "功能許願", desc: "告訴我們你想要的新功能", keywords: "意見回饋、建議、許願、feedback" },
        { href: "dashboard", label: "管理後台", desc: "Google 登入後使用管理功能" },
      ],
    },
  ];

  // ---- pure helpers (unit tested) -----------------------------------------

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function normalize(s) {
    return String(s == null ? "" : s).toLowerCase().replace(/\s+/g, "");
  }

  function searchPages(query, nav, limit) {
    const q = normalize(query);
    if (!q) return [];
    const out = [];
    nav.forEach((g) =>
      g.items.forEach((it) => {
        const label = normalize(it.label);
        const desc = normalize(it.desc);
        const file = normalize(it.href);
        let score = 0;
        if (label === q) score = 100;
        else if (label.startsWith(q)) score = 80;
        else if (label.includes(q)) score = 60;
        else if (file.includes(q)) score = 40;
        else if (desc.includes(q) || normalize(it.keywords).includes(q)) score = 20;
        if (score)
          out.push({ score, href: it.href, label: it.label, desc: it.desc, group: g.label });
      }),
    );
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit || 5);
  }

  // stocks: object keyed by code => { name, type }
  function searchStocks(query, stocks, limit) {
    const q = normalize(query);
    if (!q || !stocks) return [];
    const out = [];
    for (const id of Object.keys(stocks)) {
      const info = stocks[id] || {};
      const code = id.toLowerCase();
      const name = normalize(info.name);
      let score = 0;
      if (code === q) score = 100;
      else if (code.startsWith(q)) score = 80;
      else if (name.startsWith(q)) score = 70;
      else if (name.includes(q)) score = 50;
      if (score) out.push({ score, id, name: info.name || "", type: info.type });
    }
    out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return out.slice(0, limit || 8);
  }

  function latestDate(manifest) {
    let best = "";
    ["twse", "tpex"].forEach((m) => {
      const arr = manifest && manifest[m] && manifest[m].daily_price;
      if (Array.isArray(arr)) arr.forEach((d) => { if (typeof d === "string" && d > best) best = d; });
    });
    return best || null;
  }

  function isStale(latestISO, todayISO, maxDays) {
    if (!latestISO) return false;
    const ms = Date.parse(todayISO + "T00:00:00Z") - Date.parse(latestISO + "T00:00:00Z");
    return ms / 86400000 > (maxDays == null ? 3 : maxDays);
  }

  // ---- nav order (set by an admin on /dashboard) ------------------------------

  // Rewritten to a local fixture by tests/ui/serve.js.
  const NAV_ORDER_URL = "https://market.smallplum.xyz/api/mktobs/site_config/nav_order";
  const NAV_ORDER_KEY = "mktobs_nav_order";

  // Returns a reordered copy of `nav` (never `nav` itself, so callers may reorder it). `order` is
  // {groups:[{label, items:[href]}], hidden:[href]}. Only order and visibility are taken from it:
  // unknown labels/hrefs are ignored, and groups or pages it does not mention keep their default
  // relative position after the ones it does. Pages never move between groups. Pages listed in
  // `hidden` come back marked `hidden: true` (kept, so /dashboard can show them again); use
  // visibleNav() to drop them for the header and search.
  function applyNavOrder(nav, order) {
    const groups = order && Array.isArray(order.groups) ? order.groups : [];
    const hidden = new Set(order && Array.isArray(order.hidden) ? order.hidden.filter((h) => typeof h === "string") : []);
    const markHidden = (g) =>
      hidden.size && g.items.some((it) => hidden.has(it.href))
        ? Object.assign({}, g, { items: g.items.map((it) => (hidden.has(it.href) ? Object.assign({}, it, { hidden: true }) : it)) })
        : g;
    if (!groups.length) return nav.map(markHidden);
    const rank = (list, key) => {
      const m = new Map();
      list.forEach((k, i) => { if (typeof k === "string" && !m.has(k)) m.set(k, i); });
      return (x) => (m.has(key(x)) ? m.get(key(x)) : Infinity);
    };
    const byLabel = new Map(groups.filter((g) => g && typeof g.label === "string").map((g) => [g.label, g]));
    const sortStable = (arr, r) =>
      arr.map((x, i) => [x, i]).sort((a, b) => r(a[0]) - r(b[0]) || a[1] - b[1]).map((p) => p[0]);
    // Older dashboard saves included the full default group order. Upgrade
    // that sequence only, preserving custom orders, item ranks and visibility.
    const labels = groups.map((g) => g && g.label);
    const oldDefault = labels.join("|") === "市場|策略|權證|選股|工具|當沖";
    const groupRank = rank(oldDefault ? [] : labels, (g) => g.label);
    return sortStable(nav, groupRank).map((g) => {
      const o = byLabel.get(g.label);
      if (!o || !Array.isArray(o.items)) return markHidden(g);
      return markHidden(Object.assign({}, g, { items: sortStable(g.items, rank(o.items, (it) => it.href)) }));
    });
  }

  // `nav` without hidden pages, and without groups left empty by them.
  function visibleNav(nav) {
    return nav
      .map((g) => (g.items.some((it) => it.hidden) ? Object.assign({}, g, { items: g.items.filter((it) => !it.hidden) }) : g))
      .filter((g) => g.items.length);
  }

  // The order as {groups:[{label, items:[href]}], hidden:[href]}, for saving.
  function navToOrder(nav) {
    return {
      groups: nav.map((g) => ({ label: g.label, items: g.items.map((it) => it.href) })),
      hidden: nav.flatMap((g) => g.items.filter((it) => it.hidden).map((it) => it.href)),
    };
  }

  const api = { NAV, NAV_ORDER_URL, NAV_ORDER_KEY, applyNavOrder, visibleNav, navToOrder, currentNav: () => NAV, setNavOrder: function () { }, searchPages, searchStocks, latestDate, isStale, mount: function () { } };

  // ---- DOM (browser only) ---------------------------------------------------

  if (typeof document !== "undefined") {
    let overlay = null;
    let stockCache = null;
    let stockError = false;
    let selected = 0;
    let items = [];
    let opener = null;
    let navAll = NAV; // admin order applied; hidden pages still in, marked `hidden`

    function readCachedOrder() {
      try {
        const raw = localStorage.getItem(NAV_ORDER_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    }

    const loadJSON = (url) =>
      global.UIData
        ? global.UIData.loadJSON(url)
        : fetch(url).then((r) => {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.json();
        });

    function currentPage() {
      const p = location.pathname;
      const slug = p.substring(p.lastIndexOf("/") + 1).replace(/\.html$/, "");
      return slug && slug !== "index" ? slug : "./";
    }

    function todayTaipei() {
      return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" });
    }

    function headerHtml(current) {
      const nav = visibleNav(navAll);
      const groups = nav.map((g, i) => {
        const active = g.items.some((it) => it.href === current);
        return `<button class="nav-group-btn${active ? " active" : ""}" type="button" aria-expanded="false" aria-controls="mega-${i}">${esc(g.label)}</button>`;
      }).join("");
      const panels = nav.map(
        (g, i) =>
          `<div class="mega" id="mega-${i}" hidden><div class="mega-grid">${g.items
            .map(
              (it) =>
                `<a class="mega-item${it.href === current ? " active" : ""}" href="${it.href}"${it.href === current ? ' aria-current="page"' : ""}><b>${esc(it.label)}</b><span>${esc(it.desc)}</span></a>`,
            )
            .join("")}</div></div>`,
      ).join("");
      // Open the active group; if none is active, open the first so links are reachable.
      const activeIdx = Math.max(0, nav.findIndex((g) => g.items.some((it) => it.href === current)));
      const drawer = nav.map(
        (g, gi) =>
          `<details${gi === activeIdx ? " open" : ""}><summary>${esc(g.label)}</summary>${g.items
            .map((it) => `<a href="${it.href}"${it.href === current ? ' class="active"' : ""}>${esc(it.label)}</a>`)
            .join("")}</details>`,
      ).join("");
      return `<a class="skip-link" href="#main">跳到主要內容</a>
        <div class="site-header-inner">
          <a class="brand" href="./"><img src="assets/logo.png" alt="" onerror="this.remove()"><span>Market Observer</span></a>
          <nav class="site-nav" aria-label="主選單">${groups}</nav>
          <button class="search-btn" type="button" aria-label="搜尋" data-open-search><span class="search-icon" aria-hidden="true">🔍</span><span class="search-text">搜尋代號或頁面</span><kbd>⌘K</kbd></button>
          <button class="nav-toggle" type="button" aria-label="選單" aria-expanded="false" aria-controls="site-drawer">☰</button>
        </div>
        ${panels}
        <div class="drawer" id="site-drawer" hidden>${drawer}</div>`;
    }

    function closeMenus(host, returnFocus) {
      host.querySelectorAll(".nav-group-btn").forEach((b) => {
        if (b.getAttribute("aria-expanded") === "true") {
          b.setAttribute("aria-expanded", "false");
          if (returnFocus) b.focus();
        }
      });
      host.querySelectorAll(".mega").forEach((m) => { m.hidden = true; });
    }

    function bindMenus(host) {
      host.querySelectorAll(".nav-group-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const wasOpen = btn.getAttribute("aria-expanded") === "true";
          closeMenus(host, false);
          if (!wasOpen) {
            btn.setAttribute("aria-expanded", "true");
            document.getElementById(btn.getAttribute("aria-controls")).hidden = false;
          }
        });
      });
      if (host.dataset.docBound) return;
      host.dataset.docBound = "1";
      document.addEventListener("click", (e) => {
        if (!e.target.closest(".nav-group-btn") && !e.target.closest(".mega")) closeMenus(host, false);
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeMenus(host, true);
      });
    }

    function bindDrawer(host) {
      const toggle = host.querySelector(".nav-toggle");
      const drawer = host.querySelector("#site-drawer");
      toggle.addEventListener("click", () => {
        const open = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!open));
        drawer.hidden = open;
      });
      // Close the drawer if the viewport grows to desktop width while open.
      if (typeof global.matchMedia === "function" && !host.dataset.mqBound) {
        host.dataset.mqBound = "1";
        const mq = global.matchMedia("(min-width: 768px)");
        const onChange = (e) => {
          if (e.matches) {
            // Looked up again: the header may have been re-rendered since.
            const d = host.querySelector("#site-drawer");
            const t = host.querySelector(".nav-toggle");
            if (d) d.hidden = true;
            if (t) t.setAttribute("aria-expanded", "false");
          }
        };
        if (mq.addEventListener) mq.addEventListener("change", onChange);
        else if (mq.addListener) mq.addListener(onChange);
      }
    }

    // ---- search -------------------------------------------------------------

    function ensureStocks() {
      if (stockCache || stockError) return Promise.resolve();
      return loadJSON(UIData.dataUrl("stock_info.json"))
        .then((d) => { stockCache = d; })
        .catch(() => { stockError = true; });
    }

    function itemHtml(i, a, b, c) {
      return `<a class="search-item" role="option" id="sr-${i}" data-index="${i}" href="${items[i].href}" aria-selected="false"><span class="si-main">${a}</span><span class="si-sub">${b}</span><span class="si-tag">${c}</span></a>`;
    }

    function highlight() {
      overlay.querySelectorAll(".search-item").forEach((el) => {
        const on = Number(el.dataset.index) === selected;
        el.setAttribute("aria-selected", String(on));
        if (on) el.scrollIntoView({ block: "nearest" });
      });
    }

    function renderResults(q) {
      const box = overlay.querySelector("#search-results");
      items = [];
      if (!q.trim()) {
        box.innerHTML = '<div class="search-hint">輸入股票代號、名稱或頁面名稱</div>';
        return;
      }
      let html = "";
      const stocks = searchStocks(q, stockCache, 8);
      const pages = searchPages(q, visibleNav(navAll), 5);
      if (stocks.length) {
        html += '<div class="search-group">個股</div>';
        stocks.forEach((s) => {
          items.push({ href: "stock?id=" + encodeURIComponent(s.id) });
          const tag = s.type === "tpex" ? "上櫃" : s.type === "twse" ? "上市" : "";
          html += itemHtml(items.length - 1, esc(s.id), esc(s.name), tag);
        });
      }
      if (pages.length) {
        html += '<div class="search-group">頁面</div>';
        pages.forEach((p) => {
          items.push({ href: p.href });
          html += itemHtml(items.length - 1, esc(p.label), esc(p.desc), esc(p.group));
        });
      }
      if (!items.length) html = '<div class="search-hint">找不到符合的結果</div>';
      if (stockError) html += '<div class="search-hint">股票清單載入失敗，僅能搜尋頁面</div>';
      selected = 0;
      box.innerHTML = html;
      highlight();
    }

    function move(delta) {
      if (!items.length) return;
      selected = (selected + delta + items.length) % items.length;
      highlight();
    }

    function buildOverlay() {
      overlay = document.createElement("div");
      overlay.className = "search-overlay";
      overlay.hidden = true;
      overlay.innerHTML =
        '<div class="search-dialog" role="dialog" aria-modal="true" aria-label="搜尋">' +
        '<input id="search-input" type="text" autocomplete="off" placeholder="搜尋代號、股票名稱或頁面…" aria-controls="search-results">' +
        '<div id="search-results" class="search-results" role="listbox"></div></div>';
      document.body.appendChild(overlay);
      const input = overlay.querySelector("input");
      overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) closeSearch(); });
      input.addEventListener("input", () => renderResults(input.value));
      // Delegated on the overlay so Escape/Tab work even when focus has
      // dropped to a non-focusable part of the dialog.
      overlay.addEventListener("keydown", (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
        else if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
        else if (e.key === "Enter") { e.preventDefault(); if (items[selected]) location.href = items[selected].href; }
        else if (e.key === "Tab") { e.preventDefault(); input.focus(); }
      });
      // Keep focus on the input when clicking inert parts of the dialog;
      // result links must still receive their click.
      overlay.querySelector(".search-dialog").addEventListener("mousedown", (e) => {
        if (e.target === input || e.target.closest("a.search-item")) return;
        e.preventDefault();
        input.focus();
      });
    }

    function openSearch() {
      if (!overlay) buildOverlay();
      opener = document.activeElement;
      overlay.hidden = false;
      const input = overlay.querySelector("input");
      input.value = "";
      renderResults("");
      input.focus();
      ensureStocks().then(() => renderResults(input.value));
    }

    function closeSearch() {
      if (!overlay || overlay.hidden) return;
      overlay.hidden = true;
      if (opener && opener.focus) opener.focus();
    }

    function bindShortcuts() {
      document.addEventListener("keydown", (e) => {
        const t = e.target;
        const typing = t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
        if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === "k") {
          e.preventDefault();
          if (overlay && !overlay.hidden) closeSearch();
          else openSearch();
          return;
        }
        // Pages that already bind "/" to their own #stock-search keep it.
        if (e.key === "/" && !typing && !document.getElementById("stock-search")) {
          e.preventDefault();
          openSearch();
        }
      });
    }

    // ---- footer + stale banner ----------------------------------------------

    function mountFooter() {
      let footer = document.getElementById("site-footer");
      if (!footer) {
        footer = document.createElement("footer");
        footer.id = "site-footer";
        document.body.appendChild(footer);
      }
      if (footer.dataset.mounted) return;
      footer.dataset.mounted = "1";
      footer.innerHTML = `<div class="footer-inner">
          <div><span class="footer-title">Market Observer 市場觀測站</span></div>
          <div class="footer-asof">資料日期載入中…</div>
          <div class="footer-disclaimer">本站資訊僅供參考，不構成任何投資建議，投資一定有風險，請謹慎評估並自行承擔投資決策之風險。<br>資料來源：臺灣證券交易所（TWSE）、證券櫃買中心（TPEx）公開資訊。</div>
          <div>© ${new Date().getFullYear()} Market Observer · <a href="feedback">功能許願</a> · <a href="https://github.com/meitzuen/observe.market">GitHub</a></div>
        </div>`;
    }

    function setAsOf(d) {
      const el = document.querySelector(".footer-asof");
      if (el) el.textContent = d ? "資料截至 " + d : "資料日期暫時無法取得";
    }

    function showStale(d) {
      try {
        if (sessionStorage.getItem("stale-dismissed") === d) return;
      } catch (e) { /* storage blocked: show the banner anyway */ }
      const host = document.getElementById("site-header");
      if (!host || document.querySelector("[data-stale-banner]")) return;
      const el = document.createElement("div");
      el.className = "banner banner-warn";
      el.setAttribute("data-stale-banner", "");
      el.setAttribute("role", "status");
      el.innerHTML = `<span>資料最後更新於 ${esc(d)}，可能因休市或更新延遲而非最新資料。</span><button type="button" class="banner-close" aria-label="關閉">✕</button>`;
      host.insertAdjacentElement("afterend", el);
      el.querySelector("button").addEventListener("click", () => {
        el.remove();
        try { sessionStorage.setItem("stale-dismissed", d); } catch (e) { /* ignore */ }
      });
    }

    function loadManifestInfo() {
      return loadJSON(UIData.dataUrl("manifest.json"))
        .then((m) => {
          const d = latestDate(m);
          setAsOf(d);
          if (isStale(d, todayTaipei())) showStale(d);
        })
        .catch(() => setAsOf(null));
    }

    // ---- mount ------------------------------------------------------------------

    function mount() {
      const host = document.getElementById("site-header");
      if (host && !host.dataset.mounted) {
        host.dataset.mounted = "1";
        navAll = applyNavOrder(NAV, readCachedOrder());
        renderHeader(host);
        const main = document.querySelector("#main, .container, .page, main");
        if (main && !main.id) main.id = "main";
        bindShortcuts();
        refreshNavOrder();
        loadReminders();
      }
      mountFooter();
      loadManifestInfo();
    }

    function renderHeader(host) {
      host.innerHTML = headerHtml(currentPage());
      bindMenus(host);
      bindDrawer(host);
      host.querySelector("[data-open-search]").addEventListener("click", openSearch);
    }

    // Applies `order` now (re-rendering the header only if the order changed)
    // and remembers it for the next page load.
    function setNavOrder(order) {
      try {
        const has = (k) => order && Array.isArray(order[k]) && order[k].length;
        if (has("groups") || has("hidden")) {
          localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(order));
        } else {
          localStorage.removeItem(NAV_ORDER_KEY);
        }
      } catch (e) { /* storage blocked: the order still applies to this page */ }
      const next = applyNavOrder(NAV, order);
      const changed = JSON.stringify(navToOrder(next)) !== JSON.stringify(navToOrder(navAll));
      navAll = next;
      const host = document.getElementById("site-header");
      if (changed && host && host.dataset.mounted) {
        // Do not yank a menu out from under the user: wait until none is open.
        const open = host.querySelector('.nav-group-btn[aria-expanded="true"], .nav-toggle[aria-expanded="true"]');
        if (open) setTimeout(() => setNavOrder(order), 1500);
        else renderHeader(host);
      }
    }

    // The page never waits for this: the header is drawn from the cached order
    // (or the default) first, and redrawn only if the server's order differs.
    function refreshNavOrder() {
      fetch(NAV_ORDER_URL, { credentials: "omit" })
        .then((r) => (r.ok ? r.json() : null))
        .then((order) => { if (order) setNavOrder(order); })
        .catch(() => { /* offline or API down: keep the current order */ });
    }

    // Trading reminders (admin-edited) pop up at random. The dashboard loads
    // reminders.js itself for its preview, so nothing pops up while editing.
    const REMINDERS_SRC = new URL(
      "reminders.js?v=rmd1",
      (document.currentScript && document.currentScript.src) || new URL("assets/", location.href),
    ).href;
    function loadReminders() {
      if (currentPage() === "dashboard" || global.Reminders) return;
      const s = document.createElement("script");
      s.src = REMINDERS_SRC;
      s.async = true;
      s.onload = () => global.Reminders && global.Reminders.start();
      document.head.appendChild(s);
    }

    api.mount = mount;
    api.setNavOrder = setNavOrder;
    api.currentNav = () => navAll;

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
    else mount();
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Shell = api;
})(typeof window !== "undefined" ? window : globalThis);
