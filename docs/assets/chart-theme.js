(function (global) {
  "use strict";

  // Fallbacks match the :root tokens in ui.css, used if CSS vars are unreadable.
  const FALLBACK = {
    seriesA: "#f5b544",
    seriesB: "#5aa9ff",
    seriesC: "#c38bff",
    gridH: "rgba(230, 236, 245, 0.08)",
    gridV: "rgba(230, 236, 245, 0.04)",
    tick: "#9aa8c0",
    up: "#ff5a5f",
    down: "#2fd08a",
    tooltipBg: "#0f1626",
    tooltipBorder: "#1c2639",
    tooltipText: "#e6ecf5",
  };

  // Lightweight Charts parses colors itself and cannot read CSS color-mix().
  // Let the browser resolve the mix to an sRGB pixel, including grid opacity.
  let pixel;
  function resolveMix(value, fallback) {
    if (!CSS.supports("color", value)) return fallback;
    if (!pixel) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      pixel = canvas.getContext("2d", { willReadFrequently: true });
    }
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = value;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${a / 255})`;
  }

  function cssVar(name, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      if (v.startsWith("color-mix(")) return resolveMix(v, fallback);
      return v || fallback;
    } catch (e) {
      return fallback;
    }
  }

  // Resolves chart colours from the design tokens in ui.css. Reads them at
  // call time.
  function colors() {
    return {
      seriesA: cssVar("--accent", FALLBACK.seriesA),
      seriesB: cssVar("--series-2", FALLBACK.seriesB),
      seriesC: cssVar("--series-3", FALLBACK.seriesC),
      gridH: cssVar("--grid-h", FALLBACK.gridH),
      gridV: cssVar("--grid-v", FALLBACK.gridV),
      tick: cssVar("--text-muted", FALLBACK.tick),
      up: cssVar("--up", FALLBACK.up),
      down: cssVar("--down", FALLBACK.down),
      tooltipBg: cssVar("--surface", FALLBACK.tooltipBg),
      tooltipBorder: cssVar("--border", FALLBACK.tooltipBorder),
      tooltipText: cssVar("--text", FALLBACK.tooltipText),
    };
  }

  // Scriptable Chart.js backgroundColor: a vertical fade from `hex` at the
  // top of the chart area to transparent at the bottom (the hero area chart).
  function areaFill(hex, alpha) {
    const a = alpha == null ? 0.32 : alpha;
    const rgb = /^#([0-9a-f]{6})$/i.test(hex)
      ? [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16)).join(",")
      : "245,181,68";
    return (ctx) => {
      const area = ctx.chart.chartArea;
      if (!area) return `rgba(${rgb},${a / 2})`;
      const g = ctx.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
      g.addColorStop(0, `rgba(${rgb},${a})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      return g;
    };
  }

  global.ChartTheme = { colors, areaFill };
})(window);
