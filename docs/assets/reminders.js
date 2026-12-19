(function (global) {
  "use strict";

  // Trading reminders written in the dashboard pop up at random on the site.
  // Loaded by shell.js on every page (except the dashboard, which loads it for
  // its preview button). Loaded as window.Reminders.

  const REMINDERS_URL = "https://market.smallplum.xyz/api/mktobs/site_config/reminders";
  const LAST_KEY = "mktobs_reminder_last"; // {at: ms, text}
  const SNOOZE_KEY = "mktobs_reminder_snooze"; // Taipei date (YYYY-MM-DD)
  const TOKEN_KEY = "mktobs_id_token"; // admin Google ID token (auth.js)
  const SHOW_DELAY_MS = 4000;
  const AUTO_HIDE_MS = 20000;

  // ---- pure helpers (unit-tested) -----------------------------------------------

  function activeItems(config) {
    if (!config || config.enabled === false || !Array.isArray(config.items)) return [];
    return config.items
      .filter((it) => it && it.enabled !== false && typeof it.text === "string" && it.text.trim())
      .map((it) => it.text.trim());
  }

  // Random reminder, never the one shown last time when there is another.
  function pick(texts, lastText, rand) {
    const r = rand || Math.random;
    if (!texts.length) return null;
    const pool = texts.length > 1 ? texts.filter((t) => t !== lastText) : texts;
    const from = pool.length ? pool : texts;
    return from[Math.min(from.length - 1, Math.floor(r() * from.length))];
  }

  // Whether a pop-up is allowed now: not snoozed for today, and at least
  // `intervalMinutes` since the last one (0 = every page load).
  function isDue(last, intervalMinutes, now, snoozedOn, today) {
    if (snoozedOn && snoozedOn === today) return false;
    if (!last || !last.at) return true;
    const gap = Math.max(0, Number(intervalMinutes) || 0) * 60000;
    return now - last.at >= gap;
  }

  // "1) 月線以下不要做多 2) 融資不要開太大" or one reminder per line -> list.
  function splitText(raw) {
    return String(raw || "")
      .replace(/[【】]/g, "\n")
      .split(/\n+|(?:^|(?<=[\s。；;，,！!？?]))\s*(?:\d{1,2}\s*(?:[)）、]|\.(?!\d))|[①-⑳])\s*/)
      .map((t) => (t || "").trim().replace(/^[-•・*]\s*/, "").trim())
      .filter(Boolean);
  }

  function taipeiDate(now) {
    return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  }

  const api = { REMINDERS_URL, activeItems, pick, isDue, splitText, taipeiDate, show: function () { }, start: function () { } };

  // ---- DOM (browser only) --------------------------------------------------------

  if (typeof document !== "undefined") {
    const store = {
      get(k) {
        try { return localStorage.getItem(k); } catch (e) { return null; }
      },
      set(k, v) {
        try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ }
      },
    };

    const CSS = `
.rmd{position:fixed;right:20px;bottom:20px;z-index:900;width:min(380px,calc(100vw - 32px));
  background:var(--surface,#0f1626);color:var(--text,#e6ecf5);border-radius:var(--radius-lg,14px);
  box-shadow:var(--shadow-pop,0 16px 40px rgba(0,0,0,.5));overflow:hidden;
  font-family:var(--font,system-ui,sans-serif);transform:translateY(16px);opacity:0;
  transition:transform .28s ease,opacity .28s ease}
.rmd.in{transform:none;opacity:1}
.rmd::before{content:"";position:absolute;inset:0 auto 0 0;width:4px;background:var(--accent,#f5b544)}
.rmd-body{padding:14px 16px 12px 20px}
.rmd-head{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.rmd-kicker{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;letter-spacing:.06em;
  color:var(--accent,#f5b544)}
.rmd-kicker svg{width:14px;height:14px}
.rmd-close{margin-left:auto;width:28px;height:28px;border:0;border-radius:6px;background:transparent;
  color:var(--text-muted,#9aa8c0);font-size:18px;line-height:1;cursor:pointer}
.rmd-close:hover{background:var(--hover,#152036);color:var(--text,#e6ecf5)}
.rmd-text{margin:0;font-size:16px;line-height:1.6;font-weight:500;white-space:pre-wrap;overflow-wrap:anywhere}
.rmd-foot{display:flex;align-items:center;gap:12px;margin-top:12px;font-size:13px}
.rmd-foot button{border:0;background:transparent;padding:4px 0;color:var(--text-muted,#9aa8c0);cursor:pointer;font:inherit}
.rmd-foot button:hover{color:var(--text,#e6ecf5);text-decoration:underline}
.rmd-foot .rmd-next{color:var(--accent,#f5b544);font-weight:600}
.rmd-count{margin-left:auto;color:var(--text-subtle,#6f7e99);font-family:var(--font-num,inherit)}
.rmd-bar{height:3px;background:var(--accent,#f5b544);opacity:.55;transform-origin:left;
  animation:rmd-bar linear forwards}
.rmd:hover .rmd-bar,.rmd:focus-within .rmd-bar{animation-play-state:paused}
@keyframes rmd-bar{from{transform:scaleX(1)}to{transform:scaleX(0)}}
@media (max-width:560px){.rmd{right:16px;left:16px;bottom:16px;width:auto}}
@media (prefers-reduced-motion:reduce){.rmd{transition:none}.rmd-bar{animation:none;display:none}}
`;

    const ICON =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 22V4"/><path d="M4 4h12l-2 4 2 4H4"/></svg>';

    let el = null;
    let texts = [];
    let current = null;
    let hideTimer = null;
    let remaining = AUTO_HIDE_MS;
    let startedAt = 0;

    function ensureStyle() {
      if (document.getElementById("rmd-style")) return;
      const s = document.createElement("style");
      s.id = "rmd-style";
      s.textContent = CSS;
      document.head.appendChild(s);
    }

    function remember(text) {
      store.set(LAST_KEY, JSON.stringify({ at: Date.now(), text }));
    }

    function readLast() {
      try { return JSON.parse(store.get(LAST_KEY) || "null"); } catch (e) { return null; }
    }

    function hide() {
      clearTimeout(hideTimer);
      if (!el) return;
      const node = el;
      el = null;
      node.classList.remove("in");
      setTimeout(() => node.remove(), 300);
    }

    function armAutoHide(ms) {
      clearTimeout(hideTimer);
      remaining = ms;
      startedAt = Date.now();
      hideTimer = setTimeout(hide, ms);
    }

    function render(text) {
      current = text;
      el.querySelector(".rmd-text").textContent = text; // text, never HTML
      const n = texts.indexOf(text);
      el.querySelector(".rmd-count").textContent = texts.length > 1 && n >= 0 ? n + 1 + " / " + texts.length : "";
      el.querySelector(".rmd-next").hidden = texts.length < 2;
      const bar = el.querySelector(".rmd-bar");
      bar.style.animation = "none";
      void bar.offsetWidth; // restart the countdown bar
      bar.style.animation = "";
      bar.style.animationDuration = AUTO_HIDE_MS + "ms";
      armAutoHide(AUTO_HIDE_MS);
    }

    // Shows `text` (or a random reminder from `list`). `list` sets the pool used
    // by "下一則"; the dashboard preview passes its draft.
    function show(text, list) {
      if (list) texts = list.slice();
      if (!text) text = pick(texts, current || (readLast() || {}).text);
      if (!text) return;
      ensureStyle();
      if (!el) {
        el = document.createElement("aside");
        el.className = "rmd";
        el.setAttribute("role", "status");
        el.setAttribute("aria-label", "交易提醒");
        el.innerHTML =
          '<div class="rmd-body">' +
          '<div class="rmd-head"><span class="rmd-kicker">' + ICON + "交易提醒</span>" +
          '<button type="button" class="rmd-close" aria-label="關閉提醒">×</button></div>' +
          '<p class="rmd-text"></p>' +
          '<div class="rmd-foot"><button type="button" class="rmd-next">下一則 →</button>' +
          '<button type="button" class="rmd-snooze">今天不再提醒</button><span class="rmd-count"></span></div>' +
          '</div><div class="rmd-bar"></div>';
        el.querySelector(".rmd-close").addEventListener("click", hide);
        el.querySelector(".rmd-next").addEventListener("click", () => {
          const next = pick(texts, current);
          if (next) { render(next); remember(next); }
        });
        el.querySelector(".rmd-snooze").addEventListener("click", () => {
          store.set(SNOOZE_KEY, taipeiDate(Date.now()));
          hide();
        });
        // Pause the countdown while the reader is on the card.
        const pause = () => {
          clearTimeout(hideTimer);
          remaining = Math.max(0, remaining - (Date.now() - startedAt));
        };
        const resume = () => { if (el && !el.matches(":hover, :focus-within")) armAutoHide(Math.max(remaining, 3000)); };
        el.addEventListener("mouseenter", pause);
        el.addEventListener("focusin", pause);
        el.addEventListener("mouseleave", resume);
        el.addEventListener("focusout", () => setTimeout(resume, 0));
        document.body.appendChild(el);
        requestAnimationFrame(() => requestAnimationFrame(() => el && el.classList.add("in")));
      }
      render(text);
    }

    function start() {
      const headers = {};
      const token = store.get(TOKEN_KEY);
      if (token) headers.Authorization = "Bearer " + token;
      fetch(REMINDERS_URL, { credentials: "omit", headers })
        .then((r) => (r.ok ? r.json() : null))
        .then((config) => {
          texts = activeItems(config);
          if (!texts.length) return;
          const now = Date.now();
          if (!isDue(readLast(), config.interval_minutes, now, store.get(SNOOZE_KEY), taipeiDate(now))) return;
          setTimeout(() => {
            const text = pick(texts, (readLast() || {}).text);
            show(text);
            remember(text);
          }, SHOW_DELAY_MS);
        })
        .catch(() => { /* offline or API down: no reminder this time */ });
    }

    api.show = show;
    api.hide = hide;
    api.start = start;
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Reminders = api;
})(typeof window !== "undefined" ? window : globalThis);
