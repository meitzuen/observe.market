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
    tooltipBg: "#131d31",
    tooltipBorder: "#23304a",
    tooltipText: "#e6ecf5",
  };

  function cssVar(name, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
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

  global.ChartTheme = { colors };
})(window);
