(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const { labels, defaults, historySize, scan } = BollingerScreener;
  const { escHtml: esc, fmtPrice, fmtMoney, fmtPct, plClass } = UIFmt;
  const markets = { twse: "上市", tpex: "上櫃" };
  const form = $("filters");
  const picker = $("date-picker");
  const active = new Set();
  const cache = new Map();
  let manifest, options, rows = [], shown = [], page = 1, version = 0;
  let ready = false, admin = false;
  const concepts = new Map();

  // Keep the buttons mounted so that keyboard focus survives filtering.
  for (const [key, label] of Object.entries({ all: "全部訊號", ...labels })) {
    const button = document.createElement("button");
    button.dataset.mode = key;
    button.innerHTML = `<span>${label}</span><strong>—</strong>`;
    button.onclick = () => {
      if (key === "all") active.clear();
      else if (active.has(key)) active.delete(key);
      else active.add(key);
      render();
    };
    $("modes").append(button);
  }

  function definitions(o) {
    const width = o.widthMode === "fixed" ? `帶寬 ≤ ${o.widthLimit}%` : `帶寬排名 ≤ ${o.rankLimit}%`;
    return {
      squeeze: `${width}，中軌未下彎，收盤在中軌至上軌間且距上軌 ≤ ${o.near}%。`,
      breakout: `昨收未超過昨上軌，今收突破今上軌，帶寬擴大且量比 ≥ ${o.breakoutRatio} 倍。`,
      ride: `近 5 日至少 3 日貼近或超過上軌（容許 ${o.near}%），今日中軌和上軌都上升。`,
      pullback: `昨收高於昨中軌，今日中軌上升，最低價碰到或跌破中軌，收在中軌至上軌間且量比 ≤ ${o.pullbackRatio} 倍。`,
      rebound: "昨收跌破昨下軌，今收高於昨收並站回今日下軌或以上。",
    };
  }

  function updateFields() {
    const fixed = form.elements.widthMode.value === "fixed";
    for (const key of ["rankLimit", "widthLimit"]) {
      const field = form.elements[key];
      field.disabled = field.parentElement.hidden = (key === "rankLimit") === fixed;
    }
  }

  function resetFields() {
    for (const field of form.elements) {
      if (!field.name) continue;
      const value = defaults[field.name];
      if (field.type === "checkbox") field.checked = !!value;
      else field.value = Math.abs(value) === Infinity ? "" : value;
    }
    form.elements.maxPrice.setCustomValidity("");
    updateFields();
  }

  function readFields() {
    const o = { ...defaults };
    for (const field of form.elements) {
      if (!field.name || field.disabled || field.value === "") continue;
      o[field.name] = field.type === "checkbox" ? field.checked :
        field.type === "number" ? field.valueAsNumber : field.value;
    }
    return o;
  }

  function describe() {
    const o = options;
    const info = [`布林 ${o.period} 日 × ${o.k}`, o.widthMode === "fixed" ?
      `帶寬 ≤ ${o.widthLimit}%` : `帶寬排名 ≤ ${o.rankLimit}%`, `突破量比 ≥ ${o.breakoutRatio} 倍`];
    if (o.commonOnly) info.push("普通股");
    if (o.minAmount) info.push(`成交額 ≥ ${fmtMoney(o.minAmount)} 萬`);
    if (o.minVolume) info.push(`均量 ≥ ${o.minVolume} 張`);
    if (o.minPrice || Number.isFinite(o.maxPrice)) info.push(`股價 ${o.minPrice} ～ ${Number.isFinite(o.maxPrice) ? o.maxPrice : "不限"}`);
    if (Number.isFinite(o.minSlope)) info.push(`中軌斜率 ≥ ${o.minSlope}%`);
    if (o.aboveIndex) info.push("大盤站上月線");
    if (o.excludePunish) info.push("排除處置");
    $("summary").textContent = info.join("　·　");
    $("definitions").innerHTML = Object.entries(definitions(o))
      .map(([key, text]) => `<dt data-mode="${key}">${labels[key]}</dt><dd>${text}</dd>`).join("");
  }

  function load(path) {
    if (!cache.has(path)) {
      if (cache.size >= 280) cache.delete(cache.keys().next().value);
      const promise = UIData.loadJSON(UIData.dataUrl(path)).then((data) => {
        if (!Array.isArray(data) || (path.includes("/daily_price/") && !data.length)) {
          throw new Error("Invalid data: " + path);
        }
        return data;
      }).catch((err) => {
        cache.delete(path);
        throw err;
      });
      cache.set(path, promise);
    }
    return cache.get(path);
  }

  function selectedMarkets() {
    const market = $("market").value;
    return market === "all" ? Object.keys(markets) : [market];
  }

  function refreshDates() {
    const current = picker.value;
    const dates = [...new Set(selectedMarkets().flatMap((m) => manifest[m]?.daily_price || []))].sort().reverse();
    picker.replaceChildren(...dates.map((d) => new Option(d, d)));
    if (dates.includes(current)) picker.value = current;
    picker.disabled = !dates.length;
    calculate();
  }

  async function init() {
    $("result-state").replaceChildren();
    try {
      manifest = await UIData.loadJSON(UIData.dataUrl("manifest.json"));
      refreshDates();
    } catch {
      UIData.renderState($("result-state"), "error", { message: "日期資料載入失敗", onRetry: init });
    }
  }

  async function loadMarket(market, date, o, request, notes) {
    const dates = manifest[market]?.daily_price?.filter((d) => d <= date).sort().slice(-historySize(o.period)) || [];
    const label = markets[market];
    if (dates.at(-1) !== date) {
      notes.push(`${label}缺少所選日期，未納入。`);
      return [];
    }
    if (dates.length < Math.max(o.period + 1, 20)) {
      notes.push(`${label}僅有 ${dates.length} 日行情，至少需 ${Math.max(o.period + 1, 20)} 日。`);
      return [];
    }
    if (o.widthMode === "rank" && dates.length < o.period + 59) {
      notes.push(`${label}未滿 ${o.period + 59} 日，無法判斷相對收斂，可改選固定帶寬。`);
    }
    const priorDay = dates.at(-2);
    let previousIndex = true;
    if (o.aboveIndex) {
      const index = await load("twse/index_history.json");
      const trend = Bollinger.taiexTrend(index, date);
      if (!trend?.above) {
        notes.push(trend ? "加權指數未站上月線。" : "所選日加權指數或月線資料不足。");
        return [];
      }
      previousIndex = Bollinger.taiexTrend(index, priorDay)?.above;
    }
    const punished = o.excludePunish ? await load(`${market}/punish_history.json`) : [];
    const blocked = (day) => new Set(punished.filter((p) => p.from <= day && day <= p.to).map((p) => String(p.id)));
    const todayBlocked = blocked(date), priorBlocked = blocked(priorDay);
    // Limit simultaneous downloads, reuse overlapping dates and abandon superseded queries.
    const snapshots = [];
    for (let i = 0; i < dates.length; i += 10) {
      if (request !== version) return [];
      $("notes").textContent = `讀取${label}行情　${i} / ${dates.length} 日`;
      snapshots.push(...await Promise.all(dates.slice(i, i + 10).map(async (d) => {
        const data = await load(`${market}/daily_price/${d}.json`);
        return { date: d, rows: data };
      })));
    }
    if (request !== version) return [];
    return scan(snapshots, o).filter((r) => !todayBlocked.has(r.id)).map((r) => {
      if (!previousIndex || priorBlocked.has(r.id)) {
        r.previous = [];
        r.added = previousIndex === false || priorBlocked.has(r.id) ? r.modes : [];
      }
      return { ...r, market };
    });
  }

  async function calculate() {
    if (!manifest) return;
    const request = ++version;
    const date = picker.value;
    $("older").disabled = picker.selectedIndex < 0 || picker.selectedIndex >= picker.options.length - 1;
    $("newer").disabled = picker.selectedIndex <= 0;
    ready = false;
    rows = [];
    render();
    describe();
    $("notes").textContent = "";
    UIData.renderState($("result-state"), "loading");
    const notes = [];
    const found = [];
    let current;
    try {
      for (current of selectedMarkets()) {
        found.push(...await loadMarket(current, date, options, request, notes));
        if (request !== version) return;
      }
    } catch {
      if (request !== version) return;
      $("notes").textContent = "";
      UIData.renderState($("result-state"), "error", {
        message: `${markets[current]}所需資料載入失敗，暫不顯示不完整的結果。`, onRetry: calculate,
      });
      return;
    }
    rows = found;
    $("notes").textContent = [...new Set(notes)].join(" ");
    ready = true;
    render();
  }

  function chart(points, large = false) {
    const w = large ? 580 : 132, h = large ? 200 : 44;
    const min = Math.min(...points.map((p) => Math.min(p.lower, p.close)));
    const max = Math.max(...points.map((p) => Math.max(p.upper, p.close)));
    const x = (i) => (3 + i * (w - 6) / (points.length - 1)).toFixed(1);
    const y = (v) => (3 + (max - v) * (h - 6) / (max - min || 1)).toFixed(1);
    const line = (key) => points.map((p, i) => x(i) + "," + y(p[key]));
    const upper = line("upper"), lower = line("lower");
    return `<svg class="bands" viewBox="0 0 ${w} ${h}" aria-hidden="true">
      <polygon points="${upper.join(" ")} ${lower.slice().reverse().join(" ")}" />
      <polyline points="${upper.join(" ")}" /><polyline points="${lower.join(" ")}" />
      <polyline class="middle" points="${line("mid").join(" ")}" />
      <polyline class="close" points="${line("close").join(" ")}" />
      <circle cx="${w - 3}" cy="${y(points.at(-1).close)}" r="2.5" />
    </svg>`;
  }

  function signals(r) {
    const tags = r.modes.map((key) => {
      const label = key === "breakout" && r.afterSqueeze ? "收斂後突破" : labels[key];
      return `<span data-mode="${key}">${label}${r.added.includes(key) ? " · 新" : ""}</span>`;
    });
    const previous = r.previous.map((key) => labels[key]).join("、");
    return `<div class="signals">${tags.join("")}</div>${previous ? `<small>前日　${previous}</small>` : ""}`;
  }

  function render(next = 1) {
    if (ready) $("result-state").replaceChildren();
    const q = $("query").value.trim().toLowerCase();
    const candidates = rows.filter((r) => {
      if ($("after-only").checked && !r.afterSqueeze) return false;
      return !q || [r.id, r.name, ...(concepts.get(r.id) || [])].some((v) => v.toLowerCase().includes(q));
    });
    const modesOf = (r) => $("new-only").checked ? r.added : r.modes;
    for (const btn of $("modes").children) {
      const mode = btn.dataset.mode;
      const all = mode === "all";
      btn.setAttribute("aria-pressed", all ? !active.size : active.has(mode));
      const count = candidates.filter((r) => all ? modesOf(r).length : modesOf(r).includes(mode)).length;
      btn.querySelector("strong").textContent = ready ? count : "—";
    }
    $("results").hidden = true;
    $("result-list").replaceChildren();
    $("result-count").textContent = "0";
    if (!ready) return;
    const matched = candidates.filter((r) => modesOf(r).some((key) => !active.size || active.has(key)));
    if (!matched.length) {
      UIData.renderState($("result-state"), "empty", {
        title: "沒有符合條件的股票", hint: "試著切換日期、選取全部訊號或放寬篩選條件。",
      });
      return;
    }
    const key = $("sort").value;
    const sorted = key === "priority"
      ? matched.sort((a, b) => b.afterSqueeze - a.afterSqueeze || b.ratio - a.ratio)
      : UITable.sortRows(matched, key, ["id", "bandwidth", "rank"].includes(key) ? "asc" : "desc");
    const pg = UITable.paginate(sorted, next, 30);
    page = pg.page;
    shown = pg.rows;
    $("results").hidden = false;
    $("result-count").textContent = pg.total;
    $("pagination").hidden = pg.pages === 1;
    $("prev-page").disabled = page === 1;
    $("next-page").disabled = page === pg.pages;
    $("page-info").textContent = `${page} / ${pg.pages}`;
    $("result-list").innerHTML = shown.map((r, i) => {
      const groups = concepts.get(r.id) || [];
      const more = groups.length > 1 ? ` +${groups.length - 1}` : "";
      return `<tr>
        <td class="stock"><a class="stock-link" href="stock?id=${encodeURIComponent(r.id)}">${esc(r.name)}</a>
          <small>${esc(r.id)}　${markets[r.market]}</small>
          ${admin ? `<button class="add" data-add="${i}">＋ 自選股</button>` : ""}</td>
        <td class="price">${fmtPrice(r.close)}<small class="${plClass(r.change)}">${fmtPct(r.change)}</small></td>
        <td class="signal-cell">${signals(r)}</td>
        <td class="spark"><button data-detail="${i}" aria-label="查看 ${UIFmt.escAttr(esc(r.id))} 走勢與入選原因">${chart(r.chart)}</button></td>
        <td class="width">${r.bandwidth.toFixed(2)}%<small>排名 ${r.rank == null ? "—" : r.rank.toFixed(1) + "%"}</small></td>
        <td class="ratio">${r.ratio.toFixed(2)} 倍</td>
        <td class="slope ${plClass(r.midSlope)}">${fmtPct(r.midSlope)}</td>
        <td class="concept">${groups.length ? `<button data-detail="${i}">${esc(groups[0])}${more}</button>` : "—"}</td>
      </tr>`;
    }).join("");
  }

  function showDetail(r) {
    const def = definitions(options);
    const prior = r.chart.at(-2);
    const widthBefore = (prior.upper - prior.lower) / prior.mid * 100;
    const squeeze = r.lastSqueeze;
    const widthText = (day) => options.widthMode === "fixed" ? `帶寬 ${day.bandwidth.toFixed(2)}%` :
      `帶寬 ${day.bandwidth.toFixed(2)}%，排名 ${day.rank.toFixed(1)}%`;
    if (r.signals.squeeze) {
      def.squeeze = `${widthText(r)}，收盤距上軌 ${((1 - r.close / r.upper) * 100).toFixed(2)}%，中軌未下彎。`;
    }
    if (r.signals.breakout) {
      def.breakout = `昨收 ${fmtPrice(prior.close)} 未超過昨上軌 ${fmtPrice(prior.upper)}，今收突破上軌。帶寬從 ${widthBefore.toFixed(2)}% 擴大至 ${r.bandwidth.toFixed(2)}%，量比 ${r.ratio.toFixed(2)} 倍。`;
    }
    if (r.signals.ride) def.ride = `近 5 日有 ${r.hits} 日貼近或超過上軌，今日中軌與上軌同步上升。`;
    if (r.signals.rebound) def.rebound = `昨收 ${fmtPrice(prior.close)} 跌破昨下軌 ${fmtPrice(prior.lower)}，今日上漲並收回下軌。`;
    const items = [
      ["收盤", fmtPrice(r.close)], ["上軌", fmtPrice(r.upper)], ["中軌", fmtPrice(r.mid)], ["下軌", fmtPrice(r.lower)],
      ["量比", r.ratio.toFixed(2) + " 倍"], ["20 日均量", fmtMoney(r.avgVol) + " 張"],
      ["估計成交額", fmtMoney(r.amount) + " 萬"], ["中軌斜率", fmtPct(r.midSlope)],
    ];
    $("detail-title").textContent = `${r.id}　${r.name}`;
    $("detail-body").innerHTML = `
      ${signals(r)}
      <div class="chart-info"><div class="range">${esc(r.chart[0].date)} ～ ${esc(r.chart.at(-1).date)}　共 ${r.chart.length} 日</div>
        <span>收盤</span><span>中軌</span><span>上下軌</span></div>
      ${chart(r.chart, true)}
      <div class="metrics">${items.map(([k, v]) => `<div><small>${k}</small>${v}</div>`).join("")}</div>
      <ul>${r.modes.map((k) => `<li>${labels[k]}　${def[k]}</li>`).join("")}
        ${squeeze ? `<li>突破前最近一次收斂在 ${esc(squeeze.date)}，${widthText(squeeze)}。</li>` : ""}</ul>
      <div class="groups">${(concepts.get(r.id) || []).map((g) => `<span class="tag">${esc(g)}</span>`).join("")}</div>
      <a href="stock?id=${encodeURIComponent(r.id)}">查看個股 →</a>`;
    $("detail").showModal();
  }

  let listRequest = 0;
  async function watchlist(r) {
    const request = ++listRequest;
    const url = UIAuth.API_BASE + "/api/mktobs/watchlist";
    const lists = $("lists");
    $("picker-title").textContent = `加入自選股　${r.id} ${r.name}`;
    lists.textContent = "載入中…";
    $("picker").showModal();
    try {
      const data = await UIData.loadJSON(url + "?sort_by=order&order=asc");
      if (request !== listRequest) return;
      lists.replaceChildren();
      if (!data.length) lists.innerHTML = '<a href="watchlist">前往建立自選股清單 →</a>';
      for (const list of data) {
        const btn = document.createElement("button");
        btn.className = "btn";
        btn.disabled = list.items?.some((item) => item.stock_id === r.id) || false;
        btn.textContent = list.name + (btn.disabled ? "　✓ 已在清單中" : "");
        btn.onclick = async () => {
          btn.disabled = true;
          btn.textContent = "加入中…";
          try {
            const res = await UIAuth.apiFetch(url + "/" + encodeURIComponent(list.name) + "/items", {
              method: "PATCH", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ stock_id: r.id, note: "", is_top: false }),
            });
            if (!res.ok) throw new Error();
            btn.textContent = list.name + "　✓ 已加入";
          } catch {
            btn.textContent = list.name + "　加入失敗，重試";
            btn.disabled = false;
          }
        };
        lists.append(btn);
      }
    } catch {
      if (request === listRequest) lists.textContent = "自選股清單載入失敗，請稍後再試。";
    }
  }

  $("result-list").onclick = (event) => {
    const btn = event.target.closest("button");
    if (!btn) return;
    if (btn.hasAttribute("data-add")) watchlist(shown[btn.dataset.add]);
    else showDetail(shown[btn.dataset.detail]);
  };
  for (const dialog of document.querySelectorAll("main ~ dialog")) {
    dialog.querySelector(".dialog-head button").onclick = () => dialog.close();
  }
  $("help").onclick = () => $("rules").showModal();
  $("prev-page").onclick = () => render(page - 1);
  $("next-page").onclick = () => render(page + 1);
  for (const key of ["sort", "query", "new-only", "after-only"]) $(key).oninput = () => render();
  $("market").onchange = () => { if (manifest) refreshDates(); };
  picker.onchange = calculate;
  $("older").onclick = () => { picker.selectedIndex++; calculate(); };
  $("newer").onclick = () => { picker.selectedIndex--; calculate(); };
  $("filters-toggle").onclick = () => {
    form.hidden = !form.hidden;
    $("filters-toggle").setAttribute("aria-expanded", !form.hidden);
  };
  form.elements.widthMode.onchange = updateFields;
  form.oninput = () => form.elements.maxPrice.setCustomValidity("");
  form.onsubmit = (e) => {
    e.preventDefault();
    const next = readFields();
    if (next.minPrice > next.maxPrice) {
      form.elements.maxPrice.setCustomValidity("最高股價不能低於最低股價");
      form.reportValidity();
      return;
    }
    options = next;
    calculate();
  };
  $("reset").onclick = () => {
    resetFields();
    form.requestSubmit();
  };
  resetFields();
  options = readFields();
  describe();
  render();
  init();
  UIAuth.isAdmin().then((value) => {
    admin = value;
    if (ready && admin) render(page);
  });
  load("concept/stock_concepts.json").then((groups) => {
    for (const g of groups) {
      for (const item of g.items || []) {
        const id = String(item.stock_id);
        if (!concepts.has(id)) concepts.set(id, []);
        concepts.get(id).push(g.name);
      }
    }
    if (ready) render(page);
  }).catch(() => {
    $("query").placeholder = "搜尋代號或名稱（分類暫缺）";
  });
})();
