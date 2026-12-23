// 個股頁「訊號總覽」：近 20 個交易日的策略訊號標在 K 線上，下方依日期列出，並附各策略的歷史回測成績。
// 訊號來自 {market}/stock_signals.json（src/build_stock_signals.py），
// 成績來自 backtest.json（2026 起）與 momentum_backtest.json（動能策略，2020 起）。
(function (root) {
  "use strict";

  const HOLDS = [5, 20, 60];
  const MIN_N = 100; // 少於這個筆數算樣本不足
  const EVEN = 0.002; // 淨超額在 ±0.2% 以內算差不多

  // dir：1 偏多、-1 偏空。代號與 build_stock_signals.py 的 TYPES 一致。
  const STRATEGIES = {
    gap_jump: { name: "向上跳空", dir: 1, href: "gap" },
    vol_candle_red: { name: "爆量長紅", dir: 1, href: "volume-candle" },
    hs_bottom: { name: "頭肩底突破", dir: 1, href: "head-shoulders" },
    vcp: { name: "VCP 型態", dir: 1, href: "vcp" },
    new_high_breakout: { name: "新高帶量突破", dir: 1, href: "tech-signals" },
    nr7_breakout: { name: "NR7 窄幅突破", dir: 1, href: "tech-signals" },
    rsi2_oversold: { name: "RSI(2) 超跌", dir: 1, href: "tech-signals" },
    bollinger_pullback: { name: "布林月線回測", dir: 1, href: "bollinger" },
    bollinger_squeeze: { name: "布林窄帶開口", dir: 1, href: "bollinger" },
    xiaoge_long: { name: "小哥多方（當沖）", dir: 1, href: "xiaoge-strategy", dayTrade: true },
    momentum_trend: { name: "動能：趨勢", dir: 1, href: "momentum" },
    momentum_breakout: { name: "動能：突破", dir: 1, href: "momentum" },
    momentum_volume_a: { name: "動能：爆量長紅", dir: 1, href: "momentum" },
    momentum_volume_b: { name: "動能：吸籌", dir: 1, href: "momentum" },
    momentum_meanrev: { name: "動能：均值回歸", dir: 1, href: "momentum" },
    gap_drop: { name: "向下跳空", dir: -1, href: "gap" },
    vol_candle_black: { name: "爆量長黑", dir: -1, href: "volume-candle" },
    hs_top: { name: "頭肩頂跌破", dir: -1, href: "head-shoulders" },
    xiaoge_short: { name: "小哥空方（當沖）", dir: -1, href: "xiaoge-strategy", dayTrade: true },
  };
  const ORDER = Object.keys(STRATEGIES);

  function verdict(n, excess) {
    if (!n || n < MIN_N || excess == null) return "few";
    return excess > EVEN ? "win" : excess < -EVEN ? "lose" : "even";
  }

  // 回傳 { n, win, excess, since, verdict }；excess 一律是扣成本後的淨超額。
  function stats(type, hold, backtest, momentum) {
    let r = null;
    let since = "";
    if (type.startsWith("momentum_")) {
      const s = momentum && momentum.strategies && momentum.strategies[type.slice("momentum_".length)];
      const h = s && (s.horizons.exit || s.horizons[hold]); // 均值回歸只有自己的出場規則
      since = ((momentum && momentum.period && momentum.period.start) || "").slice(0, 4);
      // 這份的策略與基準都已扣成本，相減時成本抵消，要再扣一次才是淨超額
      if (h && h.excess != null) r = { n: h.n, win: h.win_rate, excess: h.excess - momentum.cost };
    } else {
      const want = STRATEGIES[type].dayTrade ? 0 : hold;
      const h = ((backtest && backtest.rows) || []).find(
        (x) => x.strategy === type && x.entry === "next_open" && x.hold === want,
      );
      since = ((backtest && backtest.generated_from && backtest.generated_from.start) || "").slice(0, 4);
      if (h) r = { n: h.n, win: h.win, excess: h.excess_net };
    }
    r = r || { n: 0, win: null, excess: null };
    return Object.assign(r, { since, verdict: verdict(r.n, r.excess) });
  }

  // 把一檔股票的訊號攤平：events 依日期新到舊，now 是最新一天符合的策略。
  function collect(data, id) {
    const own = data && data.stocks && Object.prototype.hasOwnProperty.call(data.stocks, id) ? data.stocks[id] : {};
    const events = [];
    const now = [];
    for (const type of ORDER) {
      const s = own[type];
      if (!s) continue;
      if (s.on) now.push(type);
      for (const i of s.t) if (data.dates[i]) events.push({ date: data.dates[i], type });
      // 視窗之前就觸發、到今天還符合：沒有觸發日可標，另外列在最後
      if (!s.t.length && s.on) events.push({ date: null, type });
    }
    const rank = (e) => ORDER.indexOf(e.type);
    events.sort((a, b) => {
      if (a.date !== b.date) return !a.date ? 1 : !b.date ? -1 : a.date < b.date ? 1 : -1;
      return rank(a) - rank(b);
    });
    return { events, now };
  }

  const VERDICT_LABEL = { win: "贏過大盤", even: "差不多", lose: "輸給大盤", few: "樣本不足" };
  const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
  const signed = (v, d) => {
    const s = (v * 100).toFixed(d);
    return (v > 0 && +s !== 0 ? "+" : "") + s + "%";
  };
  const cls = (v) => (v > 0 ? "price-up" : v < 0 ? "price-down" : "");

  // 只畫近 n 根；數字圓點標在有觸發的日子，偏多在下、偏空在上。
  function chartSvg(history, events, mobile, width) {
    const bars = history
      .filter((r) => [r.open, r.high, r.low, r.close].every((v) => typeof v === "number" && v > 0))
      .slice(mobile ? -26 : -50);
    if (bars.length < 2) return "";
    const W = Math.max(280, Math.round(width || (mobile ? 326 : 1200))); // 與實際寬度 1:1，字才不會被縮小
    const H = mobile ? 220 : 300;
    const right = 48;
    const min = Math.min(...bars.map((r) => r.low));
    const max = Math.max(...bars.map((r) => r.high));
    const pad = 28; // 留給圓點
    const y = (p) => pad + ((max - p) / (max - min || 1)) * (H - 22 - pad * 2);
    const step = (W - right) / bars.length;
    const f = (v) => v.toFixed(1);
    let out = "";
    for (let k = 0; k <= 3; k++) {
      const p = min + ((max - min) * k) / 3;
      out +=
        `<line class="sg-grid" x1="0" x2="${W - right}" y1="${f(y(p))}" y2="${f(y(p))}"/>` +
        `<text x="${W - right + 6}" y="${f(y(p) + 4)}">${p >= 100 ? p.toFixed(0) : p.toFixed(1)}</text>`;
    }
    const every = mobile ? 8 : 10;
    bars.forEach((r, k) => {
      const x = step * (k + 0.5);
      const top = y(Math.max(r.open, r.close));
      const h = Math.max(y(Math.min(r.open, r.close)) - top, 1);
      out +=
        `<g class="${r.close >= r.open ? "sg-up" : "sg-down"}">` +
        `<line x1="${f(x)}" x2="${f(x)}" y1="${f(y(r.high))}" y2="${f(y(r.low))}"/>` +
        `<rect x="${f(x - step * 0.32)}" y="${f(top)}" width="${f(step * 0.64)}" height="${f(h)}"/></g>`;
      if (k % every === 2) out += `<text x="${f(x)}" y="${H - 3}" text-anchor="middle">${md(r.date)}</text>`;
    });
    bars.forEach((r, k) => {
      const x = f(step * (k + 0.5));
      for (const dir of [1, -1]) {
        const hit = events.filter((e) => e.date === r.date && STRATEGIES[e.type].dir === dir);
        if (!hit.length) continue;
        const cy = dir > 0 ? y(r.low) + 16 : y(r.high) - 16;
        out +=
          `<g class="sg-mark ${dir > 0 ? "sg-long" : "sg-short"}">` +
          `<title>${md(r.date)} ${hit.map((e) => STRATEGIES[e.type].name).join("、")}</title>` +
          `<circle cx="${x}" cy="${f(cy)}" r="9"/><text x="${x}" y="${f(cy + 4)}" text-anchor="middle">${hit.length}</text></g>`;
      }
    });
    return (
      `<svg class="sg-chart" role="img" aria-label="日 K 線與近 20 日訊號位置" viewBox="0 0 ${W} ${H}">${out}</svg>` +
      '<div class="sg-legend"><span><i class="sg-dot-long"></i>偏多訊號（數字是當天幾個）</span>' +
      '<span><i class="sg-dot-short"></i>偏空訊號</span></div>'
    );
  }

  const dirTag = (t) =>
    STRATEGIES[t].dir > 0 ? '<span class="sg-dir sg-dir-long">多</span>' : '<span class="sg-dir sg-dir-short">空</span>';
  const badge = (v) => `<span class="sg-badge sg-${v}">${VERDICT_LABEL[v]}</span>`;
  const nameHtml = (t) => `${dirTag(t)}<a href="${STRATEGIES[t].href}">${STRATEGIES[t].name}</a>`;

  function html(ctx) {
    const { data, id, history, backtest, momentum, hold, mobile, width } = ctx;
    const { events, now } = collect(data, id);
    const last = data.dates[data.dates.length - 1];
    const hasStats = !!(backtest || momentum);
    const st = {};
    for (const t of new Set(events.map((e) => e.type))) st[t] = stats(t, hold, backtest, momentum);

    const head =
      '<div class="card-title sg-title"><span>訊號總覽</span>' +
      (hasStats && events.length
        ? '<div class="sg-holds" role="group" aria-label="回測持有天數"><span>持有</span>' +
          HOLDS.map(
            (h) =>
              `<button type="button" class="chip${h === hold ? " active" : ""}" data-hold="${h}" aria-pressed="${h === hold}">${h} 日</button>`,
          ).join("") +
          "</div>"
        : "") +
      "</div>";

    if (!events.length) {
      return head + `<p class="sg-empty">${md(data.dates[0])}～${md(last)} 這 ${data.dates.length} 個交易日沒有觸發任何策略。</p>`;
    }

    const up = now.filter((t) => STRATEGIES[t].dir > 0).length;
    const count = (v) => now.filter((t) => st[t].verdict === v).length;
    const summary =
      `<div class="sg-summary"><strong>${md(last)} ` +
      (now.length ? `符合 ${now.length} 個策略：偏多 ${up}、偏空 ${now.length - up}` : "沒有符合的策略") +
      "</strong>" +
      (hasStats && now.length
        ? "<span>歷史成績</span>" +
          ["win", "even", "lose", "few"].map((v) => `<span>${VERDICT_LABEL[v]} <b>${count(v)}</b></span>`).join("")
        : "") +
      "</div>";

    const close = new Map(history.map((r) => [r.date, r.close]));
    const lastClose = history.length ? history[history.length - 1].close : null;
    const since = (d) => {
      if (d === last) return '<span class="sg-muted">剛觸發</span>';
      const c = d && close.get(d);
      if (!c || !lastClose) return '<span class="sg-muted">—</span>';
      const v = lastClose / c - 1;
      return `<span class="${cls(v)}">${signed(v, 1)}</span>`;
    };
    const dateText = (d) => (d ? md(d) : `${md(data.dates[0])} 以前`);
    const win = (s) => (s.win == null ? "—" : (s.win * 100).toFixed(0) + "%");
    const ex = (s) => (s.excess == null ? "—" : `<span class="${cls(s.excess)}">${signed(s.excess, 2)}</span>`);
    const sample = (s) => `${s.n ? s.n.toLocaleString("en-US") + " 筆" : "無回測資料"}${s.since ? `・${s.since} 起` : ""}`;

    let list;
    if (mobile) {
      let cur;
      list = '<div class="sg-list">';
      for (const e of events) {
        const s = st[e.type];
        if (e.date !== cur) {
          list += `<div class="sg-day"><b>${dateText(e.date)}</b><span>${e.date && e.date !== last ? "之後 " : ""}${since(e.date)}</span></div>`;
          cur = e.date;
        }
        list +=
          `<div class="sg-item"><div class="sg-name">${nameHtml(e.type)}${hasStats ? badge(s.verdict) : ""}</div>` +
          (hasStats
            ? `<div class="sg-sub"><span>勝率 <b>${win(s)}</b>　淨超額 <b>${ex(s)}</b></span><span>${sample(s)}</span></div>`
            : "") +
          "</div>";
      }
      list += "</div>";
    } else {
      list =
        '<div class="table-container"><table class="sg-table"><thead><tr><th scope="col">觸發日</th><th scope="col">策略</th>' +
        '<th scope="col" class="sg-num">當天收盤</th><th scope="col" class="sg-num">觸發後漲跌</th>' +
        (hasStats
          ? '<th scope="col" class="sg-num">勝率</th><th scope="col" class="sg-num">淨超額</th><th scope="col" class="sg-num">歷史成績</th>'
          : "") +
        "</tr></thead><tbody>" +
        events
          .map((e) => {
            const s = st[e.type];
            const c = e.date && close.get(e.date);
            return (
              `<tr><td><b>${dateText(e.date)}</b></td>` +
              `<td><div class="sg-name">${nameHtml(e.type)}</div>${hasStats ? `<div class="sg-sub">${sample(s)}</div>` : ""}</td>` +
              `<td class="sg-num">${c || "—"}</td><td class="sg-num">${since(e.date)}</td>` +
              (hasStats
                ? `<td class="sg-num">${win(s)}</td><td class="sg-num">${ex(s)}</td><td class="sg-num">${badge(s.verdict)}</td>`
                : "") +
              "</tr>"
            );
          })
          .join("") +
        "</tbody></table></div>";
    }

    const note = hasStats
      ? "勝率與淨超額是「這個策略過去所有股票」的成績，不是這檔股票的。隔日開盤進場、扣成本，淨超額＝比全市場平均多賺或少賺多少，" +
        `在 ±${EVEN * 100}% 以內算差不多，少於 ${MIN_N} 筆算樣本不足。小哥策略固定看當沖，均值回歸固定看它自己的出場規則。`
      : "回測成績暫時載入不到，先只列出訊號。";
    return (
      head +
      summary +
      chartSvg(history, events, mobile, width) +
      list +
      `<p class="sg-note">${note}觸發後漲跌以收盤價計算，未還原權息。過去表現不代表未來。</p>`
    );
  }

  const CSS =
    ".sg-title{justify-content:space-between}" +
    ".sg-holds{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:400;color:var(--text-muted)}" +
    ".sg-holds .chip{min-height:32px;font-weight:600}" +
    ".sg-summary{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 28px;padding:14px 16px;margin-bottom:var(--s4);border-radius:10px;background:var(--surface-2);color:var(--text-muted);font-size:13px}" +
    ".sg-summary strong{font-size:15px;font-weight:600;color:var(--text)}" +
    ".sg-summary span{white-space:nowrap}" +
    ".sg-summary b,.sg-sub b,.sg-day b,.sg-table td b{font-family:var(--font-num);font-size:15px;font-weight:600;color:var(--text)}" +
    ".sg-chart{display:block;width:100%;height:auto;font-family:var(--font-num);font-size:12px}" +
    ".sg-chart text{fill:var(--text-muted)}.sg-chart .sg-grid{stroke:var(--border)}" +
    ".sg-up line{stroke:var(--up)}.sg-up rect{fill:var(--up)}.sg-down line{stroke:var(--down)}.sg-down rect{fill:var(--down)}" +
    ".sg-long circle,.sg-dot-long{fill:var(--accent);background:var(--accent)}.sg-short circle,.sg-dot-short{fill:var(--series-2);background:var(--series-2)}" +
    ".sg-chart .sg-mark text{fill:var(--bg);font-weight:700}" +
    ".sg-legend{display:flex;flex-wrap:wrap;gap:6px 18px;margin:var(--s3) 0 var(--s4);font-size:12px;color:var(--text-muted)}" +
    ".sg-legend span{display:inline-flex;align-items:center;gap:6px}.sg-legend i{width:12px;height:12px;border-radius:50%}" +
    ".sg-num{text-align:right}.sg-table td{font-variant-numeric:tabular-nums}.sg-table td.sg-num{font-size:15px}" +
    ".sg-name{display:flex;align-items:center;gap:8px;font-family:var(--font)}.sg-name a{color:var(--text);font-weight:600}" +
    ".sg-name .sg-badge{margin-left:auto}" +
    ".sg-dir{padding:0 7px;border-radius:4px;font-size:12px;font-weight:600;line-height:20px}" +
    ".sg-dir-long{color:var(--up);background:var(--up-soft)}.sg-dir-short{color:var(--down);background:var(--down-soft)}" +
    ".sg-sub{margin-top:2px;font-family:var(--font);font-size:12px;color:var(--text-muted)}" +
    ".sg-badge{display:inline-block;padding:1px 10px;border:1px solid var(--border-strong);border-radius:999px;font-family:var(--font);font-size:12px;font-weight:600;white-space:nowrap;color:var(--text-muted)}" +
    ".sg-win{color:var(--accent);background:var(--accent-soft);border-color:var(--accent)}.sg-even{color:var(--text)}" +
    ".sg-lose{color:var(--text);background:var(--border);border-color:var(--border)}" +
    ".sg-muted,.sg-empty{color:var(--text-muted)}.sg-empty{margin:0}" +
    ".sg-note{margin:var(--s4) 0 0;font-size:12px;line-height:1.7;color:var(--text-muted)}" +
    ".sg-list{display:flex;flex-direction:column;gap:10px}" +
    ".sg-day{display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-radius:8px;background:var(--surface-2);font-size:13px;color:var(--text-muted)}" +
    ".sg-item{padding:0 2px 10px;border-bottom:1px solid var(--border)}.sg-item .sg-sub{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:0 8px;margin-top:6px}" +
    "@media(max-width:760px){.sg-holds .chip{min-height:44px}.sg-summary{gap:8px 16px}}";

  // el 是個股頁預留的隱藏卡片；任何一份資料載不到都不影響頁面其他部分。
  async function mount(el, { id, market, history }) {
    if (!/^(?!00)\d{4}$/.test(id)) return; // 策略只掃普通股
    const load = (p) => root.UIData.loadJSON(root.UIData.dataUrl(p), { retries: 0 }).catch(() => null);
    const [data, backtest, momentum] = await Promise.all([
      load(`${market}/stock_signals.json`),
      load("backtest.json"),
      load("momentum_backtest.json"),
    ]);
    if (!data || !data.dates || !data.dates.length || !el.isConnected) return;
    if (!document.getElementById("stock-signals-css")) {
      const s = document.createElement("style");
      s.id = "stock-signals-css";
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    const mq = root.matchMedia("(max-width: 760px)");
    let hold = 20;
    const draw = () => {
      const cs = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      el.innerHTML = html({ data, id, history, backtest, momentum, hold, mobile: mq.matches, width });
    };
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-hold]");
      if (!b) return;
      hold = Number(b.dataset.hold);
      draw();
      el.querySelector(`[data-hold="${hold}"]`).focus();
    });
    mq.addEventListener("change", draw);
    el.hidden = false; // 先顯示才量得到寬度
    draw();
  }

  const api = { STRATEGIES, HOLDS, verdict, stats, collect, chartSvg, html, mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.StockSignals = api;
})(typeof window !== "undefined" ? window : globalThis);
