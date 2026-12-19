(function () {
  "use strict";

  const theme = window.SiteTheme;
  const $ = (id) => document.getElementById(id);
  const labels = { bg: "頁面背景", surface: "卡片背景", text: "主要文字", accent: "主色", up: "上漲", down: "下跌" };
  const presets = {
    午夜琥珀: theme.defaults,
    深海冰藍: { bg: "#07111f", surface: "#102139", text: "#e5f1ff", accent: "#70beff", up: "#ff8083", down: "#41dda3" },
    墨松青: { bg: "#081614", surface: "#112622", text: "#e1f5ed", accent: "#5cded4", up: "#ff8275", down: "#82df87" },
    星雲紫: { bg: "#110e1d", surface: "#1d1930", text: "#f0ebff", accent: "#bc9cff", up: "#ff7d98", down: "#55dfb2" },
    黑曜玫瑰: { bg: "#141114", surface: "#241e24", text: "#f9eff5", accent: "#f3a6ce", up: "#ff846b", down: "#58d8af" },
  };
  const same = (a, b) => Object.keys(labels).every((k) => a[k] === b[k]);
  let saved = theme.defaults;
  let draft;

  function status(message, error = false) {
    $("theme-status").textContent = message;
    $("theme-status").classList.toggle("err", error);
  }

  function contrast(a, b) {
    const x = theme.luminance(a), y = theme.luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  function preview() {
    theme.apply($("theme-preview"), draft);
    for (const button of $("theme-presets").children) {
      button.setAttribute("aria-pressed", String(same(draft, presets[button.dataset.name])));
    }
    const invalid = $("theme-fields").querySelector('[aria-invalid="true"]');
    const dirty = !same(saved, draft);
    $("theme-save").disabled = !!invalid || !dirty;
    $("theme-revert").disabled = !invalid && !dirty;
    if (invalid) return status("請輸入六位十六進位色碼，例如 #70BEFF。", true);
    if ([draft.bg, draft.surface].some((bg) => contrast(bg, draft.text) < 4.5)) {
      return status("文字與背景對比偏低，建議調整後再儲存。", true);
    }
    if ([draft.up, draft.down, draft.accent].some((c) => contrast(draft.surface, c) < 3)) {
      return status("主色或漲跌色與卡片對比偏低，建議調整後再儲存。", true);
    }
    status(dirty ? "預覽中，尚未儲存" : "目前全站配色");
  }

  function select(colors) {
    draft = { ...colors };
    for (const [key, value] of Object.entries(draft)) {
      $("picker-" + key).value = value;
      $("hex-" + key).value = value.toUpperCase();
      $("hex-" + key).removeAttribute("aria-invalid");
    }
    preview();
  }

  for (const [name, colors] of Object.entries(presets)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-preset";
    button.dataset.name = name;
    button.setAttribute("aria-label", name);
    const swatch = document.createElement("span");
    swatch.className = "theme-swatch";
    button.append(swatch, name);
    theme.apply(button, colors);
    button.addEventListener("click", () => select(colors));
    $("theme-presets").append(button);
  }

  for (const [key, label] of Object.entries(labels)) {
    const field = document.createElement("div");
    field.className = "theme-field";
    const title = document.createElement("label");
    title.textContent = label;
    const picker = document.createElement("input");
    picker.id = title.htmlFor = "picker-" + key;
    picker.type = "color";
    const hex = document.createElement("input");
    hex.id = "hex-" + key;
    hex.setAttribute("aria-label", label + "色碼");
    hex.spellcheck = false;
    picker.addEventListener("input", () => {
      draft[key] = picker.value;
      hex.value = picker.value.toUpperCase();
      hex.removeAttribute("aria-invalid");
      preview();
    });
    hex.addEventListener("input", () => {
      const value = hex.value.trim().replace(/^#/, "");
      const valid = /^[0-9a-f]{6}$/i.test(value);
      hex.setAttribute("aria-invalid", String(!valid));
      if (valid) draft[key] = picker.value = "#" + value.toLowerCase();
      preview();
    });
    hex.addEventListener("blur", () => {
      if (hex.getAttribute("aria-invalid") !== "true") hex.value = picker.value.toUpperCase();
    });
    field.append(title, picker, hex);
    $("theme-fields").append(field);
  }

  async function init(promise) {
    $("theme-controls").disabled = true;
    $("theme-retry").hidden = true;
    status("載入配色中…");
    try {
      saved = await promise || theme.defaults;
      select(saved);
      $("theme-controls").disabled = false;
    } catch (e) {
      status("無法讀取全站配色，請稍後重試。", true);
      $("theme-retry").hidden = false;
    }
  }

  $("theme-retry").addEventListener("click", () => init(theme.load()));
  $("theme-default").addEventListener("click", () => select(theme.defaults));
  $("theme-revert").addEventListener("click", () => select(saved));
  $("theme-save").addEventListener("click", async () => {
    $("theme-controls").disabled = true;
    status("儲存中…");
    try {
      const colors = same(draft, theme.defaults) ? null : draft;
      const res = await UIAuth.apiFetch(theme.url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ colors }),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      saved = theme.publish(await res.json()) || theme.defaults;
      select(saved);
      status("已儲存全站配色");
    } catch (e) {
      status("儲存失敗，請確認登入狀態後重試。", true);
    } finally {
      $("theme-controls").disabled = false;
    }
  });

  let initial = true;
  window.ThemeEditor = {
    open() {
      init(initial ? theme.ready : theme.load());
      initial = false;
    },
  };
})();
