(function (root) {
  "use strict";

  function datesFor(manifest, market) {
    const days = (key) => manifest[key]?.daily_price || [];
    const other = new Set(days("tpex"));
    const dates = market === "all" ? days("twse").filter((d) => other.has(d)) : days(market);
    return [...new Set(dates)].sort().reverse();
  }

  // The exchange's trade value when present and plausible (same rule as
  // src/build_rotation.py), else close x volume.
  function turnover(row) {
    const estimate = row.volume * row.close;
    const real = row.trade_value;
    return real > 0 && real / estimate >= 0.3 && real / estimate <= 3 ? real : estimate;
  }

  function snapshot(rows, info) {
    const stocks = new Map();
    for (const row of rows) {
      const id = String(row.id);
      if (!/^(?!00)\d{4}$/.test(id) || !(row.close > 0) || !(row.volume > 0)) continue;
      stocks.set(id, {
        id, name: row.name || info[id]?.name || id,
        sector: info[id]?.industry || "未分類",
        close: row.close, amount: turnover(row),
        day: Number.isFinite(row.change_percent) ? row.change_percent : null,
      });
    }
    return stocks;
  }

  // Offsets are trading sessions, never calendar days. Compare turnover only
  // across stocks with observations on all five preceding sessions.
  function measure(current, history, period) {
    return Array.from(current.values(), (row) => {
      const past = (n) => history[n]?.get(row.id);
      const change = (n) => past(n) ? (row.close / past(n).close - 1) * 100 : null;
      const prior = [1, 2, 3, 4, 5].map((n) => past(n)?.amount);
      return {
        ...row,
        pct: period === 1 ? row.day : change(period),
        five: change(5), twenty: change(20),
        average: prior.every(Number.isFinite) ? prior.reduce((a, b) => a + b) / 5 : null,
      };
    });
  }

  function median(values) {
    const a = values.filter(Number.isFinite).sort((x, y) => x - y);
    return a.length ? (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2 : null;
  }

  function status({ five, flow, up, down, count }) {
    if (five == null || flow == null) return "資料不足";
    if (up >= count * 0.35 && down >= count * 0.35) return "分化";
    if (five > 0 && flow >= 20) return "升溫";
    if (five < 0 || flow <= -20) return "降溫";
    return "持平";
  }

  function summarize(name, members) {
    let amount = 0, weighted = 0, weight = 0, base = 0, comparable = 0;
    let up = 0, down = 0, flat = 0;
    for (const s of members) {
      amount += s.amount;
      if (s.average > 0) {
        comparable += s.amount;
        base += s.average;
      }
      if (s.pct == null) continue;
      if (s.pct > 0) up++;
      else if (s.pct < 0) down++;
      else flat++;
      weight += s.amount;
      weighted += s.amount * s.pct;
    }
    const group = {
      name, members, amount, up, down, flat, count: up + down + flat,
      pct: weight ? weighted / weight : null,
      median: median(members.map((s) => s.pct)),
      five: median(members.map((s) => s.five)),
      twenty: median(members.map((s) => s.twenty)),
      flow: base ? (comparable - base) * 100 / base : null,
    };
    group.status = status(group);
    return group;
  }

  function sectors(stocks) {
    const groups = new Map();
    for (const s of stocks) {
      if (!groups.has(s.sector)) groups.set(s.sector, []);
      groups.get(s.sector).push(s);
    }
    return Array.from(groups, ([name, members]) => summarize(name, members));
  }

  function themes(stocks, concepts) {
    const byId = new Map(stocks.map((s) => [s.id, s]));
    return concepts.flatMap(({ name, items }) => {
      const ids = new Set(items.map((i) => String(i.stock_id)));
      const members = Array.from(ids, (id) => byId.get(id)).filter(Boolean);
      return members.length ? [summarize(name, members)] : [];
    });
  }

  function rank(rows, key) {
    const field = key === "loss" ? "pct" : key;
    return [...rows].sort((a, b) => {
      if (a[field] == null || b[field] == null) return (a[field] == null) - (b[field] == null);
      return (key === "loss" ? 1 : -1) * (a[field] - b[field]) || b.amount - a.amount;
    });
  }

  // Bisect the longer edge near half the total value. Pixel boundaries are
  // shared by siblings so there are no gaps or overlaps after rounding.
  function tiles(rows, width, height) {
    const result = [];
    function split(items, total, x, y, w, h) {
      if (items.length === 1) {
        result.push({ row: items[0], x, y, w, h });
        return;
      }
      let i = 1, sum = items[0].amount;
      while (i < items.length - 1 && sum + items[i].amount / 2 < total / 2) {
        sum += items[i++].amount;
      }
      const horizontal = w >= h;
      const size = Math.round((horizontal ? w : h) * sum / total);
      split(items.slice(0, i), sum, x, y, horizontal ? size : w, horizontal ? h : size);
      if (horizontal) split(items.slice(i), total - sum, x + size, y, w - size, h);
      else split(items.slice(i), total - sum, x, y + size, w, h - size);
    }
    if (rows.length) split(rows, rows.reduce((a, r) => a + r.amount, 0), 0, 0, width, height);
    return result;
  }

  // Width of a string in em: CJK glyphs are square, digits and Latin ~0.62em.
  const ems = (text) => Array.from(String(text)).reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 1 : 0.62), 0);

  // Pick what a w×h tile can show, from richest to barest, so small tiles
  // still carry a name instead of going blank. Returns null when even an
  // 8px label will not fit; the tooltip still names the tile.
  function label(row, w, h, pct) {
    const MIN = 8, roomW = w - 6, roomH = h - 4;
    const two = Math.min(24, Math.floor(roomW / Math.max(4.5, ems(row.name))),
      Math.floor(roomW / (ems(pct) * 1.14)), Math.floor(h / 3.8));
    if (two >= 9) return { mode: w >= 120 && h >= 93 ? "full" : "two", size: two };
    const short = [row.name, row.id, pct].filter(Boolean);
    for (const text of short) {
      const size = Math.min(12, Math.floor(roomH / 1.3), Math.floor(roomW / ems(text)));
      if (size >= MIN) return { mode: "line", size, text };
    }
    // Tall, narrow slivers: stack the name top to bottom.
    if (h > w * 1.5) {
      for (const text of [row.name, row.id].filter(Boolean)) {
        const size = Math.min(12, Math.floor((w - 4) / 1.1), Math.floor(roomH / ems(text)));
        if (size >= MIN) return { mode: "vertical", size, text };
      }
    }
    return null;
  }

  const api = { datesFor, snapshot, measure, summarize, sectors, themes, rank, tiles, label };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Heatmap = api;
})(globalThis);
