// 個股頁「籌碼」與「分點買賣超排行」：法人、融資、借券與股價畫在同一個時間軸上，下方列出買賣超最多的券商分點。
// 法人、融資與分點由 webservice 的 /stock/{id}/chips、/brokers 即時提供（來源：富邦證券 DJ），
// 借券賣出餘額來自 R2 的 {market}/sbl/{代號前兩碼}.json（src/fetch_sbl.py），千張大戶來自 tdcc/summary.json。
// 捲到附近才載入，任何一份資料載不到都不影響頁面其他部分。
(function (root) {
  "use strict";

  const CHIPS_API = "https://market.smallplum.xyz/api/mktobs/stock";
  const RANGES = [
    { key: "1m", label: "1 個月", bars: 22 },
    { key: "2m", label: "2 個月", bars: 44 },
    { key: "6m", label: "6 個月", bars: 125 },
    { key: "1y", label: "1 年", bars: 250 },
  ];
  const WINDOWS = [1, 5, 20, 60];
  const TOP = 10; // 收合時每邊列幾名，展開後是來源給的全部（15 名）

  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
  const int = (v) => (isNum(v) ? Math.round(v).toLocaleString("en-US") : "—");
  const signed = (v) => (isNum(v) ? (v > 0 ? "+" : v < 0 ? "−" : "") + int(Math.abs(v)) : "—");
  const cls = (v) => (v > 0 ? "price-up" : v < 0 ? "price-down" : "");
  const esc = (v) =>
    String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const axis = (v) => {
    const a = Math.abs(v);
    const s = a >= 10000 ? (a / 1000).toFixed(1) + "k" : int(a);
    return (v < 0 ? "−" : "") + s;
  };

  // 以籌碼資料的交易日為準，把股價與借券對齊到同一天；對不到的留 null，不補值。
  function merge(chipDays, history, sbl) {
    const price = new Map((history || []).map((r) => [r.date, r]));
    const lent = new Map(sbl && sbl.dates ? sbl.dates.map((d, i) => [d, sbl.values[i]]) : []);
    return chipDays.map((c) => {
      const p = price.get(c.date);
      const ok = p && [p.open, p.high, p.low, p.close].every((v) => isNum(v) && v > 0);
      const l = lent.get(c.date);
      return Object.assign({}, c, { price: ok ? p : null, sbl: isNum(l) ? l : null });
    });
  }

  // 近 n 日合計；整段都沒有資料回傳 null。
  function sumLast(days, key, n) {
    const v = days.slice(-n).map((d) => d[key]).filter(isNum);
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  }

  // 從最後一天往回數連買（正）或連賣（負）幾天；當天為 0 或沒資料回傳 0。
  function streak(days, key) {
    let n = 0;
    let dir = 0;
    for (let i = days.length - 1; i >= 0; i--) {
      const s = isNum(days[i][key]) ? Math.sign(days[i][key]) : 0;
      if (!s || (dir && s !== dir)) break;
      dir = s;
      n++;
    }
    return n * dir;
  }

  // 最新餘額與 n 個交易日前的差；任一端缺值就不算差額。
  function level(days, key, n) {
    let i = days.length - 1;
    while (i >= 0 && !isNum(days[i][key])) i--;
    if (i < 0) return null;
    const prev = i >= n ? days[i - n][key] : null;
    return { value: days[i][key], date: days[i].date, change: isNum(prev) ? days[i][key] - prev : null };
  }

  // 集保週資料裡這檔最新一週的千張大戶比例，與前一週的差。
  function bigHolder(summary, id) {
    const s = summary && summary.stocks && Object.prototype.hasOwnProperty.call(summary.stocks, id) ? summary.stocks[id] : null;
    const i = summary && summary.dates ? summary.dates.length - 1 : -1;
    if (!s || i < 0 || !isNum(s.b1000[i])) return null;
    const prev = i > 0 ? s.b1000[i - 1] : null;
    return { value: s.b1000[i], date: summary.dates[i], change: isNum(prev) ? s.b1000[i] - prev : null };
  }

  const streakText = (n) => (n > 0 ? `連買 ${n} 日` : n < 0 ? `連賣 ${-n} 日` : "");

  function summaryHtml(days, big) {
    const cell = (label, value, sub, c) =>
      `<div class="ck-stat"><span>${label}</span><b class="${c || ""}">${value}</b><em>${sub || "&nbsp;"}</em></div>`;
    const flow = (label, key) => {
      const v = sumLast(days, key, 5);
      return cell(`${label}近 5 日`, v == null ? "查無" : signed(v), streakText(streak(days, key)), cls(v));
    };
    const balance = (label, key) => {
      const l = level(days, key, 5);
      return cell(label, l ? int(l.value) : "查無", l && l.change != null ? `5 日 ${signed(l.change)}` : "");
    };
    const pp = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(2);
    return (
      '<div class="ck-stats">' +
      flow("外資", "foreign") +
      flow("投信", "trust") +
      balance("融資餘額", "margin") +
      balance("借券賣出餘額", "sbl") +
      cell("千張大戶", big ? big.value.toFixed(2) + "%" : "查無", big && big.change != null ? `週 ${pp(big.change)} 百分點` : "") +
      "</div>"
    );
  }

  const PANELS = [
    { key: "price", label: "股價", type: "candle", h: [190, 130] },
    { key: "foreign", label: "外資買賣超", type: "bar", h: [96, 76] },
    { key: "trust", label: "投信買賣超", type: "bar", h: [96, 76] },
    { key: "margin", label: "融資餘額", type: "line", h: [76, 60], color: "ck-margin" },
    { key: "sbl", label: "借券賣出餘額", type: "line", h: [76, 60], color: "ck-sbl" },
  ];

  function geometry(count, width, mobile) {
    const W = Math.max(280, Math.round(width || (mobile ? 326 : 1200))); // 與實際寬度 1:1，字才不會被縮小
    const plot = W - (mobile ? 50 : 60);
    return { W, plot, step: plot / count, x: (i) => (plot / count) * (i + 0.5) };
  }

  function chartSvg(days, mobile, width) {
    const g = geometry(days.length, width, mobile);
    const f = (v) => v.toFixed(1);
    const bw = Math.max(1, Math.min(14, g.step * 0.62));
    let top = 0;
    let out = "";
    const grid = (y, text) =>
      `<line class="ck-grid" x1="0" x2="${f(g.plot)}" y1="${f(y)}" y2="${f(y)}"/><text x="${f(g.plot + 6)}" y="${f(y + 4)}">${text}</text>`;

    for (const p of PANELS) {
      const h = p.h[mobile ? 1 : 0];
      const y0 = top + 22; // 上方留給標題
      out += `<text class="ck-label" x="0" y="${top + 13}">${p.label}</text>`;
      if (p.type === "candle") {
        const bars = days.map((d) => d.price).filter(Boolean);
        if (bars.length) {
          const hi = Math.max(...bars.map((b) => b.high));
          const lo = Math.min(...bars.map((b) => b.low));
          const y = (v) => y0 + 6 + ((hi - v) / (hi - lo || 1)) * (h - 12);
          for (const v of [hi, (hi + lo) / 2, lo]) out += grid(y(v), v >= 100 ? v.toFixed(0) : v.toFixed(1));
          days.forEach((d, i) => {
            const b = d.price;
            if (!b) return;
            const t = y(Math.max(b.open, b.close));
            const bh = Math.max(1.5, y(Math.min(b.open, b.close)) - t);
            out +=
              `<g class="${b.close >= b.open ? "ck-up" : "ck-down"}"><line x1="${f(g.x(i))}" x2="${f(g.x(i))}" y1="${f(y(b.high))}" y2="${f(y(b.low))}"/>` +
              `<rect x="${f(g.x(i) - bw / 2)}" y="${f(t)}" width="${f(bw)}" height="${f(bh)}"/></g>`;
          });
        } else out += empty(g, y0, h);
      } else {
        const vals = days.map((d) => d[p.key]).filter(isNum);
        if (!vals.length) out += empty(g, y0, h);
        else if (p.type === "bar") {
          const m = Math.max(...vals.map(Math.abs));
          const mid = y0 + h / 2;
          const y = (v) => mid - (v / (m || 1)) * (h / 2 - 6);
          if (m) out += grid(y(m), "+" + axis(m)) + grid(y(-m), axis(-m));
          out += grid(mid, "0");
          days.forEach((d, i) => {
            const v = d[p.key];
            if (!isNum(v) || !v) return;
            const bh = Math.max(1, Math.abs(y(v) - mid));
            out += `<rect class="${v > 0 ? "ck-up" : "ck-down"}" x="${f(g.x(i) - bw / 2)}" y="${f(v > 0 ? mid - bh : mid)}" width="${f(bw)}" height="${f(bh)}"/>`;
          });
        } else {
          const hi = Math.max(...vals);
          const lo = Math.min(...vals);
          const y = (v) => (hi === lo ? y0 + h / 2 : y0 + 8 + ((hi - v) / (hi - lo)) * (h - 16));
          out += grid(y(hi), axis(hi)) + (hi === lo ? "" : grid(y(lo), axis(lo)));
          let path = "";
          let last = -1;
          days.forEach((d, i) => {
            if (!isNum(d[p.key])) return;
            path += (path ? "L" : "M") + f(g.x(i)) + "," + f(y(d[p.key]));
            last = i;
          });
          out += `<path class="ck-line ${p.color}" d="${path}"/><circle class="ck-dot ${p.color}" cx="${f(g.x(last))}" cy="${f(y(days[last][p.key]))}" r="4"/>`;
        }
      }
      top = y0 + h + 10;
    }
    const n = Math.max(1, Math.round(days.length / (mobile ? 4 : 7)));
    for (let i = Math.floor(n / 2); i < days.length; i += n) {
      const x = Math.min(Math.max(g.x(i), 16), g.plot - 16);
      out += `<text x="${f(x)}" y="${top + 12}" text-anchor="middle">${md(days[i].date)}</text>`;
    }
    const H = top + 18;
    return (
      `<svg class="ck-chart" viewBox="0 0 ${g.W} ${H}" role="img" tabindex="0" ` +
      `aria-label="股價、外資、投信、融資與借券走勢，可用左右鍵逐日查看"><line class="ck-cross" y1="18" y2="${top}" x1="-9" x2="-9"/>${out}</svg>`
    );
  }

  function empty(g, y0, h) {
    return `<text x="${(g.plot / 2).toFixed(0)}" y="${y0 + h / 2 + 4}" text-anchor="middle">查無資料</text>`;
  }

  function readoutHtml(d) {
    const item = (label, v, c) => `<span>${label} <b class="${c || ""}">${v}</b></span>`;
    return (
      `<strong>${d.date}</strong>` +
      item("收盤", d.price ? d.price.close : "—") +
      item("外資", signed(d.foreign), cls(d.foreign)) +
      item("投信", signed(d.trust), cls(d.trust)) +
      item("自營商", signed(d.dealer), cls(d.dealer)) +
      item("融資", int(d.margin)) +
      item("融券", int(d.short)) +
      item("借券", int(d.sbl))
    );
  }

  function brokersHtml(data, expanded) {
    const max = Math.max(1, ...data.buy.concat(data.sell).map((r) => Math.abs(r.net)));
    const side = (rows, up) => {
      const name = up ? "買超" : "賣超";
      const c = up ? "price-up" : "price-down";
      return (
        `<table class="ck-brokers"><thead><tr><th scope="col">${name}分點</th><th scope="col" class="ck-num">買進</th>` +
        `<th scope="col" class="ck-num">賣出</th><th scope="col" class="ck-num">${name}</th><th scope="col" class="ck-num ck-wide">占成交</th></tr></thead><tbody>` +
        (rows.length
          ? rows
              .slice(0, expanded ? undefined : TOP)
              .map(
                (r) =>
                  `<tr><td>${esc(r.name)}<i class="ck-bar ${up ? "ck-up" : "ck-down"}" style="width:${((Math.abs(r.net) / max) * 100).toFixed(1)}%"></i></td>` +
                  `<td class="ck-num ck-muted">${int(r.buy)}</td><td class="ck-num ck-muted">${int(r.sell)}</td>` +
                  `<td class="ck-num"><b class="${c}">${signed(r.net)}</b></td>` +
                  `<td class="ck-num ck-muted ck-wide">${isNum(r.pct) ? r.pct.toFixed(2) + "%" : "—"}</td></tr>`,
              )
              .join("")
          : `<tr><td colspan="5" class="ck-muted">沒有${name}分點</td></tr>`) +
        "</tbody></table>"
      );
    };
    const total = (name, rows, sum, avg) =>
      `<span>${name}前 ${rows.length} 名合計 <b class="${cls(sum)}">${signed(sum)} 張</b>　均價 <b>${isNum(avg) ? avg.toFixed(2) : "—"}</b></span>`;
    const most = Math.max(data.buy.length, data.sell.length);
    return (
      `<div class="ck-totals">${total("買超", data.buy, data.buy_total, data.buy_avg)}${total("賣超", data.sell, data.sell_total, data.sell_avg)}</div>` +
      `<div class="ck-two">${side(data.buy, true)}${side(data.sell, false)}</div>` +
      (most > TOP
        ? `<button type="button" class="btn ck-more" data-more aria-expanded="${expanded}">${expanded ? `收合到 ${TOP} 名` : `展開到 ${most} 名`}</button>`
        : "")
    );
  }

  const CSS =
    ".ck-title{justify-content:space-between}.ck-tabs{display:flex;flex-wrap:wrap;gap:6px}.ck-tabs .chip{min-height:32px;font-size:12px;font-weight:600}" +
    ".ck-stats{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px 20px;padding:14px 18px;margin-bottom:var(--s4);border-radius:10px;background:var(--surface-2)}" +
    ".ck-stat{display:flex;flex-direction:column;min-width:0}.ck-stat span,.ck-stat em{font-size:12px;font-style:normal;color:var(--text-muted)}.ck-stat b{font-family:var(--font-num);font-size:20px;font-weight:600;line-height:1.4}" +
    ".ck-readout{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 16px;min-height:24px;margin-bottom:var(--s2);font-size:12px;color:var(--text-muted)}" +
    ".ck-readout strong,.ck-readout b{font-family:var(--font-num);font-size:14px;font-weight:600}.ck-readout strong,.ck-readout b:not(.price-up):not(.price-down){color:var(--text)}.ck-readout span{white-space:nowrap}" +
    ".ck-chart{display:block;width:100%;height:auto;font-family:var(--font-num);font-size:12px;touch-action:pan-y;cursor:crosshair}" +
    ".ck-chart text{fill:var(--text-muted)}.ck-chart .ck-label{font-family:var(--font)}.ck-grid{stroke:var(--grid-h)}.ck-cross{stroke:var(--text-muted);stroke-dasharray:3 3}" +
    ".ck-chart .ck-up{fill:var(--up);stroke:none}.ck-chart .ck-down{fill:var(--down);stroke:none}.ck-chart .ck-up line{stroke:var(--up)}.ck-chart .ck-down line{stroke:var(--down)}" +
    ".ck-line{fill:none;stroke-width:2;stroke-linejoin:round}.ck-line.ck-margin{stroke:var(--accent)}.ck-line.ck-sbl{stroke:var(--series-2)}" +
    ".ck-dot{stroke:var(--surface);stroke-width:2}.ck-dot.ck-margin{fill:var(--accent)}.ck-dot.ck-sbl{fill:var(--series-2)}" +
    ".ck-totals{display:flex;flex-wrap:wrap;gap:6px 32px;padding:10px 16px;margin-bottom:var(--s3);border-radius:10px;background:var(--surface-2);font-size:13px;color:var(--text-muted)}.ck-totals b{font-family:var(--font-num);font-size:15px}.ck-totals b:not(.price-up):not(.price-down){color:var(--text)}" +
    ".ck-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px 32px;align-items:start}" +
    ".ck-brokers{width:100%;border-collapse:collapse;font-size:14px}.ck-brokers th{padding:6px;font-size:12px;font-weight:400;text-align:left;color:var(--text-muted);border-bottom:1px solid var(--border-strong)}" +
    ".ck-brokers td{padding:7px 6px;border-bottom:1px solid var(--border)}.ck-brokers td:first-child{width:42%}.ck-brokers th.ck-num,.ck-brokers td.ck-num{text-align:right;white-space:nowrap;font-family:var(--font-num)}.ck-brokers th.ck-num{font-family:var(--font)}" +
    ".ck-bar{display:block;height:4px;margin-top:4px;border-radius:0 3px 3px 0}.ck-bar.ck-up{background:var(--up)}.ck-bar.ck-down{background:var(--down)}" +
    ".ck-muted{color:var(--text-muted)}.ck-more{display:block;margin:var(--s3) auto 0;min-height:36px}.ck-note{margin:var(--s4) 0 0;font-size:12px;line-height:1.7;color:var(--text-muted)}" +
    "@media(max-width:760px){.ck-tabs .chip,.ck-more{min-height:44px}.ck-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.ck-two{grid-template-columns:minmax(0,1fr)}.ck-wide{display:none}}";

  const tabs = (items, active, attr, label) =>
    `<div class="ck-tabs" role="group" aria-label="${label}">` +
    items
      .map(
        ([v, t]) =>
          `<button type="button" class="chip${v === active ? " active" : ""}" data-${attr}="${v}" aria-pressed="${v === active}">${t}</button>`,
      )
      .join("") +
    "</div>";

  const load = (url) => root.UIData.loadJSON(url, { retries: 1, timeout: 25000 });
  const api = (id, path) => load(`${CHIPS_API}/${encodeURIComponent(id)}/${path}`);

  function mountTrend(el, { id, market, history }) {
    const mq = root.matchMedia("(max-width: 760px)");
    let range = "2m";
    let data = null; // { days, big }
    el.innerHTML = '<div class="card-title ck-title"><span>籌碼</span></div><div class="ck-body"></div>';
    const title = el.querySelector(".ck-title");
    const body = el.querySelector(".ck-body");
    let width = 0;

    function draw() {
      const days = data.days.slice(-RANGES.find((r) => r.key === range).bars);
      const mobile = mq.matches;
      width = body.clientWidth;
      const sbl = level(data.days, "sbl", 0);
      title.innerHTML = "<span>籌碼</span>" + tabs(RANGES.map((r) => [r.key, r.label]), range, "range", "走勢區間");
      body.innerHTML =
        summaryHtml(data.days, data.big) +
        `<div class="ck-readout">${readoutHtml(days[days.length - 1])}</div>` +
        chartSvg(days, mobile, width) +
        '<p class="ck-note">單位：張，紅＝買超、綠＝賣超。' +
        `法人與融資券：富邦證券 DJ，截至 ${data.days[data.days.length - 1].date}；` +
        `借券賣出餘額：${market === "tpex" ? "櫃買中心" : "證交所"}，${sbl ? `截至 ${sbl.date}` : "查無"}；` +
        `千張大戶：集保，${data.big ? `截至 ${data.big.date}` : "查無"}。股價空白代表那天沒有股價資料。僅供資訊整理，不是買賣建議。</p>`;

      const svg = body.querySelector("svg");
      const cross = svg.querySelector(".ck-cross");
      const readout = body.querySelector(".ck-readout");
      const g = geometry(days.length, width, mobile);
      let at = days.length - 1;
      const show = (i) => {
        at = Math.min(Math.max(i, 0), days.length - 1);
        cross.setAttribute("x1", g.x(at));
        cross.setAttribute("x2", g.x(at));
        readout.innerHTML = readoutHtml(days[at]);
      };
      const move = (e) => {
        const box = svg.getBoundingClientRect();
        show(Math.floor((((e.clientX - box.left) / box.width) * g.W) / g.step));
      };
      svg.addEventListener("pointermove", move);
      svg.addEventListener("pointerdown", move);
      svg.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        show(at + (e.key === "ArrowLeft" ? -1 : 1));
      });
    }

    async function start() {
      title.innerHTML = "<span>籌碼</span>";
      root.UIData.renderState(body, "loading", { rows: 6 });
      const optional = (p) => load(root.UIData.dataUrl(p)).catch(() => null);
      try {
        const [chips, shard, summary] = await Promise.all([
          api(id, "chips"),
          optional(`${market}/sbl/${id.slice(0, 2)}.json`),
          optional("tdcc/summary.json"),
        ]);
        if (!chips.days.length) {
          root.UIData.renderState(body, "empty", { title: "查無籌碼資料", hint: "來源沒有這檔的法人與融資券資料" });
          return;
        }
        const own = shard && shard.stocks && Object.prototype.hasOwnProperty.call(shard.stocks, id) ? shard.stocks[id] : null;
        data = {
          days: merge(chips.days, history, own && { dates: shard.dates, values: own }),
          big: bigHolder(summary, id),
        };
        draw();
      } catch (e) {
        console.error("Chips failed:", e);
        root.UIData.renderState(body, "error", { message: "籌碼資料暫時載入不到", onRetry: start });
      }
    }

    title.addEventListener("click", (e) => {
      const b = e.target.closest("[data-range]");
      if (!b) return;
      range = b.dataset.range;
      draw();
      title.querySelector(`[data-range="${range}"]`).focus();
    });
    new ResizeObserver(() => {
      if (data && body.clientWidth && body.clientWidth !== width) draw();
    }).observe(body);
    return start();
  }

  function mountBrokers(el, { id }) {
    let win = 5;
    let expanded = false;
    const cache = new Map();
    el.innerHTML = '<div class="card-title ck-title"></div><div class="ck-body"></div>';
    const title = el.querySelector(".ck-title");
    const body = el.querySelector(".ck-body");

    function draw(d) {
      if (!d.buy.length && !d.sell.length) {
        root.UIData.renderState(body, "empty", { title: "查無分點資料", hint: "來源沒有這檔在這段期間的分點買賣超" });
        return;
      }
      body.innerHTML =
        brokersHtml(d, expanded) +
        `<p class="ck-note">單位：張。來源：富邦證券 DJ，近 ${d.window} 個交易日，截至 ${esc(d.date || "日期不明")}。` +
        "來源只提供買賣超各前 15 名，不是全部分點；均價是這些分點的合計，沒有個別分點的均價。</p>";
    }

    async function show() {
      title.innerHTML = "<span>分點買賣超排行</span>" + tabs(WINDOWS.map((w) => [w, `${w} 日`]), win, "window", "統計天數");
      const want = win;
      if (cache.has(want)) return draw(cache.get(want));
      root.UIData.renderState(body, "loading", { rows: 6 });
      try {
        const d = await api(id, `brokers?days=${want}`);
        cache.set(want, d);
        if (want === win) draw(d); // 等待期間切到別的天數就不要蓋掉
      } catch (e) {
        console.error("Brokers failed:", e);
        if (want === win) root.UIData.renderState(body, "error", { message: "分點資料暫時載入不到", onRetry: show });
      }
    }

    el.addEventListener("click", (e) => {
      const w = e.target.closest("[data-window]");
      if (w) {
        win = Number(w.dataset.window);
        show();
        title.querySelector(`[data-window="${win}"]`).focus();
      } else if (e.target.closest("[data-more]")) {
        expanded = !expanded;
        draw(cache.get(win));
        body.querySelector("[data-more]").focus();
      }
    });
    return show();
  }

  // 捲到附近才向後端要資料，沒看到這一區就不會呼叫。
  function whenNear(el, run) {
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        run();
      },
      { rootMargin: "400px" },
    );
    io.observe(el);
  }

  function mount(trendEl, brokersEl, ctx) {
    if (!/^\d{4,6}[A-Z]?$/.test(ctx.id)) return;
    if (!document.getElementById("stock-chips-css")) {
      const s = document.createElement("style");
      s.id = "stock-chips-css";
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    for (const [el, run] of [
      [trendEl, mountTrend],
      [brokersEl, mountBrokers],
    ]) {
      el.hidden = false;
      root.UIData.renderState(el, "loading", { rows: 6 });
      whenNear(el, () => run(el, ctx));
    }
  }

  const exported = { merge, sumLast, streak, level, bigHolder, summaryHtml, chartSvg, readoutHtml, brokersHtml, mount };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (typeof window !== "undefined") root.StockChips = exported;
})(typeof window !== "undefined" ? window : globalThis);
