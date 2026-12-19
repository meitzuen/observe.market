(function () {
  "use strict";

  // Dashboard card for the trading reminders that pop up on the site
  // (reminders.js). Loaded as window.ReminderEditor; open() after sign-in.

  const R = window.Reminders;
  const $ = (id) => document.getElementById(id);
  let saved = null;
  let draft = null;

  const snapshot = (c) => JSON.stringify({
    enabled: c.enabled,
    admin_only: c.admin_only,
    interval_minutes: c.interval_minutes,
    items: c.items.map((it) => ({ text: it.text.trim(), enabled: it.enabled !== false })),
  });
  const clone = (c) => ({ ...c, items: c.items.map((it) => ({ text: it.text, enabled: it.enabled !== false })) });

  function status(msg, err) {
    const el = $("rmd-status");
    el.textContent = msg; // text, never HTML
    el.classList.toggle("err", !!err);
  }

  function refreshButtons() {
    const dirty = saved && snapshot(saved) !== snapshot(draft);
    const empty = draft.items.some((it) => !it.text.trim());
    $("rmd-save").disabled = !dirty || empty;
    $("rmd-revert").disabled = !dirty;
    $("rmd-preview").disabled = !R.activeItems({ items: draft.items }).length;
    const on = draft.items.filter((it) => it.enabled !== false && it.text.trim()).length;
    $("rmd-count").textContent = draft.items.length ? "共 " + draft.items.length + " 則，" + on + " 則會隨機跳出" : "";
    if (empty) status("有空白的提醒，請填寫或刪除後再儲存", true);
    else if (dirty) status("尚未儲存");
  }

  function autoGrow(t) {
    t.style.height = "auto";
    t.style.height = t.scrollHeight + 2 + "px";
  }

  function button(label, cls, aria, onClick, disabled) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn " + cls;
    b.textContent = label;
    if (aria) b.setAttribute("aria-label", aria);
    b.disabled = !!disabled;
    b.addEventListener("click", onClick);
    return b;
  }

  function renderList(focusIndex) {
    const box = $("rmd-list");
    box.textContent = "";
    if (!draft.items.length) {
      const p = document.createElement("p");
      p.className = "rmd-empty";
      p.textContent = "還沒有提醒。用下方「新增一則」，或把整段規則貼進「一次貼上多則」。";
      box.append(p);
    }
    draft.items.forEach((it, i) => {
      const row = document.createElement("li");
      row.className = "rmd-item" + (it.enabled === false ? " is-off" : "");
      const num = document.createElement("span");
      num.className = "rmd-num";
      num.textContent = i + 1;
      const text = document.createElement("textarea");
      text.className = "rmd-input";
      text.rows = 1;
      text.maxLength = 300;
      text.value = it.text;
      text.setAttribute("aria-label", "第 " + (i + 1) + " 則提醒");
      text.addEventListener("input", () => {
        it.text = text.value;
        autoGrow(text);
        refreshButtons();
      });
      const toggle = document.createElement("label");
      toggle.className = "rmd-switch";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = it.enabled !== false;
      cb.addEventListener("change", () => {
        it.enabled = cb.checked;
        row.classList.toggle("is-off", !cb.checked);
        refreshButtons();
      });
      toggle.append(cb, document.createTextNode("啟用"));
      const ops = document.createElement("div");
      ops.className = "rmd-ops";
      const move = (d) => () => {
        const j = i + d;
        [draft.items[i], draft.items[j]] = [draft.items[j], draft.items[i]];
        renderList();
        refreshButtons();
      };
      ops.append(
        button("↑", "no-btn", "第 " + (i + 1) + " 則上移", move(-1), i === 0),
        button("↓", "no-btn", "第 " + (i + 1) + " 則下移", move(1), i === draft.items.length - 1),
        button("刪除", "no-btn rmd-del", "刪除第 " + (i + 1) + " 則", () => {
          draft.items.splice(i, 1);
          renderList();
          refreshButtons();
        }),
      );
      row.append(num, text, toggle, ops);
      box.append(row);
      requestAnimationFrame(() => autoGrow(text));
      if (i === focusIndex) requestAnimationFrame(() => text.focus());
    });
  }

  function renderSettings() {
    $("rmd-enabled").checked = draft.enabled;
    $("rmd-admin-only").checked = draft.admin_only;
    const sel = $("rmd-interval");
    if (![...sel.options].some((o) => Number(o.value) === draft.interval_minutes)) {
      const o = document.createElement("option");
      o.value = draft.interval_minutes;
      o.textContent = "每 " + draft.interval_minutes + " 分鐘";
      sel.append(o);
    }
    sel.value = String(draft.interval_minutes);
    $("rmd-body").classList.toggle("is-off", !draft.enabled);
  }

  function render() {
    renderSettings();
    renderList();
    refreshButtons();
  }

  async function open() {
    $("reminders").hidden = false;
    status("載入中…");
    try {
      // With the admin token, so "只在我登入時顯示" reminders come back too.
      const res = await UIAuth.apiFetch(R.REMINDERS_URL, { credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      saved = await res.json();
      status(saved.updated_at ? "最後更新：" + saved.updated_at : "尚未設定提醒");
    } catch (e) {
      saved = { enabled: true, admin_only: false, interval_minutes: 30, items: [] };
      status("無法讀取目前的提醒（" + e.message + "），重新整理再試一次", true);
    }
    saved.items = saved.items || [];
    draft = clone(saved);
    render();
  }

  async function save() {
    $("rmd-save").disabled = true;
    status("儲存中…");
    const body = JSON.parse(snapshot(draft));
    try {
      const res = await UIAuth.apiFetch(R.REMINDERS_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      saved = await res.json();
      draft = clone(saved);
      render();
      status("已儲存，訪客下次開頁面就會套用");
    } catch (e) {
      status("儲存失敗（" + e.message + "），請稍後再試", true);
      refreshButtons();
    }
  }

  $("rmd-enabled").addEventListener("change", (e) => {
    draft.enabled = e.target.checked;
    renderSettings();
    refreshButtons();
  });
  $("rmd-admin-only").addEventListener("change", (e) => {
    draft.admin_only = e.target.checked;
    refreshButtons();
  });
  $("rmd-interval").addEventListener("change", (e) => {
    draft.interval_minutes = Number(e.target.value);
    refreshButtons();
  });
  $("rmd-add").addEventListener("click", () => {
    draft.items.push({ text: "", enabled: true });
    renderList(draft.items.length - 1);
    refreshButtons();
  });
  $("rmd-bulk-add").addEventListener("click", () => {
    const parts = R.splitText($("rmd-bulk").value).map((t) => t.slice(0, 300));
    if (!parts.length) return;
    draft.items.push(...parts.map((text) => ({ text, enabled: true })));
    $("rmd-bulk").value = "";
    $("rmd-bulk-box").open = false;
    renderList();
    refreshButtons();
    status("已加入 " + parts.length + " 則，按「儲存提醒」後生效");
  });
  $("rmd-preview").addEventListener("click", () => {
    R.show(null, R.activeItems({ items: draft.items }));
  });
  $("rmd-save").addEventListener("click", save);
  $("rmd-revert").addEventListener("click", () => {
    draft = clone(saved);
    render();
    status("已取消變更");
  });

  window.ReminderEditor = { open };
})();
