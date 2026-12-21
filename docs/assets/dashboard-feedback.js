(function () {
  "use strict";

  // Dashboard card listing visitors' feature wishes (feedback.js posts them).
  // Loaded as window.FeedbackAdmin; open() after sign-in.

  const F = window.Feedback;
  const $ = (id) => document.getElementById(id);
  let items = [];
  let counts = {};
  let filter = "new";

  function status(msg, err) {
    const el = $("fbk-status");
    el.textContent = msg; // text, never HTML
    el.classList.toggle("err", !!err);
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text; // text, never HTML
    return e;
  }

  function renderFilters() {
    const box = $("fbk-filters");
    box.textContent = "";
    const total = F.STATUSES.reduce((n, s) => n + (counts[s.value] || 0), 0);
    [{ value: "", label: "全部" }, ...F.STATUSES].forEach((s) => {
      const n = s.value ? counts[s.value] || 0 : total;
      const b = el("button", "chip" + (filter === s.value ? " active" : ""), s.label + " " + n);
      b.type = "button";
      b.setAttribute("aria-pressed", filter === s.value ? "true" : "false");
      b.addEventListener("click", () => {
        if (filter === s.value) return;
        filter = s.value;
        load();
      });
      box.append(b);
    });
    const badge = $("fbk-new-badge");
    badge.textContent = counts.new ? counts.new + " 則新許願" : "";
    badge.hidden = !counts.new;
  }

  async function patch(item, fields, row) {
    row.classList.add("is-busy");
    try {
      const res = await UIAuth.apiFetch(F.FEEDBACK_URL + "/" + encodeURIComponent(item.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const next = await res.json();
      if (fields.status && fields.status !== item.status) {
        counts[item.status] = Math.max(0, (counts[item.status] || 0) - 1);
        counts[fields.status] = (counts[fields.status] || 0) + 1;
      }
      Object.assign(item, next);
      status("已更新");
      // Leaves the filtered list when its status no longer matches.
      if (filter && item.status !== filter) items = items.filter((x) => x !== item);
      render();
    } catch (e) {
      status("更新失敗（" + e.message + "），請稍後再試", true);
      row.classList.remove("is-busy");
    }
  }

  async function remove(item, row) {
    row.classList.add("is-busy");
    try {
      const res = await UIAuth.apiFetch(F.FEEDBACK_URL + "/" + encodeURIComponent(item.id), { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error("HTTP " + res.status);
      items = items.filter((x) => x !== item);
      counts[item.status] = Math.max(0, (counts[item.status] || 0) - 1);
      status("已刪除");
      render();
    } catch (e) {
      status("刪除失敗（" + e.message + "），請稍後再試", true);
      row.classList.remove("is-busy");
    }
  }

  function renderItem(item) {
    const row = el("li", "fbk-item is-" + item.status);
    row.dataset.id = item.id;

    const head = el("div", "fbk-meta");
    head.append(el("span", "fbk-pill fbk-pill-" + item.status, F.statusLabel(item.status)));
    head.append(el("span", "fbk-who", item.nickname || "匿名"));
    if (item.contact) head.append(el("span", "fbk-contact", item.contact));
    head.append(el("time", "fbk-time", F.formatTime(item.created_at)));
    if (item.page) {
      const a = el("a", "fbk-page", "來自 " + item.page);
      // Only paths of this site, never an outside link.
      a.href = /^\/(?![\/\\])/.test(item.page) ? item.page : "#";
      head.append(a);
    }

    const body = el("p", "fbk-content", item.content);

    const ops = el("div", "fbk-ops");
    const sel = el("select", "fbk-select");
    sel.setAttribute("aria-label", "處理狀態");
    F.STATUSES.forEach((s) => {
      const o = el("option", null, s.label);
      o.value = s.value;
      sel.append(o);
    });
    sel.value = item.status;
    sel.addEventListener("change", () => patch(item, { status: sel.value }, row));

    const note = el("input", "fbk-note");
    note.type = "text";
    note.maxLength = 500;
    note.placeholder = "備註（只有你看得到）";
    note.setAttribute("aria-label", "管理者備註");
    note.value = item.admin_note || "";
    const saveNote = el("button", "btn no-btn", "存備註");
    saveNote.type = "button";
    saveNote.disabled = true;
    note.addEventListener("input", () => {
      saveNote.disabled = note.value.trim() === (item.admin_note || "");
    });
    note.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !saveNote.disabled) saveNote.click();
    });
    saveNote.addEventListener("click", () => patch(item, { admin_note: note.value }, row));

    // Two clicks to delete, without a browser confirm() dialog.
    const del = el("button", "btn no-btn fbk-del", "刪除");
    del.type = "button";
    del.setAttribute("aria-label", "刪除這則許願");
    del.addEventListener("click", () => {
      if (del.dataset.armed) return remove(item, row);
      del.dataset.armed = "1";
      del.textContent = "確定刪除？";
      setTimeout(() => {
        delete del.dataset.armed;
        del.textContent = "刪除";
      }, 4000);
    });

    ops.append(sel, note, saveNote, del);
    row.append(head, body, ops);
    return row;
  }

  function render() {
    renderFilters();
    const list = $("fbk-list");
    list.textContent = "";
    if (!items.length) {
      const label = filter ? "「" + F.statusLabel(filter) + "」" : "";
      list.append(el("li", "rmd-empty", "目前沒有" + label + "的許願。"));
      return;
    }
    items.forEach((it) => list.append(renderItem(it)));
  }

  async function load() {
    status("載入中…");
    try {
      const url = F.FEEDBACK_URL + (filter ? "?status=" + encodeURIComponent(filter) : "");
      const res = await UIAuth.apiFetch(url, { credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      items = data.items || [];
      counts = data.counts || {};
      status("");
    } catch (e) {
      items = [];
      status("無法讀取許願清單（" + e.message + "），重新整理再試一次", true);
    }
    render();
  }

  function open() {
    $("feedback").hidden = false;
    load();
  }

  $("fbk-refresh").addEventListener("click", load);

  window.FeedbackAdmin = { open };
})();
