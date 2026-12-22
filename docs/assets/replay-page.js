// K 棒回放頁面：選題、圖表、下單面板、報告與練習紀錄。計算都在 replay.js。
(function () {
  "use strict";

  const SETTINGS_KEY = "replay_settings_v1";
  const HISTORY_KEY = "replay_history_v1";
  const HISTORY_MAX = 50;
  const MIN_TURNOVER = 3e7; // 抽題只抽日均成交值 3,000 萬以上，避開沒量的股票
  const MAX_TRIES = 12;
  const MARKET_LABEL = { twse: "上市", tpex: "上櫃" };

  const R = window.Replay;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const fmtInt = (v) => Math.round(v).toLocaleString("en-US");
  const fmtPrice = (v) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtPct = (v, d = 2) => (v == null ? "—" : (v > 0 ? "+" : "") + (v * 100).toFixed(d) + "%");
  const signClass = (v) => (v > 0 ? "price-up" : v < 0 ? "price-down" : "");
  const signed = (v) => (v > 0 ? "+" : "") + fmtInt(v);

  let mode = "blind";
  let dir = 1;
  let stocks = null;
  const adjCache = {};
  let game = null; // { id, name, market, blind, session, realBars, scale, adjusted }
  let chart = null, candles = null, volume = null, maLines = [], priceLines = [], resizer = null;
  let timer = null;
  let loading = false;

  // ---- 資料 ----------------------------------------------------------------
  async function loadStocks() {
    if (stocks) return stocks;
    stocks = await UIData.loadJSON(UIData.dataUrl("stock_info.json"));
    $("stock-datalist").innerHTML = Object.entries(stocks)
      .filter(([, v]) => MARKET_LABEL[v.type])
      .map(([id, v]) => `<option value="${esc(id)}">${esc(v.name)}</option>`)
      .join("");
    return stocks;
  }

  function loadAdj(market) {
    if (!adjCache[market]) {
      adjCache[market] = UIData.loadJSON(UIData.dataUrl(`${market}/adj_factor.json`))
        .then((d) => d.events || {})
        .catch(() => {
          delete adjCache[market]; // 下一局再試
          return null;
        });
    }
    return adjCache[market];
  }

  const loadHistory = (market, id) => UIData.loadJSON(UIData.dataUrl(`${market}/stock_history/${encodeURIComponent(id)}.json`));

  function resolveStock(input) {
    const q = input.trim().toUpperCase();
    if (!q) return null;
    const ids = Object.keys(stocks).filter((id) => MARKET_LABEL[stocks[id].type]);
    return ids.find((id) => id.toUpperCase() === q) || ids.find((id) => String(stocks[id].name).toUpperCase() === q) || null;
  }

  async function randomStock(market, length) {
    const pool = Object.keys(stocks).filter(
      (id) => /^[1-9]\d{3}$/.test(id) && (market === "all" ? MARKET_LABEL[stocks[id].type] : stocks[id].type === market),
    );
    let networkError = null;
    for (let i = 0; i < MAX_TRIES && pool.length; i++) {
      const id = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      try {
        const raw = await loadHistory(stocks[id].type, id);
        if (R.avgTurnover(raw) >= MIN_TURNOVER && R.pickStart(R.prepareBars(raw), length) != null) return { id, raw };
      } catch (e) {
        if (e.status !== 404) networkError = e;
      }
    }
    throw new Error(networkError ? "資料載入失敗，請稍後再試" : "這次沒抽到資料足夠的股票，請再按一次，或縮短回放長度");
  }

  // ---- 開局 ----------------------------------------------------------------
  function readSettings() {
    return {
      mode,
      market: $("f-market").value,
      stock: $("f-stock").value,
      date: $("f-date").value,
      length: Number($("f-length").value),
      cash: Number($("f-cash").value.replace(/[,\s]/g, "")),
      fill: $("f-fill").value,
      discount: Number($("f-discount").value),
    };
  }

  async function start() {
    if (loading) return;
    const set = readSettings();
    const msg = $("setup-msg");
    msg.textContent = "";
    if (!(set.cash >= 10000 && set.cash <= 1e10)) return void (msg.textContent = "起始資金請填 1 萬元以上");
    if (!(set.discount > 0 && set.discount <= 10)) return void (msg.textContent = "手續費折數請填 0.1 到 10");
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(set));
    } catch (e) { /* storage unavailable */ }

    loading = true;
    $("start-btn").disabled = $("again-btn").disabled = true;
    $("start-btn").textContent = "載入中…";
    try {
      await loadStocks();
      let id, raw;
      if (mode === "pick") {
        id = resolveStock(set.stock);
        if (!id) throw new Error("找不到這檔上市櫃股票，請輸入完整代號或名稱");
        try {
          raw = await loadHistory(stocks[id].type, id);
        } catch (e) {
          throw new Error(e.status === 404 ? "這檔股票沒有歷史 K 線資料" : "資料載入失敗，請稍後再試");
        }
      } else {
        ({ id, raw } = await randomStock(set.market, set.length));
      }
      const market = stocks[id].type;
      const events = await loadAdj(market);
      const realBars = R.prepareBars(raw, events && events[id]);
      const startIndex = R.pickStart(realBars, set.length, { date: mode === "pick" ? set.date : "" });
      if (startIndex == null) throw new Error(`這檔只有 ${realBars.length} 根 K 棒，不夠回放 ${set.length} 根（另需 ${R.WARMUP} 根暖身），請縮短長度`);
      const blind = mode === "blind";
      const bars = blind ? R.normalize(realBars, startIndex, 100) : realBars;
      game = {
        id, name: stocks[id].name, market, blind, revealed: !blind, realBars, adjusted: !!events,
        scale: bars[startIndex].close / realBars[startIndex].close,
        session: R.createSession({
          bars, start: startIndex, length: set.length, cash: set.cash,
          feeDiscount: set.discount / 10, tax: R.taxRate(id), fill: set.fill,
        }),
      };
      open();
    } catch (e) {
      msg.textContent = e && e.message && !/^HTTP|fetch/i.test(e.message) ? e.message : "資料載入失敗，請稍後再試";
      showSetup();
    } finally {
      loading = false;
      $("start-btn").disabled = $("again-btn").disabled = false;
      $("start-btn").textContent = "開始回放";
    }
  }

  function showSetup() {
    pause();
    $("setup").hidden = false;
    $("play").hidden = true;
    $("report").hidden = true;
  }

  function open() {
    $("setup").hidden = true;
    $("report").hidden = true;
    $("play").hidden = false;
    $("panel").hidden = false;
    $("play-grid").classList.remove("solo");
    $("controls").hidden = $("key-hint").hidden = false;
    $("log").innerHTML = "";
    $("o-stop").value = $("o-target").value = $("o-qty").value = "";
    message("");
    setDir(1);
    buildChart();
    refresh();
    $("play").scrollIntoView({ block: "start" });
  }

  // ---- 圖表 ----------------------------------------------------------------
  // 盲測時 X 軸用假日期（從 1970 起一天一根），標籤改成相對起點的第幾根。
  const timeOf = (i) => (game.revealed ? Date.parse(game.realBars[i].date) / 1000 : i * 86400);
  function timeLabel(t) {
    if (game.revealed) return new Date(t * 1000).toISOString().slice(0, 10);
    const n = Math.round(t / 86400) - game.session.state.start;
    return n > 0 ? `第 ${n} 根` : n === 0 ? "起點" : String(n);
  }

  function buildChart() {
    if (resizer) resizer.disconnect();
    if (chart) chart.remove();
    chart = resizer = null;
    priceLines = [];
    const box = $("chart");
    box.replaceChildren();
    if (!window.LightweightCharts) {
      UIData.renderState(box, "error", { message: "圖表元件載入失敗，請重新整理頁面。", onRetry: () => location.reload() });
      return;
    }
    const c = ChartTheme.colors();
    chart = LightweightCharts.createChart(box, {
      width: box.clientWidth,
      height: box.clientHeight,
      layout: { background: { type: "solid", color: "transparent" }, textColor: c.tick },
      grid: { vertLines: { visible: false }, horzLines: { color: c.gridH } },
      rightPriceScale: { borderVisible: false },
      localization: { timeFormatter: timeLabel },
      timeScale: { borderVisible: false, rightOffset: 4, tickMarkFormatter: (t) => (game.revealed ? timeLabel(t).slice(2) : timeLabel(t)) },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    });
    candles = chart.addCandlestickSeries({ upColor: c.up, downColor: c.down, borderVisible: false, wickUpColor: c.up, wickDownColor: c.down });
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.25 } });
    volume = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "", lastValueVisible: false, priceLineVisible: false });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    const bars = chartBars();
    const upto = game.session.state.index;
    maLines = [[5, c.seriesA], [20, c.seriesB], [60, c.seriesC]].map(([n, color]) => ({
      n,
      color,
      values: R.movingAverage(bars, n),
      series: chart.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }),
    }));
    const idx = Array.from({ length: upto + 1 }, (_, i) => i);
    candles.setData(idx.map((i) => candleAt(bars, i)));
    volume.setData(idx.map((i) => volumeAt(bars, i, c)));
    maLines.forEach((m) => m.series.setData(idx.filter((i) => m.values[i] != null).map((i) => ({ time: timeOf(i), value: m.values[i] }))));
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, upto - (box.clientWidth < 500 ? 45 : 80)), to: upto + 4 });
    chart.subscribeCrosshairMove((p) => {
      const i = p && p.logical != null ? Math.round(p.logical) : null;
      renderOhlc(i != null && i >= 0 && i <= game.session.state.index ? i : game.session.state.index);
    });
    resizer = new ResizeObserver(() => chart && chart.applyOptions({ width: box.clientWidth, height: box.clientHeight }));
    resizer.observe(box);
  }

  const chartBars = () => (game.revealed ? game.realBars : game.session.state.bars);
  const candleAt = (bars, i) => ({ time: timeOf(i), open: bars[i].open, high: bars[i].high, low: bars[i].low, close: bars[i].close });
  const volumeAt = (bars, i, c) => ({ time: timeOf(i), value: bars[i].volume, color: (bars[i].close >= bars[i].open ? c.up : c.down) + (/^#[0-9a-f]{6}$/i.test(c.up) ? "88" : "") });

  function appendBar() {
    if (!chart) return;
    const i = game.session.state.index, bars = chartBars(), c = ChartTheme.colors();
    candles.update(candleAt(bars, i));
    volume.update(volumeAt(bars, i, c));
    maLines.forEach((m) => m.values[i] != null && m.series.update({ time: timeOf(i), value: m.values[i] }));
  }

  function drawMarks() {
    if (!chart) return;
    const s = game.session.state, c = ChartTheme.colors();
    candles.setMarkers(
      s.fills.map((f) => ({
        time: timeOf(f.i),
        position: f.side > 0 ? "belowBar" : "aboveBar",
        shape: f.side > 0 ? "arrowUp" : "arrowDown",
        color: f.kind === "entry" ? c.seriesA : c.seriesC,
        text: f.kind === "entry" ? (f.side > 0 ? "多" : "空") : f.reason === "停損" || f.reason === "停利" ? f.reason : "平",
      })),
    );
    priceLines.forEach((l) => candles.removePriceLine(l));
    priceLines = [];
    const add = (price, color, title) => {
      if (price != null) priceLines.push(candles.createPriceLine({ price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title }));
    };
    if (s.pos) {
      add(s.avg, c.tick, "成本");
      add(s.stop, c.down, "停損");
      add(s.target, c.up, "停利");
    }
  }

  function renderOhlc(i) {
    const bars = chartBars(), b = bars[i], prev = bars[i - 1];
    const chg = prev ? b.close / prev.close - 1 : null;
    const ma = maLines
      .filter((m) => m.values[i] != null)
      .map((m) => `<span style="color:${m.color}">MA${m.n} ${fmtPrice(m.values[i])}</span>`)
      .join(" ");
    $("ohlc").innerHTML =
      `${esc(timeLabel(timeOf(i)))}　開 <b>${fmtPrice(b.open)}</b> 高 <b>${fmtPrice(b.high)}</b> 低 <b>${fmtPrice(b.low)}</b> 收 <b>${fmtPrice(b.close)}</b> ` +
      `<span class="${signClass(chg)}">${fmtPct(chg)}</span> 量 <b>${fmtInt(b.volume / 1000)}</b> 張<br>${ma}`;
  }

  // ---- 面板 ----------------------------------------------------------------
  const levelValue = (id) => ($(id).value === "" ? null : Number($(id).value));

  function message(text, bad) {
    $("order-msg").textContent = text;
    $("order-msg").className = "msg" + (bad ? " bad" : "");
  }

  function setDir(d) {
    dir = d;
    document.querySelectorAll("#dir-seg button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.dir) === d)));
    updateOrderButton();
  }

  function updateOrderButton() {
    if (!game) return;
    const s = game.session.state;
    const q = Math.floor(Number($("o-qty").value));
    const verb = (s.pos ? "加碼" : "") + (dir > 0 ? "做多" : "放空");
    $("order-btn").textContent = q > 0 ? `${verb} ${fmtInt(q)} 股` : verb;
  }

  function refresh() {
    const s = game.session.state;
    const eq = game.session.equityNow(), unreal = game.session.unrealized();
    $("symbol").textContent = game.revealed ? `${game.id} ${game.name}` : "神秘台股";
    $("blind-tag").hidden = !game.blind;
    const played = s.index - s.start, total = s.end - s.start;
    $("progress-text").textContent = `第 ${played} / ${total} 根`;
    $("progress-bar").style.width = (played / total) * 100 + "%";
    renderOhlc(s.index);
    $("a-equity").textContent = fmtInt(eq);
    const ret = eq / s.initialCash - 1;
    $("a-ret").textContent = fmtPct(ret);
    $("a-ret").className = signClass(ret);
    // 放空賣出的錢不能再拿來用，可用金額要扣掉
    $("a-cash").textContent = fmtInt(Math.max(0, eq - Math.abs(s.pos) * s.bars[s.index].close));
    $("a-unreal").textContent = s.pos ? signed(unreal) : "—";
    $("a-unreal").className = signClass(unreal);

    $("position").hidden = !s.pos;
    if (s.pos) {
      const r = unreal / (Math.abs(s.pos) * s.avg);
      $("pos-text").innerHTML =
        `<b>${s.pos > 0 ? "多單" : "空單"} ${fmtInt(Math.abs(s.pos))} 股</b>　成本 ${fmtPrice(s.avg)}　<span class="${signClass(r)}">${fmtPct(r)}</span><br>` +
        `停損 ${s.stop == null ? "未設定" : fmtPrice(s.stop)}　停利 ${s.target == null ? "未設定" : fmtPrice(s.target)}`;
      if (dir !== Math.sign(s.pos)) setDir(Math.sign(s.pos));
    }
    document.querySelectorAll("#dir-seg button").forEach((b) => (b.disabled = !!s.pos && Number(b.dataset.dir) !== Math.sign(s.pos)));
    $("levels-btn").hidden = !s.pos;
    const p = s.pending;
    $("pending").hidden = !p;
    if (p)
      $("pending-text").textContent =
        p.type === "enter" ? `下一根開盤${p.dir > 0 ? "做多" : "放空"} ${fmtInt(p.qty)} 股` : `下一根開盤平倉 ${p.fraction * 100}%`;
    updateOrderButton();
    drawMarks();
  }

  function logEvents(events) {
    const s = game.session.state;
    for (const e of events) {
      if (e.type === "done") continue;
      const li = document.createElement("li");
      li.textContent =
        `第 ${s.index - s.start} 根　` +
        (e.type === "fill" ? `${e.reason}：${e.side > 0 ? "買" : "賣"} ${fmtInt(e.qty)} 股 @ ${fmtPrice(e.price)}` : e.text);
      $("log").prepend(li);
    }
    const last = events.filter((e) => e.type !== "done").pop();
    if (last) message($("log").firstChild.textContent, last.type === "reject");
    else message("");
  }

  // ---- 操作 ----------------------------------------------------------------
  const playing = () => game && !game.session.state.done && !$("play").hidden;

  function next() {
    if (!playing()) return;
    const s = game.session.state;
    const had = s.pos, before = s.index;
    const events = game.session.step();
    if (s.index > before) appendBar();
    logEvents(events);
    if (had && !s.pos) $("o-stop").value = $("o-target").value = "";
    if (events.some((e) => e.type === "reject" || e.reason === "停損" || e.reason === "停利")) pause();
    if (s.done) finish();
    else refresh();
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    $("play-btn").textContent = "自動播放";
  }

  function togglePlay() {
    if (timer) return pause();
    if (!playing()) return;
    timer = setInterval(next, Number($("speed").value));
    $("play-btn").textContent = "暫停";
  }

  function act(result) {
    if (!result.ok) message(result.error, true);
    else if (result.events && result.events.length) logEvents(result.events);
    else message("");
    refresh();
  }

  function bind() {
    $("setup-form").addEventListener("submit", (e) => {
      e.preventDefault();
      start();
    });
    $("mode-seg").addEventListener("click", (e) => {
      const b = e.target.closest("[data-mode]");
      if (b) setMode(b.dataset.mode);
    });
    $("f-cash").addEventListener("blur", () => {
      const v = Number($("f-cash").value.replace(/[,\s]/g, ""));
      if (v > 0) $("f-cash").value = fmtInt(v);
    });
    $("next-btn").addEventListener("click", () => {
      pause();
      next();
    });
    $("play-btn").addEventListener("click", togglePlay);
    $("speed").addEventListener("change", () => {
      if (!timer) return;
      pause();
      togglePlay();
    });
    $("end-btn").addEventListener("click", () => {
      if (!playing()) return;
      const events = [];
      game.session.finish(events);
      logEvents(events);
      finish();
    });
    $("dir-seg").addEventListener("click", (e) => {
      const b = e.target.closest("[data-dir]");
      if (b && !b.disabled) setDir(Number(b.dataset.dir));
    });
    $("stop-chips").addEventListener("click", (e) => {
      const b = e.target.closest("[data-stop]");
      if (!b) return;
      const s = game.session.state;
      $("o-stop").value = (s.bars[s.index].close * (1 - dir * Number(b.dataset.stop))).toFixed(2);
    });
    $("qty-chips").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const s = game.session.state, price = s.bars[s.index].close;
      let q;
      if (b.dataset.risk) {
        const stop = levelValue("o-stop");
        if (stop == null) return message("先填停損價，才能依風險計算股數", true);
        q = game.session.qtyForRisk(dir, stop, Number(b.dataset.risk));
        if (!q) return message(dir > 0 ? "做多的停損價要低於現價" : "放空的停損價要高於現價", true);
      } else {
        q = Math.min(game.session.maxQty(dir), Math.floor((game.session.equityNow() * Number(b.dataset.size)) / price));
        if (!q) return message("可用資金不足", true);
      }
      message("");
      $("o-qty").value = q;
      updateOrderButton();
    });
    $("o-qty").addEventListener("input", updateOrderButton);
    $("order-btn").addEventListener("click", () => {
      if (playing()) act(game.session.enter(dir, Number($("o-qty").value), levelValue("o-stop"), levelValue("o-target")));
    });
    $("levels-btn").addEventListener("click", () => {
      if (!playing()) return;
      const r = game.session.setLevels(levelValue("o-stop"), levelValue("o-target"));
      act(r);
      if (r.ok) message("已更新停損停利");
    });
    $("position").addEventListener("click", (e) => {
      const b = e.target.closest("[data-exit]");
      if (b && playing()) act(game.session.exit(Number(b.dataset.exit)));
    });
    $("cancel-btn").addEventListener("click", () => {
      game.session.cancel();
      refresh();
    });
    $("again-btn").addEventListener("click", start);
    $("settings-btn").addEventListener("click", () => {
      showSetup();
      $("setup").scrollIntoView({ block: "start" });
    });
    $("clear-btn").addEventListener("click", () => {
      try {
        localStorage.removeItem(HISTORY_KEY);
      } catch (e) { /* storage unavailable */ }
      renderHistory();
    });
    document.addEventListener("keydown", (e) => {
      if (!playing() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest && e.target.closest("input, select, textarea, [role=dialog]")) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        pause();
        next();
      } else if (e.key === "p" || e.key === "P") togglePlay();
    });
  }

  // ---- 報告 ----------------------------------------------------------------
  function finish() {
    pause();
    const s = game.session.state;
    const r = R.report(s);
    game.revealed = true;
    $("panel").hidden = $("controls").hidden = $("key-hint").hidden = true;
    $("play-grid").classList.add("solo");
    buildChart();
    refresh();
    $("report").hidden = false;
    renderReport(s, r);
    saveHistory(r);
    renderHistory();
    $("report").scrollIntoView({ block: "start" });
  }

  function renderReport(s, r) {
    const d = (i) => game.realBars[i].date;
    $("reveal").innerHTML =
      `${game.blind ? "答案揭曉：" : ""}<a class="stock-link" href="stock?id=${encodeURIComponent(game.id)}">${esc(game.id)} ${esc(game.name)}</a>` +
      `（${MARKET_LABEL[game.market]}），${d(s.start)} 到 ${d(s.index)}，共 ${r.barsPlayed} 根。` +
      (game.adjusted ? "" : "除權息資料載入失敗，這一局的價格未還原。");
    const items = [
      ["報酬率", fmtPct(r.ret), r.ret],
      ["同期買進持有", fmtPct(r.benchmark), r.benchmark],
      ["損益（元）", signed(r.pnl), r.pnl],
      ["最大回撤", fmtPct(r.mdd), 0],
      ["交易次數", String(r.trades), 0],
      ["勝率", r.winRate == null ? "—" : (r.winRate * 100).toFixed(0) + "%", 0],
      ["獲利單平均", fmtPct(r.avgWin, 1), 0],
      ["虧損單平均", fmtPct(r.avgLoss, 1), 0],
      ["獲利因子", r.profitFactor == null ? "—" : r.profitFactor === Infinity ? "沒有虧損" : r.profitFactor.toFixed(2), 0],
      ["平均 R", r.avgR == null ? "—" : r.avgR.toFixed(2) + " R", 0],
      ["平均持有", r.avgBars == null ? "—" : r.avgBars.toFixed(1) + " 根", 0],
    ];
    $("report-stats").innerHTML = items
      .map(([k, v, sign]) => `<div class="stat-item"><span class="stat-label">${k}</span><span class="stat-value ${signClass(sign)}">${v}</span></div>`)
      .join("");

    const notes = [];
    if (!r.trades) notes.push("這一局沒有出手。");
    else {
      const diff = (r.ret - r.benchmark) * 100;
      notes.push(`比同期買進持有${diff >= 0 ? "多" : "少"} ${Math.abs(diff).toFixed(2)} 個百分點。`);
      notes.push(r.noStop ? `${r.trades} 筆交易中有 ${r.noStop} 筆從頭到尾沒設停損。` : "每一筆都有設停損。");
      if (r.widened) notes.push(`持有期間把停損往外移或取消了 ${r.widened} 次。`);
      const gaveBack = s.trades.filter((t) => t.pnl <= 0 && t.mfe >= 0.05).length;
      if (gaveBack) notes.push(`有 ${gaveBack} 筆曾經浮盈 5% 以上，最後以虧損出場。`);
    }
    $("review").innerHTML = notes.map((n) => `<li>${n}</li>`).join("");

    drawCurve(s);
    const k = game.scale;
    $("trades").innerHTML = s.trades.length
      ? `<table><thead><tr><th>方向</th><th>進場</th><th>出場</th><th class="num">股數</th><th class="num">進場價</th><th class="num">出場價</th><th class="num">損益</th><th class="num">報酬</th><th class="num">R</th><th class="num">最大浮盈</th><th class="num">最大浮虧</th><th>出場原因</th></tr></thead><tbody>` +
        s.trades
          .map(
            (t) =>
              `<tr><td>${t.dir > 0 ? "多" : "空"}</td><td>${d(t.entryIndex)}</td><td>${d(t.exitIndex)}</td><td class="num">${fmtInt(t.qty)}</td>` +
              `<td class="num">${fmtPrice(t.entryPrice / k)}</td><td class="num">${fmtPrice(t.exitPrice / k)}</td>` +
              `<td class="num ${signClass(t.pnl)}">${signed(t.pnl)}</td><td class="num ${signClass(t.pnl)}">${fmtPct(t.pnlPct)}</td>` +
              `<td class="num">${t.r == null ? "—" : t.r.toFixed(2)}</td><td class="num">${fmtPct(t.mfe, 1)}</td><td class="num">${fmtPct(t.mae, 1)}</td><td>${t.reason}</td></tr>`,
          )
          .join("") +
        "</tbody></table>" +
        (game.blind ? '<p class="hint">價格已換回真實價位；盲測時起點收盤價換算為 100，所以股數與損益是以換算後的價格計算。</p>' : "")
      : '<p class="hint">沒有交易。</p>';
  }

  function drawCurve(s) {
    const mine = s.equity.map((e) => e.value / s.initialCash - 1);
    const base = s.bars[s.start].close;
    const bench = s.equity.map((e) => s.bars[e.i].close / base - 1);
    const c = ChartTheme.colors();
    const W = $("curve").clientWidth || $("main").clientWidth || 720, H = 220, L = 52, P = 10;
    let lo = Math.min(0, ...mine, ...bench), hi = Math.max(0, ...mine, ...bench);
    if (hi - lo < 0.01) {
      hi += 0.005;
      lo -= 0.005;
    }
    const x = (i) => L + (i / Math.max(1, mine.length - 1)) * (W - L - P);
    const y = (v) => P + ((hi - v) / (hi - lo)) * (H - 2 * P);
    const pts = (a) => a.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    $("curve").setAttribute("viewBox", `0 0 ${W} ${H}`);
    $("curve").innerHTML =
      [hi, 0, lo]
        .filter((v, i, a) => i === 1 || Math.abs(y(v) - y(0)) > 14)
        .map((v) => `<line x1="${L}" x2="${W - P}" y1="${y(v)}" y2="${y(v)}" stroke="${c.gridH}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="${c.tick}">${(v * 100).toFixed(1)}%</text>`)
        .join("") +
      `<polyline points="${pts(bench)}" fill="none" stroke="${c.tick}" stroke-width="1.5" stroke-dasharray="4 3"/>` +
      `<polyline points="${pts(mine)}" fill="none" stroke="${c.seriesA}" stroke-width="2"/>`;
  }

  // ---- 練習紀錄 ------------------------------------------------------------
  function readHistory() {
    try {
      const v = JSON.parse(localStorage.getItem(HISTORY_KEY));
      return Array.isArray(v) ? v : [];
    } catch (e) {
      return [];
    }
  }

  function saveHistory(r) {
    const s = game.session.state;
    const row = {
      at: new Date().toISOString(), id: game.id, name: game.name, blind: game.blind,
      from: game.realBars[s.start].date, to: game.realBars[s.index].date,
      ret: r.ret, benchmark: r.benchmark, mdd: r.mdd, trades: r.trades, winRate: r.winRate,
    };
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify([row, ...readHistory()].slice(0, HISTORY_MAX)));
    } catch (e) { /* storage unavailable */ }
  }

  function renderHistory() {
    const rows = readHistory();
    $("history").hidden = !rows.length;
    if (!rows.length) return;
    const avg = rows.reduce((a, x) => a + x.ret, 0) / rows.length;
    const beat = rows.filter((x) => x.ret > x.benchmark).length;
    $("history-summary").textContent = `最近 ${rows.length} 局：平均報酬 ${fmtPct(avg)}，${beat} 局贏過買進持有。最多保留 ${HISTORY_MAX} 局。`;
    $("history-table").innerHTML =
      `<table><thead><tr><th>股票</th><th>模式</th><th>期間</th><th class="num">報酬率</th><th class="num">買進持有</th><th class="num">最大回撤</th><th class="num">交易</th><th class="num">勝率</th></tr></thead><tbody>` +
      rows
        .map(
          (x) =>
            `<tr><td>${esc(x.id)} ${esc(x.name)}</td><td>${x.blind ? "盲測" : "指定"}</td><td>${esc(x.from)} ~ ${esc(x.to)}</td>` +
            `<td class="num ${signClass(x.ret)}">${fmtPct(x.ret)}</td><td class="num ${signClass(x.benchmark)}">${fmtPct(x.benchmark)}</td>` +
            `<td class="num">${fmtPct(x.mdd)}</td><td class="num">${Number(x.trades)}</td><td class="num">${x.winRate == null ? "—" : (x.winRate * 100).toFixed(0) + "%"}</td></tr>`,
        )
        .join("") +
      "</tbody></table>";
  }

  // ---- 初始化 --------------------------------------------------------------
  function setMode(m) {
    mode = m;
    document.querySelectorAll("#mode-seg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === m)));
    document.querySelectorAll("[data-only]").forEach((n) => (n.hidden = n.dataset.only !== m));
    $("mode-hint").textContent =
      m === "blind"
        ? "隨機抽一檔日均成交值 3,000 萬以上的個股與一段期間，隱藏名稱與日期，起點收盤價換算成 100，結束才揭曉。"
        : `先顯示起點前的 ${R.WARMUP} 根以上 K 棒，再從起點逐根播放。資料從 2026 年 1 月開始。`;
    if (m === "pick") loadStocks().catch(() => {});
  }

  function restore() {
    let v = {};
    try {
      v = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
    } catch (e) { /* storage unavailable */ }
    $("f-length").value = "60";
    if (["30", "60", "90", "120"].includes(String(v.length))) $("f-length").value = v.length;
    if (["all", "twse", "tpex"].includes(v.market)) $("f-market").value = v.market;
    if (["open", "close"].includes(v.fill)) $("f-fill").value = v.fill;
    if (v.stock) $("f-stock").value = v.stock;
    if (v.date) $("f-date").value = v.date;
    if (v.cash > 0) $("f-cash").value = fmtInt(v.cash);
    if (v.discount > 0) $("f-discount").value = v.discount;
    setMode(v.mode === "pick" ? "pick" : "blind");
  }

  // 後台改全站配色時，圖表要重畫才會換色
  window.addEventListener("site-theme-change", () => {
    if (!game || $("play").hidden) return;
    buildChart();
    refresh();
  });

  bind();
  restore();
  renderHistory();
})();
