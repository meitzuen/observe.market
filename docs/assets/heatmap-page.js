(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const { fmtPct, fmtPrice, plClass, escHtml: esc, escAttr } = UIFmt;
  const H = Heatmap;
  const R = Rotation;
  const json = (path) => UIData.loadJSON(UIData.dataUrl(path));
  const params = new URLSearchParams(location.search);
  const pages = ["sectors", "themes", "stocks", "rotation"];
  let view = pages.includes(params.get("view")) ? params.get("view") : "sectors";
  let period = [5, 20].includes(+params.get("days")) ? +params.get("days") : 1;
  let mode = params.get("mode") === "list" ? "list" : "map";
  let equal = params.get("size") === "equal";
  let group = params.get("group") || "";
  let layer = params.get("layer") === "industry" ? "industry" : "concept";
  let rotSort = params.get("rsort") || "week", rotDesc = params.get("rdir") !== "asc";
  let returnView = "", rotation = null;
  const rotations = new Map();
  let filter = "", previousQuery = "", previousMode = mode, previousSort = "amount";
  let manifest, info, concepts, stocks, groups, request = 0;
  let hasSectors = false;
  let rows = [], limit = 24;
  const cache = new Map();
  const isTheme = () => view === "themes" && !group;
  const isStock = () => view === "stocks" || !!group;
  const isRotation = () => view === "rotation" && !group;
  const normalized = (s) => s.toLowerCase().replace(/\s+/g, "").replaceAll("臺", "台");
  const signed = (value) => `<span class="${plClass(value)}">${fmtPct(value)}</span>`;
  const amount = (n) => n < 1e8
    ? (n / 1e4).toLocaleString("zh-TW", { maximumFractionDigits: 1 }) + " 萬"
    : (n / 1e8).toLocaleString("zh-TW", { maximumFractionDigits: 1 }) + " 億";
  const label = (r) => r.id ? r.id + " " + r.name : r.name;

  function selectDates(date) {
    const days = H.datesFor(manifest, $("market").value);
    $("date").replaceChildren(...days.map((d) => new Option(d, d)));
    if (days.includes(date)) $("date").value = date;
  }

  function sync() {
    const settings = { view, date: $("date").value, market: $("market").value };
    if (group) settings.group = group;
    if (view === "rotation" || returnView) {
      if (layer !== "concept") settings.layer = layer;
      if (rotSort !== "week") settings.rsort = rotSort;
      if (!rotDesc) settings.rdir = "asc";
    }
    if (period !== 1) settings.days = period;
    if (mode !== "map") settings.mode = mode;
    if (equal) settings.size = "equal";
    if ($("query").value) settings.q = $("query").value;
    if ($("sort").value !== "amount") settings.sort = $("sort").value;
    if (filter && isTheme()) settings.status = filter;
    if ($("minimum").value !== "1") settings.min = $("minimum").value;
    history.replaceState(null, "", "?" + new URLSearchParams(settings));
  }

  function controls() {
    for (const [id, field, value] of [["views", "view", returnView || view], ["period", "days", period], ["display", "mode", mode], ["layer", "layer", layer]]) {
      for (const button of $(id).children) {
        button.setAttribute("aria-pressed", button.dataset[field] === String(value));
      }
    }
    $("query").placeholder = isRotation() ? "搜尋族群名稱" : isStock() ? "搜尋股票名稱或代號" :
      "搜尋" + (isTheme() ? "題材" : "產業") + "、股票名稱或代號";
    $("group-name").textContent = group;
    $("back").hidden = $("group-name").hidden = !group;
    $("period").hidden = $("display").hidden = isTheme() || isRotation();
    $("minimum").hidden = $("filters").hidden = !isTheme();
    $("layer").hidden = !isRotation();
    $("sort").hidden = $("date").hidden = isRotation();
    for (const option of $("sort").options) {
      option.hidden = ["flow", "five", "twenty"].includes(option.value) && !isTheme();
      if (option.value === "pct") option.textContent = isTheme() ? "中位漲幅" : "漲幅優先";
    }
    if (!$("sort").value || $("sort").selectedOptions[0].hidden) $("sort").value = "amount";
  }

  function day(market, date) {
    const key = market + "/daily_price/" + date + ".json";
    if (!cache.has(key)) {
      if (cache.size >= 32) cache.delete(cache.keys().next().value);
      cache.set(key, json(key).catch((err) => {
        cache.delete(key);
        throw err;
      }));
    }
    return cache.get(key);
  }

  function rotationFor(market) {
    if (!rotations.has(market)) {
      rotations.set(market, json("rotation/" + market + ".json").catch((err) => {
        rotations.delete(market);
        throw err;
      }));
    }
    return rotations.get(market);
  }

  async function loadRotation(token) {
    try {
      const data = await rotationFor($("market").value);
      if (token !== request) return;
      rotation = data;
      $("notice").textContent = data.events?.[data.asOf]
        ? data.asOf + " 為" + data.events[data.asOf] + "，當日量能可能含被動資金，比重變化僅供參考。" : "";
      controls();
      $("results").hidden = false;
      render();
    } catch {
      if (token !== request) return;
      UIData.renderState($("notice"), "error", { message: "資金輪動資料尚未產生或載入失敗，請稍後再試。", onRetry: load });
    }
  }

  async function load() {
    const token = ++request;
    controls();
    $("results").hidden = true;
    UIData.renderState($("notice"), "loading");
    try {
      if (isRotation()) return loadRotation(token);
      const market = $("market").value;
      const markets = market === "all" ? ["twse", "tpex"] : [market];
      const dates = Array.from($("date").options, (o) => o.value).slice($("date").selectedIndex);
      if (!dates.length) {
        UIData.renderState($("notice"), "empty", { title: "此市場沒有可用交易日" });
        return;
      }
      if (view === "sectors" && !hasSectors) {
        view = "stocks";
        group = "";
      }
      const offsets = isTheme() ? [0, 1, 2, 3, 4, 5, 20] : period === 1 ? [0] : [0, period];
      const snapshots = {};
      const unavailable = [];
      const fetchDays = offsets.filter((n) => dates[n]).map(async (n) => {
        try {
          const data = await Promise.all(markets.map((m) => day(m, dates[n])));
          snapshots[n] = H.snapshot(data.flat(), info);
        } catch (error) {
          if (n === 0) throw error;
          unavailable.push(dates[n]);
        }
      });
      if (view === "themes" && !concepts) {
        fetchDays.push(json("concept/stock_concepts.json").then((data) => { concepts = data; }));
      }
      // Rotation columns are optional: only shown when they are for this date.
      fetchDays.push(rotationFor(market).then((data) => { rotation = data; }, () => { rotation = null; }));
      await Promise.all(fetchDays);
      if (token !== request) return;
      stocks = H.measure(snapshots[0], snapshots, isTheme() ? 1 : period);
      groups = view === "themes" ? H.themes(stocks, concepts) : H.sectors(stocks);
      $("notice").textContent = "";
      if (unavailable.length) {
        $("notice").textContent = "缺少 " + unavailable.sort().join("、") + " 行情，受影響的比較值以 — 顯示。";
        const retry = document.createElement("button");
        retry.className = "chip";
        retry.textContent = "重試";
        retry.onclick = load;
        $("notice").append(retry);
      } else if (!hasSectors) {
        $("views").querySelector("[data-view=sectors]").disabled = true;
        $("notice").textContent = "產業分類尚未更新，仍可查看個股熱力圖及熱門題材。";
      } else if (!isTheme() && period > 1 && !dates[period]) {
        $("notice").textContent = "歷史行情不足，請改選較近的日期或縮短漲跌區間。";
      }
      controls();
      $("results").hidden = false;
      render();
    } catch (error) {
      if (token !== request) return;
      UIData.renderState($("notice"), "error", {
        message: "行情或分類載入失敗，請重試或切換交易日。", onRetry: load,
      });
    }
  }

  const pp = (v) => v == null ? "—" : `<span class="${plClass(v)}">${v > 0 ? "+" : ""}${v.toFixed(2)}pp</span>`;
  const quadTone = { 領先: "pill-up", 改善: "improving", 轉弱: "weakening", 落後: "pill-down" };
  const quad = (q) => q ? `<span class="pill ${quadTone[q]}">${q}</span>` : "—";
  function rotRow(r, kind) {
    if (!rotation || rotation.asOf !== $("date").value) return null;
    return (rotation.layers[kind] || []).find((x) => x.name === r.name) || null;
  }

  function breadth(r) {
    if (!r.count) return "";
    return `<span class="breadth" aria-hidden="true"><i style="width:${100 * r.up / r.count}%"></i><i style="width:${100 * r.down / r.count}%"></i></span>`;
  }

  function marketSummary() {
    const summary = H.summarize("", isStock() ? rows : stocks);
    const { up, flat, down, count } = summary;
    return `<span>${isStock() ? "符合" : $("market").selectedOptions[0].text} <b>${summary.members.length.toLocaleString()}</b> 檔</span>
      <span>估算成交額 <b>${amount(summary.amount)}</b></span>
      <div class="distribution"><span class="price-up">漲 ${up}</span>${breadth(summary)}
      <span>平 ${flat}</span><span class="price-down">跌 ${down}</span>
      ${count < summary.members.length ? `<span>缺 ${summary.members.length - count}</span>` : ""}</div>`;
  }

  function themeCard(r, index) {
    const tone = { 升溫: "pill-up", 降溫: "pill-down", 分化: "split" }[r.status] || "";
    const rot = rotRow(r, "concept");
    return `<button class="theme-card" data-open="${index}">
      <span class="theme-title"><strong>${esc(r.name)}</strong><span class="pill ${tone}">${r.status}</span></span>
      <span class="theme-line"><span>${r.members.length} 檔 · 估 ${amount(r.amount)}</span><span>中位 ${signed(r.median)}</span></span>
      ${breadth(r)}
      <span class="theme-line"><span class="price-up">上漲 ${r.up}</span>平盤 ${r.flat}<span class="price-down">下跌 ${r.down}</span></span>
      <span class="metrics"><span>成交額較前 5 日${signed(r.flow)}</span><span>近 5 日${signed(r.five)}</span><span>近 20 日${signed(r.twenty)}</span></span>
      ${rot ? `<span class="metrics"><span>比重較 20 日${pp(rot.shareDiff)}</span><span>RRG ${quad(rot.quadrant)}</span></span>` : ""}
    </button>`;
  }

  function themeBoard(matches) {
    $("filters").innerHTML = ["", "升溫", "分化", "持平", "降溫", "資料不足"].map((s) => {
      const count = matches.filter((r) => !s || s === r.status).length;
      return `<button class="chip${s === filter ? " active" : ""}" aria-pressed="${s === filter}" data-status="${s}">${s || "全部"} ${count}</button>`;
    }).join("") + '<span>同一檔股票可屬於多個題材</span>';
  }

  function target(r, index, content, cls, extra = "") {
    const tag = r.id ? "a" : "button";
    const action = r.id ? `href="stock?id=${r.id}"` : `data-open="${index}"`;
    const title = escAttr(esc(`${label(r)}　${fmtPct(r.pct)}　估 ${amount(r.amount)}`));
    return `<${tag} class="${cls}" ${action} title="${title}" aria-label="${title}" ${extra}>${content}</${tag}>`;
  }

  function table() {
    const stock = isStock();
    return `<div class="table-container sticky"><table>
      <thead><tr><th>${stock ? "股票" : "產業"}</th><th>${period} 日漲跌</th><th>估算成交額</th>
      ${stock ? "<th>收盤價</th><th>產業</th>" : "<th>檔數</th><th>漲 / 平 / 跌</th><th>中位漲跌</th><th>比重較 20 日</th><th>RRG</th>"}</tr></thead>
      <tbody>${rows.map((r, i) => {
        const rot = stock ? null : rotRow(r, "industry");
        return `<tr><td>${target(r, i, esc(label(r)), "item-link")}</td>
        <td>${signed(r.pct)}</td><td>${amount(r.amount)}</td>
        ${stock ? `<td>${fmtPrice(r.close)}</td><td>${esc(r.sector)}</td>` :
          `<td>${r.members.length}</td><td>${r.up} / ${r.flat} / ${r.down}</td><td>${signed(r.median)}</td>
          <td>${pp(rot?.shareDiff)}</td><td>${quad(rot?.quadrant)}</td>`}
      </tr>`;
      }).join("")}</tbody></table></div>`;
  }

  // Map and legend share the same scale. Darken even bright custom colors
  // so the white labels remain legible, including on a light page.
  const palette = ["#08734f", "#11614c", "#175043", "#203f3c", "#303c52", "#573040", "#803345", "#a53547", "#c83043"]
    .map((fallback, i) => {
      if (i === 4) return fallback;
      const direction = i < 4 ? "down" : "up";
      const weight = Math.abs(i - 4) * 10;
      return `var(--heat-${direction}-${weight}, ${fallback})`;
    });
  function color(pct) {
    if (pct == null) return "#202939";
    const n = Math.abs(pct);
    return palette[4 + Math.sign(pct) * (n >= 5 ? 4 : n >= 3 ? 3 : n >= 1 ? 2 : 1)];
  }

  function drawMap() {
    const el = $("treemap");
    if (!el || !el.clientWidth) return;
    const top = rows.slice(0, 50);
    if (equal) {
      el.innerHTML = top.map((r, i) => target(r, i,
        `<strong>${esc(r.name)}</strong><b>${fmtPct(r.pct)}</b>`, "tile",
        `style="background:${color(r.pct)}"`)).join("");
      return;
    }
    const tiles = H.tiles(H.rank(top, "amount"), el.clientWidth, el.clientHeight);
    el.innerHTML = tiles.map(({ row: r, x, y, w, h }) => {
      if (w < 4 || h < 4) return "";
      const size = Math.min(24, Math.floor((w - 6) / Math.max(4.5, r.name.length)), Math.floor(h / 3.8));
      const sub = w >= 120 && h >= 93;
      const text = size >= 11 ? `<strong>${esc(r.name)}</strong><b>${fmtPct(r.pct)}</b>
        ${sub ? `<small>${r.id ? r.id : r.members.length + " 檔"} · ${amount(r.amount)}</small>` : ""}` :
        w >= 48 && h >= 20 ? `<b>${fmtPct(r.pct)}</b>` : "";
      return target(r, rows.indexOf(r), text, "tile",
        `style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${color(r.pct)};font-size:${Math.max(11, size)}px"`);
    }).join("");
  }
  const observer = new ResizeObserver(drawMap);

  function board() {
    const stock = isStock();
    const legend = palette.map((bg) => `<i style="background:${bg}"></i>`).join("");
    return `<div class="map-panel">
      <div class="map-caption"><span>${rows.length > 50 ? "排行前 50 檔 · " : ""}${equal ? "等大顯示" : "面積依估算成交額"} · ${stock ? "點選看個股" : "點選看成分股"}</span>
        <button class="chip" id="size-toggle">${equal ? "依金額縮放" : "等大顯示"}</button>
        <span class="legend">−5% ${legend} +5%</span>
      </div>
      <div id="treemap" class="${equal ? "equal" : ""}"></div>
    </div>
    <section class="ranking">
      <h2>${stock ? "個股" : "產業"}排行 <span class="badge">${rows.length}</span><small>${period} 日${stock ? "" : "加權"}漲跌</small></h2>
      <div class="rank-scroll">${rows.map((r, i) => target(r, i,
        `<span class="order">${String(i + 1).padStart(2, "0")}</span>
        <span class="rank-name">${esc(label(r))}<small>估 ${amount(r.amount)}${stock ? "" : " · " + r.members.length + " 檔"}</small></span>
        ${signed(r.pct)}`, "rank-item")).join("")}</div>
    </section>`;
  }

  function rrgChart(drawn) {
    if (!drawn.length) {
      return `<p class="rrg-empty">歷史資料不足（RRG 需約 70 個交易日），先看下方比重表。</p>`;
    }
    const W = 640, Hh = 420, P = 34;
    const { x: [x0, x1], y: [y0, y1] } = R.domain(drawn);
    const sx = (v) => P + (v - x0) / (x1 - x0) * (W - 2 * P);
    const sy = (v) => Hh - P - (v - y0) / (y1 - y0) * (Hh - 2 * P);
    const cx = sx(100), cy = sy(100);
    const zones = [
      ["領先", cx, P, W - P - cx, cy - P, "lead", "end", W - P - 6, P + 16],
      ["改善", P, P, cx - P, cy - P, "improve", "start", P + 6, P + 16],
      ["落後", P, cy, cx - P, Hh - P - cy, "lag", "start", P + 6, Hh - P - 8],
      ["轉弱", cx, cy, W - P - cx, Hh - P - cy, "weak", "end", W - P - 6, Hh - P - 8],
    ].map(([t, x, y, w, h, c, a, tx, ty]) => `<rect class="zone ${c}" x="${x}" y="${y}" width="${w}" height="${h}"/>
      <text class="zone-label" x="${tx}" y="${ty}" text-anchor="${a}">${t}</text>`).join("");
    const groups = drawn.map((r) => {
      const pts = r.tail.map(([x, y]) => [sx(x), sy(y)]);
      const [hx, hy] = pts[pts.length - 1];
      const tone = { 領先: "lead", 改善: "improve", 落後: "lag", 轉弱: "weak" }[r.quadrant] || "";
      const title = escAttr(`${r.name}　RS-Ratio ${r.tail.at(-1)[0]}　Momentum ${r.tail.at(-1)[1]}　${r.quadrant}`);
      return `<g class="series ${tone}" data-rot-open="${escAttr(r.name)}" role="button" tabindex="0" aria-label="${title}">
        <title>${title}</title>
        <polyline points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}"/>
        ${pts.slice(0, -1).map(([x, y]) => `<circle class="dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.5"/>`).join("")}
        <circle class="head" cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="5"/>
        <text x="${(hx + 8).toFixed(1)}" y="${(hy + 4).toFixed(1)}">${esc(r.name)}</text>
      </g>`;
    }).join("");
    return `<svg id="rrg" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="相對輪動圖">
      ${zones}
      <line class="axis" x1="${cx}" y1="${P}" x2="${cx}" y2="${Hh - P}"/>
      <line class="axis" x1="${P}" y1="${cy}" x2="${W - P}" y2="${cy}"/>
      <text class="axis-label" x="${W - P}" y="${Hh - 10}" text-anchor="end">RS-Ratio →</text>
      <text class="axis-label" x="${P - 6}" y="${P - 12}">↑ RS-Momentum</text>
      ${groups}
    </svg>`;
  }

  function flowList(title, list, cls) {
    return `<section class="flow ${cls}"><h3>${title}</h3>${list.length ? `<ol>${list.map((r) =>
      `<li><button class="item-link" data-rot-open="${escAttr(r.name)}">${esc(r.name)}</button>
        ${pp(r.week)}<small>5 日 ${signed(r.ret5)}</small></li>`).join("")}</ol>` : "<p>無</p>"}</section>`;
  }

  function renderRotation() {
    const q = normalized($("query").value);
    const all = rotation.layers[layer] || [];
    const match = q ? (r) => normalized(r.name).includes(q) : null;
    const list = match ? all.filter(match) : all;
    const drawn = R.pick(all, match);
    const { into, out } = R.flows(all);
    const sorted = R.sortRows(list, rotSort, rotDesc);
    const real = rotation.realValueFrom;
    $("summary").innerHTML = `<span>資料日 <b>${rotation.asOf}</b></span>
      <span>${layer === "concept" ? "概念" : "產業"} <b>${all.length}</b> 組</span>
      <span>${real && real <= rotation.dates[0] ? "成交額採交易所成交金額" : real ? "成交額自 " + real + " 起採交易所成交金額，之前為估算" : "成交額為收盤價 × 成交股數估算"}</span>`;
    const head = [["name", "族群"], ["count", "檔數"], ["share", "成交比重"], ["shareDiff", "比 20 日"],
      ["week", "5 日比重變化"], ["ret5", "5 日漲跌"], ["above20", "站上 20MA"], ["quadrant", "RRG"], ["label", "訊號"]];
    const th = head.map(([k, t]) => `<th><button class="sort-head" data-rot-sort="${k}"
      aria-sort="${k === rotSort ? (rotDesc ? "descending" : "ascending") : "none"}">${t}${k === rotSort ? (rotDesc ? " ↓" : " ↑") : ""}</button></th>`).join("");
    const tone = { 真流入: "pill-up", 資金流出: "pill-down", "換手/出貨": "weakening", 個股行情: "improving" };
    const body = sorted.slice(0, limit * 2).map((r) => `<tr>
      <td><button class="item-link" data-rot-open="${escAttr(r.name)}">${esc(r.name)}</button></td>
      <td>${r.count}</td><td>${r.share == null ? "—" : r.share.toFixed(2) + "%"}</td>
      <td>${pp(r.shareDiff)}</td><td>${pp(r.week)}</td><td>${signed(r.ret5)}</td>
      <td>${r.above20 == null ? "—" : Math.round(r.above20) + "%"}</td><td>${quad(r.quadrant)}</td>
      <td><span class="pill ${tone[r.label] || ""}">${r.label}</span></td>
      <td><svg class="spark" viewBox="0 0 90 22" aria-hidden="true"><path d="${R.spark(r.series || [], 90, 22)}"/></svg></td>
    </tr>`).join("");
    const content = $("content");
    content.className = "rotation";
    content.innerHTML = `<div class="rotation-top">
        <div class="rrg-panel"><div class="map-caption"><span>${match ? "搜尋結果" : "5 日比重變化最大的 " + drawn.length + " 組"} · 點選看成分股</span></div>${rrgChart(drawn)}</div>
        <div class="flows">${flowList("資金去向", into, "into")}${flowList("資金來源", out, "out")}</div>
      </div>
      ${sorted.length ? `<div class="table-container sticky"><table class="rotation-table"><thead><tr>${th}<th>60 日比重</th></tr></thead><tbody>${body}</tbody></table></div>
      ${sorted.length > limit * 2 ? `<button class="btn" id="more">顯示更多（還有 ${sorted.length - limit * 2} 組）</button>` : ""}` :
        `<p class="rrg-empty">沒有符合的族群</p>`}`;
  }

  function openRotation(name) {
    previousQuery = $("query").value;
    returnView = "rotation";
    view = layer === "concept" ? "themes" : "sectors";
    group = name;
    $("query").value = "";
    $("sort").value = "amount";
    mode = "map";
    period = 1;
    load();
    $("views").scrollIntoView({ block: "nearest" });
  }

  function render() {
    if ($("results").hidden) return;
    sync();
    observer.disconnect();
    if (isRotation()) return renderRotation();
    const q = normalized($("query").value);
    const source = group ? groups.find((g) => g.name === group)?.members || [] :
      isStock() ? stocks : groups;
    const match = (r) => normalized(label(r)).includes(q);
    const matches = source.filter((r) =>
      (!isTheme() || r.members.length >= +$("minimum").value) &&
      (!q || match(r) || r.members?.some(match)));
    if (isTheme()) themeBoard(matches);
    const key = $("sort").value;
    const data = isTheme() && filter ? matches.filter((r) => r.status === filter) : matches;
    if (isTheme() && ["pct", "loss"].includes(key)) {
      rows = H.rank(data.map((r) => ({ ...r, pct: r.median })), key);
    } else {
      rows = H.rank(data, key);
    }
    $("summary").innerHTML = marketSummary();
    const content = $("content");
    content.className = "";
    if (!rows.length) {
      UIData.renderState(content, "empty", {
        title: "沒有符合的資料", actionLabel: "清除篩選",
        onAction() {
          $("query").value = "";
          $("minimum").value = "1";
          filter = "";
          if (!source.length && group) return back();
          render();
        },
      });
    } else if (isTheme()) {
      content.className = "theme-grid";
      content.innerHTML = rows.slice(0, limit).map(themeCard).join("") +
        (rows.length > limit ? `<button class="btn" id="more">顯示更多（還有 ${rows.length - limit} 個題材）</button>` : "");
    } else if (mode === "list") {
      content.innerHTML = table();
    } else {
      content.className = "map-grid";
      content.innerHTML = board();
      observer.observe($("treemap"));
    }
  }

  function back() {
    group = "";
    if (returnView) {
      view = returnView;
      returnView = "";
      $("query").value = previousQuery;
      load();
      return;
    }
    $("query").value = previousQuery;
    $("sort").value = previousSort;
    mode = previousMode;
    load();
  }

  $("content").addEventListener("keydown", (e) => {
    const node = e.target.closest?.("g[data-rot-open]");
    if (node && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openRotation(node.dataset.rotOpen);
    }
  });
  $("content").addEventListener("click", (e) => {
    const sortBy = e.target.closest("[data-rot-sort]");
    if (sortBy) {
      const key = sortBy.dataset.rotSort;
      rotDesc = key === rotSort ? !rotDesc : key !== "name";
      rotSort = key;
      render();
      return;
    }
    const opened = e.target.closest("[data-rot-open]");
    if (opened) {
      openRotation(opened.dataset.rotOpen);
      return;
    }
    if (e.target.id === "size-toggle") {
      equal = !equal;
      render();
      $("size-toggle").focus({ preventScroll: true });
      return;
    }
    if (e.target.id === "more") {
      limit += 24;
      render();
      return;
    }
    const button = e.target.closest("[data-open]");
    if (!button) return;
    previousQuery = $("query").value;
    previousMode = mode;
    previousSort = $("sort").value;
    $("query").value = "";
    $("sort").value = "amount";
    group = rows[+button.dataset.open].name;
    mode = "map";
    if (view === "themes") period = 1;
    load();
    $("views").scrollIntoView({ block: "nearest" });
    $("back").focus({ preventScroll: true });
  });
  $("back").onclick = back;
  $("views").onclick = (e) => {
    if (!e.target.dataset.view) return;
    view = e.target.dataset.view;
    returnView = "";
    group = filter = $("query").value = "";
    mode = "map";
    limit = 24;
    $("sort").value = "amount";
    load();
  };
  $("layer").onclick = (e) => {
    if (!e.target.dataset.layer) return;
    layer = e.target.dataset.layer;
    limit = 24;
    controls();
    render();
  };
  $("period").onclick = (e) => {
    if (!e.target.dataset.days) return;
    period = +e.target.dataset.days;
    load();
  };
  $("display").onclick = (e) => {
    if (!e.target.dataset.mode) return;
    mode = e.target.dataset.mode;
    controls();
    render();
  };
  $("filters").onclick = (e) => {
    if (!e.target.hasAttribute("data-status")) return;
    filter = e.target.dataset.status;
    limit = 24;
    render();
  };
  $("query").oninput = $("sort").onchange = $("minimum").onchange = () => {
    limit = 24;
    render();
  };
  $("market").onchange = () => {
    if (!manifest) return;
    selectDates($("date").value);
    load();
  };
  $("date").onchange = load;

  async function loadInfo() {
    const data = await json("stock_info.json").catch(() => ({}));
    if (Object.values(data).some((s) => s.industry)) {
      $("source").textContent = "產業別來自本站每日更新的 FinMind 個股資料。";
      return data;
    }
    // Older R2 snapshots contain names and markets only.
    const seed = await UIData.loadJSON("assets/industry-seed.json").catch(() => null);
    if (seed) {
      for (const [industry, ids] of Object.entries(seed.sectors)) {
        for (const id of ids) data[id] = { ...data[id], industry };
      }
      $("source").textContent = "使用 FinMind 產業分類備份（" + seed.date + "）。";
    }
    return data;
  }

  async function start() {
    UIData.renderState($("notice"), "loading");
    $("controls").hidden = $("views").hidden = true;
    try {
      [manifest, info] = await Promise.all([json("manifest.json"), loadInfo()]);
      hasSectors = Object.values(info).some((s) => s.industry);
      if (["twse", "tpex"].includes(params.get("market"))) $("market").value = params.get("market");
      selectDates(params.get("date"));
      $("query").value = params.get("q") || "";
      $("sort").value = params.get("sort") || "amount";
      if (["3", "5", "10"].includes(params.get("min"))) $("minimum").value = params.get("min");
      filter = params.get("status") || "";
      $("controls").hidden = $("views").hidden = false;
      await load();
    } catch {
      UIData.renderState($("notice"), "error", { message: "無法取得交易日，請重試。", onRetry: start });
    }
  }
  start();
})();
