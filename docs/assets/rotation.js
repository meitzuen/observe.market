(function (root) {
  "use strict";

  // Groups whose average share rose / fell most over the last 5 sessions
  // versus the 20 before: where money went to, and where it came from.
  function flows(rows, n = 5) {
    const ok = rows.filter((r) => Number.isFinite(r.week));
    return {
      into: ok.filter((r) => r.week > 0).sort((a, b) => b.week - a.week).slice(0, n),
      out: ok.filter((r) => r.week < 0).sort((a, b) => a.week - b.week).slice(0, n),
    };
  }

  // RRG shows few groups to stay legible: the largest share movers, or the
  // groups matching a search.
  function pick(rows, match, n = 10) {
    const drawn = rows.filter((r) => r.tail && r.tail.length);
    if (match) return drawn.filter(match).slice(0, 12);
    return [...drawn].sort((a, b) => Math.abs(b.week || 0) - Math.abs(a.week || 0)).slice(0, n);
  }

  // Square-ish domain centred on 100 so the quadrant lines sit in the middle.
  function domain(rows) {
    let spanX = 1, spanY = 1;
    for (const r of rows) {
      for (const [x, y] of r.tail) {
        spanX = Math.max(spanX, Math.abs(x - 100));
        spanY = Math.max(spanY, Math.abs(y - 100));
      }
    }
    const pad = (s) => Math.ceil(s * 1.15 * 2) / 2;
    return { x: [100 - pad(spanX), 100 + pad(spanX)], y: [100 - pad(spanY), 100 + pad(spanY)] };
  }

  const ORDER = ["領先", "改善", "轉弱", "落後"];
  function sortRows(rows, key, desc = true) {
    const value = (r) => key === "quadrant" ? (r.quadrant ? ORDER.indexOf(r.quadrant) : null) : r[key];
    return [...rows].sort((a, b) => {
      const x = value(a), y = value(b);
      if (x == null || y == null) return (x == null) - (y == null);
      if (typeof x === "string") return (desc ? -1 : 1) * x.localeCompare(y, "zh-Hant");
      return (desc ? y - x : x - y) || (b.share || 0) - (a.share || 0);
    });
  }

  // SVG path for a share sparkline, ignoring gaps.
  function spark(series, w, h) {
    const v = series.filter(Number.isFinite);
    if (v.length < 2) return "";
    const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
    let d = "", i = 0;
    series.forEach((y, k) => {
      if (!Number.isFinite(y)) return;
      const px = (k / (series.length - 1)) * w, py = h - ((y - lo) / span) * h;
      d += (i++ ? "L" : "M") + px.toFixed(1) + " " + py.toFixed(1);
    });
    return d;
  }

  const api = { flows, pick, domain, sortRows, spark };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Rotation = api;
})(globalThis);
