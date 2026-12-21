(function (root) {
  "use strict";

  // Feature wishes from visitors: the form on /feedback posts here (no sign-in),
  // the dashboard lists them (admin). Loaded as window.Feedback.

  const FEEDBACK_URL = "https://market.smallplum.xyz/api/mktobs/feedback";
  const LIMITS = { content: 1000, nickname: 40, contact: 100 };
  const STATUSES = [
    { value: "new", label: "新許願" },
    { value: "planned", label: "規劃中" },
    { value: "done", label: "已完成" },
    { value: "declined", label: "暫不考慮" },
  ];
  const statusLabel = (v) => (STATUSES.find((s) => s.value === v) || STATUSES[0]).label;

  // Trimmed payload, or { error } when the wish cannot be sent.
  function buildPayload(input) {
    const i = input || {};
    const content = String(i.content || "").trim();
    if (!content) return { error: "請先寫下你想要的功能" };
    if (content.length > LIMITS.content) return { error: "內容最多 " + LIMITS.content + " 字" };
    const opt = (v, max) => {
      const s = String(v || "").trim().slice(0, max);
      return s || null;
    };
    return {
      content,
      nickname: opt(i.nickname, LIMITS.nickname),
      contact: opt(i.contact, LIMITS.contact),
      page: opt(i.page, 200),
      website: opt(i.website, 200), // honeypot, hidden from people
    };
  }

  // Message for a failed post.
  function errorMessage(status) {
    if (status === 429) return "送出太多次了，請過幾分鐘再試";
    if (status === 422) return "內容格式不正確，請檢查字數後再送出";
    return "送出失敗，請稍後再試";
  }

  async function submit(payload, fetchImpl) {
    const f = fetchImpl || ((...a) => root.fetch(...a));
    const res = await f(FEEDBACK_URL, {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = new Error(errorMessage(res.status));
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  // "2026-12-21T10:17:44+00:00" -> "2026/12/21 18:17" (Taipei).
  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const t = new Date(d.getTime() + 8 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, "0");
    return t.getUTCFullYear() + "/" + p(t.getUTCMonth() + 1) + "/" + p(t.getUTCDate()) + " " + p(t.getUTCHours()) + ":" + p(t.getUTCMinutes());
  }

  // ---- /feedback page form ---------------------------------------------------

  function bindForm(doc) {
    const form = doc.getElementById("fb-form");
    if (!form) return;
    const $ = (id) => doc.getElementById(id);
    const content = $("fb-content");
    const count = $("fb-count");
    const status = $("fb-status");
    const send = $("fb-send");
    const setStatus = (msg, err) => {
      status.textContent = msg; // text, never HTML
      status.classList.toggle("err", !!err);
    };
    const refresh = () => {
      const n = content.value.trim().length;
      count.textContent = content.value.length + " / " + LIMITS.content;
      send.disabled = !n;
    };
    content.addEventListener("input", refresh);
    // Where the visitor came from, when it is a page of this site.
    let from = null;
    try {
      const ref = new URL(doc.referrer);
      if (ref.origin === root.location.origin && !/\/feedback/.test(ref.pathname)) from = ref.pathname + ref.search;
    } catch (e) {}

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = buildPayload({
        content: content.value,
        nickname: $("fb-nickname").value,
        contact: $("fb-contact").value,
        website: $("fb-website").value,
        page: from,
      });
      if (payload.error) {
        setStatus(payload.error, true);
        content.focus();
        return;
      }
      send.disabled = true;
      setStatus("送出中…");
      try {
        await submit(payload);
        form.reset();
        refresh();
        form.hidden = true;
        $("fb-done").hidden = false;
        $("fb-done").focus();
        setStatus("");
      } catch (err) {
        setStatus(err.status ? err.message : "送出失敗，請檢查網路後再試", true);
        send.disabled = false;
      }
    });
    $("fb-again").addEventListener("click", () => {
      $("fb-done").hidden = true;
      form.hidden = false;
      content.focus();
    });
    refresh();
  }

  const api = { FEEDBACK_URL, LIMITS, STATUSES, statusLabel, buildPayload, errorMessage, submit, formatTime };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") {
    window.Feedback = api;
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => bindForm(document));
    else bindForm(document);
  }
})(typeof window !== "undefined" ? window : globalThis);
