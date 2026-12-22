// K 棒回放（docs/replay.html）的計算引擎：資料前處理、逐根撮合、停損停利、績效統計。
// 不碰 DOM，測試在 tests/ui/unit/replay.test.js。
(function (root) {
  "use strict";

  const FEE_RATE = 0.001425;
  const MIN_FEE = 20;
  const WARMUP = 60; // 開始前先給看的 K 棒數（足夠畫出 MA60）
  const LIMIT_PCT = 0.095; // 一價到底且漲跌超過此幅度，視為鎖漲跌停

  const isPrice = (v) => typeof v === "number" && isFinite(v) && v > 0;

  // events: adj_factor.json 的 [[date, factor, ...], ...]。事件日之前的價格乘上還原因子，
  // 除權息、減資、分割才不會在回放裡變成假跳空。
  function prepareBars(raw, events) {
    const evs = (events || []).filter((e) => isPrice(e[1]));
    return (raw || [])
      .filter((b) => b && [b.open, b.high, b.low, b.close].every(isPrice))
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .map((b) => {
        let f = 1;
        for (const e of evs) if (b.date < e[0]) f *= e[1];
        return { date: b.date, open: b.open * f, high: b.high * f, low: b.low * f, close: b.close * f, volume: b.volume || 0 };
      });
  }

  // 盲測用：把起點收盤價縮放成 100，看價位也猜不出是哪一檔。
  function normalize(bars, startIndex, base) {
    const k = (base || 100) / bars[startIndex].close;
    return bars.map((b) => Object.assign({}, b, { open: b.open * k, high: b.high * k, low: b.low * k, close: b.close * k }));
  }

  function avgTurnover(raw) {
    const xs = (raw || []).filter((b) => isPrice(b.close));
    return xs.length ? xs.reduce((s, b) => s + b.close * (b.volume || 0), 0) / xs.length : 0;
  }

  // 起點（最後一根已知 K 棒）的索引；資料不夠回 null。
  function pickStart(bars, length, opts) {
    const o = opts || {};
    const lo = WARMUP - 1;
    const hi = bars.length - 1 - length;
    if (hi < lo) return null;
    if (o.date) {
      let i = bars.findIndex((b) => b.date >= o.date);
      if (i < 0) i = hi;
      return Math.min(hi, Math.max(lo, i));
    }
    return lo + Math.floor((o.random || Math.random)() * (hi - lo + 1));
  }

  // 證交稅：股票 0.3%、ETF 0.1%、債券 ETF 停徵。
  function taxRate(id) {
    if (!/^00/.test(id || "")) return 0.003;
    return /B$/i.test(id) ? 0 : 0.001;
  }

  function movingAverage(bars, n) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= n) sum -= bars[i - n].close;
      out.push(i >= n - 1 ? sum / n : null);
    }
    return out;
  }

  // opts: { bars, start, length, cash, feeDiscount(1 = 不打折), tax, fill: "open" | "close" }
  function createSession(opts) {
    const bars = opts.bars;
    const feeRate = FEE_RATE * (opts.feeDiscount == null ? 1 : opts.feeDiscount);
    const tax = opts.tax == null ? 0.003 : opts.tax;
    const s = {
      bars,
      start: opts.start,
      end: Math.min(bars.length - 1, opts.start + opts.length),
      index: opts.start,
      initialCash: opts.cash,
      fill: opts.fill === "close" ? "close" : "open",
      cash: opts.cash,
      pos: 0, // 正數多單、負數空單（股）
      avg: 0,
      stop: null,
      target: null,
      pending: null,
      trade: null,
      trades: [],
      fills: [],
      equity: [{ i: opts.start, value: opts.cash }],
      widened: 0,
      done: false,
    };

    const feeOf = (amount) => Math.max(MIN_FEE, amount * feeRate);
    const bar = () => bars[s.index];
    const equityAt = (price) => s.cash + s.pos * price;

    function maxQty(dir, price) {
      const avail = equityAt(price) - Math.abs(s.pos) * price;
      const rate = feeRate + (dir < 0 ? tax : 0);
      const q = Math.min(avail / (price * (1 + rate)), (avail - MIN_FEE) / (price * (1 + (dir < 0 ? tax : 0))));
      return Math.max(0, Math.floor(q + 1e-9));
    }

    // 鎖漲停買不到、鎖跌停賣不掉
    function locked(side, i) {
      const b = bars[i], prev = bars[i - 1];
      if (!prev || b.high !== b.low) return false;
      const chg = b.close / prev.close - 1;
      return side > 0 ? chg >= LIMIT_PCT : chg <= -LIMIT_PCT;
    }

    function touch(price) {
      const t = s.trade;
      const r = (t.dir * (price - s.avg)) / s.avg;
      t.mfe = Math.max(t.mfe, r);
      t.mae = Math.min(t.mae, r);
    }

    function enter(dir, qty, price, stop, target, events) {
      const q = Math.min(qty, maxQty(dir, price));
      if (q <= 0) {
        events.push({ type: "reject", text: "資金不足，委託沒有成交" });
        return;
      }
      if (q < qty) events.push({ type: "info", text: `資金不足，成交股數調整為 ${q.toLocaleString("en-US")} 股` });
      if (!s.trade) {
        s.trade = { dir, entryIndex: s.index, cashBefore: s.cash, qty: 0, entryValue: 0, exitValue: 0, exitQty: 0, risk: 0, hadStop: false, mfe: 0, mae: 0 };
      }
      const amount = q * price;
      s.cash += -dir * amount - feeOf(amount) - (dir < 0 ? amount * tax : 0);
      s.avg = (Math.abs(s.pos) * s.avg + amount) / (Math.abs(s.pos) + q);
      s.pos += dir * q;
      const t = s.trade;
      t.qty += q;
      t.entryValue += amount;
      if (stop != null) s.stop = stop;
      if (target != null) s.target = target;
      if (s.stop != null) {
        t.hadStop = true;
        t.risk += Math.max(0, dir * (price - s.stop)) * q;
      }
      s.fills.push({ i: s.index, side: dir, qty: q, price, kind: "entry" });
      events.push({ type: "fill", side: dir, qty: q, price, reason: dir > 0 ? "做多" : "放空" });
    }

    function exit(qty, price, reason, events) {
      const dir = Math.sign(s.pos);
      const q = Math.min(qty, Math.abs(s.pos));
      if (!q) return;
      touch(price);
      const amount = q * price;
      s.cash += dir * amount - feeOf(amount) - (dir > 0 ? amount * tax : 0);
      s.pos -= dir * q;
      const t = s.trade;
      t.exitValue += amount;
      t.exitQty += q;
      s.fills.push({ i: s.index, side: -dir, qty: q, price, kind: "exit", reason });
      events.push({ type: "fill", side: -dir, qty: q, price, reason });
      if (s.pos === 0) {
        const pnl = s.cash - t.cashBefore;
        s.trades.push({
          dir, qty: t.qty, entryIndex: t.entryIndex, exitIndex: s.index,
          entryPrice: t.entryValue / t.qty, exitPrice: t.exitValue / t.exitQty,
          pnl, pnlPct: pnl / t.entryValue, r: t.risk > 0 ? pnl / t.risk : null,
          bars: s.index - t.entryIndex, reason, hadStop: t.hadStop, mfe: t.mfe, mae: t.mae,
        });
        s.trade = null;
        s.avg = 0;
        s.stop = s.target = null;
      }
    }

    function checkLevels(dir, price, stop, target) {
      if (stop != null && (!isPrice(stop) || dir * (price - stop) <= 0))
        return dir > 0 ? "做多的停損價要低於現價" : "放空的停損價要高於現價";
      if (target != null && (!isPrice(target) || dir * (target - price) <= 0))
        return dir > 0 ? "做多的停利價要高於現價" : "放空的停利價要低於現價";
      return null;
    }

    function execute(order, price, events) {
      const side = order.type === "enter" ? order.dir : -Math.sign(s.pos);
      if (order.type === "exit" && !s.pos) return;
      if (locked(side, s.index)) {
        events.push({ type: "reject", text: side > 0 ? "鎖漲停，買不到" : "鎖跌停，賣不掉" });
        return;
      }
      if (order.type === "enter") {
        if (s.pos && Math.sign(s.pos) !== order.dir) return;
        enter(order.dir, order.qty, price, order.stop, order.target, events);
      } else {
        exit(Math.max(1, Math.round(Math.abs(s.pos) * order.fraction)), price, "手動平倉", events);
      }
    }

    function submit(order) {
      if (s.done) return { ok: false, error: "這一局已經結束" };
      if (s.fill === "close") {
        const events = [];
        execute(order, bar().close, events);
        const bad = events.find((e) => e.type === "reject");
        s.equity[s.equity.length - 1].value = equityAt(bar().close);
        return bad ? { ok: false, error: bad.text, events } : { ok: true, events };
      }
      if (s.index >= s.end) return { ok: false, error: "已經是最後一根 K 棒" };
      s.pending = order;
      return { ok: true, events: [] };
    }

    // 停損停利在同一根都碰到時，日 K 看不出先後，以停損優先（保守）。
    function runLevels(events) {
      if (!s.pos) return;
      const b = bar(), dir = Math.sign(s.pos);
      const stopHit = s.stop != null && (dir > 0 ? b.low <= s.stop : b.high >= s.stop);
      const targetHit = s.target != null && (dir > 0 ? b.high >= s.target : b.low <= s.target);
      if (!stopHit && !targetHit) return;
      if (locked(-dir, s.index)) {
        events.push({ type: "reject", text: dir > 0 ? "鎖跌停，停損賣不掉" : "鎖漲停，停損補不回來" });
        return;
      }
      const gapTarget = targetHit && dir * (b.open - s.target) >= 0;
      if (stopHit && !gapTarget) exit(Math.abs(s.pos), dir > 0 ? Math.min(b.open, s.stop) : Math.max(b.open, s.stop), "停損", events);
      else exit(Math.abs(s.pos), gapTarget ? b.open : s.target, "停利", events);
    }

    function step() {
      const events = [];
      if (s.done) return events;
      if (s.index >= s.end) {
        finish(events);
        return events;
      }
      s.index++;
      if (s.pending) {
        const order = s.pending;
        s.pending = null;
        execute(order, bar().open, events);
      }
      runLevels(events);
      const b = bar();
      if (s.pos) {
        touch(b.high);
        touch(b.low);
      }
      s.equity.push({ i: s.index, value: equityAt(b.close) });
      if (s.pos < 0 && equityAt(b.close) <= 0) {
        exit(Math.abs(s.pos), b.close, "虧損超過本金，強制回補", events);
        finish(events);
      } else if (s.index >= s.end) finish(events);
      return events;
    }

    function finish(events) {
      if (s.done) return;
      const ev = events || [];
      s.pending = null;
      if (s.pos) exit(Math.abs(s.pos), bar().close, "結束結算", ev);
      s.equity[s.equity.length - 1].value = s.cash;
      s.done = true;
      ev.push({ type: "done" });
    }

    return {
      state: s,
      step,
      finish,
      equityNow: () => equityAt(bar().close),
      unrealized: () => (s.pos ? s.pos * (bar().close - s.avg) : 0),
      maxQty: (dir) => maxQty(dir, bar().close),
      // 停損距離 × 股數 = 總資產的 riskPct
      qtyForRisk(dir, stop, riskPct) {
        const p = bar().close;
        const gap = dir * (p - stop);
        if (!(gap > 0)) return 0;
        return Math.min(maxQty(dir, p), Math.floor((equityAt(p) * riskPct) / gap));
      },
      enter(dir, qty, stop, target) {
        const q = Math.floor(qty);
        if (!(q > 0)) return { ok: false, error: "請輸入股數" };
        if (s.pos && Math.sign(s.pos) !== dir) return { ok: false, error: "請先平倉，再做反方向" };
        const err = checkLevels(dir, bar().close, stop, target);
        if (err) return { ok: false, error: err };
        return submit({ type: "enter", dir, qty: q, stop, target });
      },
      exit(fraction) {
        if (!s.pos) return { ok: false, error: "目前沒有部位" };
        return submit({ type: "exit", fraction });
      },
      cancel() {
        s.pending = null;
      },
      setLevels(stop, target) {
        if (!s.pos) return { ok: false, error: "目前沒有部位" };
        const dir = Math.sign(s.pos);
        const err = checkLevels(dir, bar().close, stop, target);
        if (err) return { ok: false, error: err };
        if (s.stop != null && (stop == null || dir * (s.stop - stop) > 1e-9)) s.widened++;
        s.stop = stop;
        s.target = target;
        if (stop != null) s.trade.hadStop = true;
        return { ok: true };
      },
    };
  }

  function report(s) {
    const t = s.trades;
    const wins = t.filter((x) => x.pnl > 0), losses = t.filter((x) => x.pnl <= 0);
    const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
    const avg = (xs, f) => (xs.length ? sum(xs, f) / xs.length : null);
    let peak = -Infinity, mdd = 0;
    for (const e of s.equity) {
      peak = Math.max(peak, e.value);
      mdd = Math.min(mdd, e.value / peak - 1);
    }
    const gain = sum(wins, (x) => x.pnl), loss = -sum(losses, (x) => x.pnl);
    const rs = t.filter((x) => x.r != null);
    const final = s.equity[s.equity.length - 1].value;
    return {
      final,
      pnl: final - s.initialCash,
      ret: final / s.initialCash - 1,
      benchmark: s.bars[s.index].close / s.bars[s.start].close - 1,
      mdd,
      trades: t.length,
      winRate: t.length ? wins.length / t.length : null,
      avgWin: avg(wins, (x) => x.pnlPct),
      avgLoss: avg(losses, (x) => x.pnlPct),
      profitFactor: loss > 0 ? gain / loss : gain > 0 ? Infinity : null,
      avgR: avg(rs, (x) => x.r),
      avgBars: avg(t, (x) => x.bars),
      noStop: t.filter((x) => !x.hadStop).length,
      widened: s.widened,
      barsPlayed: s.index - s.start,
    };
  }

  const api = { WARMUP, prepareBars, normalize, avgTurnover, pickStart, taxRate, movingAverage, createSession, report };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Replay = api;
})(typeof window !== "undefined" ? window : globalThis);
