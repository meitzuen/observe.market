// Load after ui.css in <head> so the last published colors apply before paint.
(function () {
  "use strict";

  const url = "https://market.smallplum.xyz/api/mktobs/site_config/theme";
  const key = "mktobs_theme";
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const fields = ["bg", "surface", "text", "accent", "up", "down"];
  const defaults = Object.fromEntries(fields.map((k) => [k, css.getPropertyValue("--" + k).trim()]));
  const meta = document.querySelector('meta[name="theme-color"]');
  let current = null;

  function parse(data) {
    if (data && data.colors === null) return null;
    const colors = data && data.colors;
    if (!colors || !fields.every((k) => typeof colors[k] === "string" && /^#[0-9a-f]{6}$/i.test(colors[k]))) {
      throw new Error("配色資料格式錯誤");
    }
    return Object.fromEntries(fields.map((k) => [k, colors[k].toLowerCase()]));
  }

  function luminance(hex) {
    const [r, g, b] = hex.slice(1).match(/../g).map((pair) => {
      const v = parseInt(pair, 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function apply(el, colors) {
    for (const k of fields) {
      if (colors) el.style.setProperty("--" + k, colors[k]);
      else el.style.removeProperty("--" + k);
    }
    // The foreground must contrast with the actual fill, which can differ
    // between the primary action and the long/short controls.
    for (const k of ["accent", "up", "down"]) {
      if (colors) el.style.setProperty("--on-" + k, luminance(colors[k]) > 0.179 ? "#000000" : "#ffffff");
      else el.style.removeProperty("--on-" + k);
    }
    if (colors) {
      el.dataset.palette = luminance(colors.surface) > 0.18 ? "light" : "dark";
    } else {
      delete el.dataset.palette;
    }
    if (el === root && meta) meta.content = (colors || defaults).bg;
  }

  function publish(data) {
    const colors = parse(data);
    if (fields.some((k) => current?.[k] !== colors?.[k])) {
      current = colors;
      apply(root, colors);
      // Canvas charts may already have drawn with the cached palette.
      window.dispatchEvent(new Event("site-theme-change"));
    }
    try {
      if (colors) localStorage.setItem(key, JSON.stringify({ colors }));
      else localStorage.removeItem(key);
    } catch (e) { /* Private browsing can block storage. */ }
    return colors;
  }

  try {
    const cached = localStorage.getItem(key);
    if (cached) {
      current = parse(JSON.parse(cached));
      apply(root, current);
    }
  } catch (e) { /* Ignore missing or invalid local data. */ }

  async function load() {
    const res = await fetch(url, { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return publish(await res.json());
  }

  const ready = load();
  ready.catch(() => {}); // On failure keep the last known palette or the default.
  window.SiteTheme = { url, defaults, apply, publish, ready, load, luminance };
})();
