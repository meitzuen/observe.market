(function (root) {
  "use strict";

  // Pure helpers for econ-calendar.html. Loaded as window.EconCal.
  // Every date/time in an event is Taipei time (UTC+8, no DST).

  const CATS = {
    us: { label: "美國總經", color: "#7fb0ff" },
    cb: { label: "央行利率", color: "#5fd0e6" },
    tw: { label: "台股市場", color: "#ff7a7e" },
    usm: { label: "美股市場", color: "#b99cff" },
    er: { label: "財報與產業", color: "#f5b544" },
    bill: { label: "美國法案", color: "#7ddc9a" },
  };
  // 美國法案來自 us-bills.json，不在行事曆 API 裡，所以不能上傳，訂閱網址也不含。
  const API_CATS = Object.keys(CATS).filter((k) => k !== "bill");
  const LABEL_TO_CAT = Object.fromEntries(Object.entries(CATS).map(([k, v]) => [v.label, k]));
  const FIELDS = ["date", "time", "category", "importance", "title", "note", "estimated", "source", "uid"];

  const pad = (n) => String(n).padStart(2, "0");

  // ---- parsing uploads -----------------------------------------------------

  // RFC 4180: quoted cells, doubled quotes, CRLF or LF. Returns string[][].
  function parseCSV(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let q = false;
    const s = String(text).replace(/^﻿/, "");
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === '"' && s[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ",") {
        row.push(cell);
        cell = "";
      } else if (c === "\n" || c === "\r") {
        if (c === "\r" && s[i + 1] === "\n") i++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else cell += c;
    }
    if (cell !== "" || row.length) {
      row.push(cell);
      rows.push(row);
    }
    return rows.filter((r) => r.some((x) => x.trim() !== ""));
  }

  function truthy(v) {
    if (typeof v === "boolean") return v;
    return /^(1|true|y|yes|是|預估)$/i.test(String(v == null ? "" : v).trim());
  }

  // One raw object -> {event} or {error}. `line` is used in error messages.
  function normalizeEvent(raw, line) {
    const r = raw || {};
    const where = "第 " + line + " 筆";
    const date = String(r.date == null ? "" : r.date).trim().replace(/\//g, "-");
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date);
    if (!m) return { error: where + "：日期需為 YYYY-MM-DD" };
    const iso = m[1] + "-" + pad(m[2]) + "-" + pad(m[3]);
    const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (dt.getUTCMonth() !== +m[2] - 1 || dt.getUTCDate() !== +m[3]) return { error: where + "：日期不存在" };
    let time = String(r.time == null ? "" : r.time).trim();
    if (time) {
      const t = /^(\d{1,2}):(\d{2})$/.exec(time);
      if (!t || +t[1] > 23 || +t[2] > 59) return { error: where + "：時間需為 HH:MM（台北）" };
      time = pad(t[1]) + ":" + t[2];
    }
    let cat = String(r.category == null ? "" : r.category).trim();
    if (LABEL_TO_CAT[cat]) cat = LABEL_TO_CAT[cat];
    if (!API_CATS.includes(cat)) return { error: where + "：類別需為 " + API_CATS.join("/") };
    const rawImp = String(r.importance == null ? "" : r.importance).trim();
    const importance = rawImp === "" ? 2 : /^★+$/.test(rawImp) ? rawImp.length : Number(rawImp);
    if (!(importance >= 1 && importance <= 3) || !Number.isInteger(importance))
      return { error: where + "：重要程度需為 1~3" };
    const title = String(r.title == null ? "" : r.title).trim();
    if (!title) return { error: where + "：缺少標題" };
    const ev = {
      date: iso,
      time: time || null,
      category: cat,
      importance,
      title: title.slice(0, 120),
      note: String(r.note == null ? "" : r.note).trim().slice(0, 300),
      estimated: truthy(r.estimated),
      source: String(r.source == null ? "" : r.source).trim().slice(0, 300),
    };
    if (r.uid) ev.uid = String(r.uid).trim().slice(0, 120);
    return { event: ev };
  }

  // A .json ({events:[…]} or […]) or .csv (header row with FIELDS) upload.
  function parseUpload(name, text) {
    let raws;
    if (/\.json$/i.test(name) || /^\s*[[{]/.test(text)) {
      let j;
      try {
        j = JSON.parse(text);
      } catch (e) {
        return { events: [], errors: ["JSON 格式錯誤：" + e.message] };
      }
      raws = Array.isArray(j) ? j : j && j.events;
      if (!Array.isArray(raws)) return { events: [], errors: ["JSON 需為陣列或 {\"events\": [...]}"] };
    } else {
      const rows = parseCSV(text);
      if (!rows.length) return { events: [], errors: ["檔案是空的"] };
      const head = rows[0].map((h) => h.trim().toLowerCase());
      if (!head.includes("date") || !head.includes("title"))
        return { events: [], errors: ["CSV 第一列需為欄位名稱：" + FIELDS.join(",")] };
      raws = rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] == null ? "" : r[i]])));
    }
    const events = [];
    const errors = [];
    raws.forEach((r, i) => {
      const out = normalizeEvent(r, i + 1);
      if (out.error) errors.push(out.error);
      else events.push(out.event);
    });
    return { events, errors };
  }

  function templateCSV() {
    const cell = (v) => (/[",\r\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    const rows = [
      FIELDS.slice(0, 8),
      ["2027-01-14", "14:00", "er", 3, "台積電 Q4 法說會", "含全年展望", 1, "https://investor.tsmc.com/"],
      ["2027-02-11", "", "tw", 3, "台股開紅盤", "", 0, "證交所"],
    ];
    return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  }

  // ---- calendar math -------------------------------------------------------

  // Taipei calendar date of an instant.
  function taipeiToday(now) {
    const d = new Date((now || new Date()).getTime() + 8 * 3600000);
    return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
  }

  // Epoch ms of an event (all-day events count as 23:59 Taipei).
  function eventTime(e) {
    const [y, m, d] = e.date.split("-").map(Number);
    const [h, mi] = (e.time || "23:59").split(":").map(Number);
    return Date.UTC(y, m - 1, d, h - 8, mi);
  }

  function addDays(iso, n) {
    const [y, m, d] = iso.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return t.getUTCFullYear() + "-" + pad(t.getUTCMonth() + 1) + "-" + pad(t.getUTCDate());
  }

  function weekday(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  }

  // Sunday-first grid for month (1-12): 5 or 6 weeks of {date, inMonth}.
  function monthCells(year, month) {
    const first = year + "-" + pad(month) + "-01";
    const start = addDays(first, -weekday(first));
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const weeks = Math.ceil((weekday(first) + days) / 7);
    const out = [];
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(start, i);
      out.push({ date: d, inMonth: d.slice(0, 7) === first.slice(0, 7) });
    }
    return out;
  }

  function filterEvents(events, opt) {
    const o = opt || {};
    const cats = o.cats || Object.keys(CATS);
    return events.filter((e) => cats.includes(e.category) && e.importance >= (o.minImportance || 1));
  }

  function sortEvents(events) {
    return events.slice().sort((a, b) => a.date.localeCompare(b.date) || (a.time || "99").localeCompare(b.time || "99") || b.importance - a.importance);
  }

  function groupByDate(events) {
    const m = {};
    for (const e of sortEvents(events)) (m[e.date] = m[e.date] || []).push(e);
    return m;
  }

  function nextImportant(events, now) {
    const t = (now || new Date()).getTime();
    return sortEvents(events.filter((e) => e.importance === 3 && eventTime(e) >= t))[0] || null;
  }

  function daysBetween(fromIso, toIso) {
    const p = (s) => Date.UTC(...s.split("-").map((x, i) => (i === 1 ? x - 1 : +x)));
    return Math.round((p(toIso) - p(fromIso)) / 86400000);
  }

  // ---- ICS -----------------------------------------------------------------

  function icsText(s) {
    return String(s).replace(/\\/g, "\\\\").replace(/[;,]/g, (c) => "\\" + c).replace(/\r?\n/g, "\\n");
  }

  function toICS(events, stamp) {
    const L = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//observe.market//econ-calendar//ZH", "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:經濟重要事件行事曆", "X-WR-TIMEZONE:Asia/Taipei",
      "BEGIN:VTIMEZONE", "TZID:Asia/Taipei", "BEGIN:STANDARD", "DTSTART:19700101T000000",
      "TZOFFSETFROM:+0800", "TZOFFSETTO:+0800", "TZNAME:CST", "END:STANDARD", "END:VTIMEZONE",
    ];
    const ds = stamp || "20260101T000000Z";
    sortEvents(events).forEach((e, i) => {
      const d = e.date.replace(/-/g, "");
      L.push("BEGIN:VEVENT", "UID:" + icsText(e.uid || "econ-" + d + "-" + i) + "@observe.market", "DTSTAMP:" + ds);
      if (e.time) {
        const [h, m] = e.time.split(":").map(Number);
        const endH = Math.min(h + 1, 23);
        const endM = h + 1 > 23 ? 59 : m;
        L.push("DTSTART;TZID=Asia/Taipei:" + d + "T" + pad(h) + pad(m) + "00", "DTEND;TZID=Asia/Taipei:" + d + "T" + pad(endH) + pad(endM) + "00");
      } else {
        L.push("DTSTART;VALUE=DATE:" + d, "DTEND;VALUE=DATE:" + addDays(e.date, 1).replace(/-/g, ""));
      }
      const desc = [CATS[e.category].label, "★".repeat(e.importance), e.note, e.source].filter(Boolean).join(" / ");
      L.push("SUMMARY:" + icsText((e.estimated ? "[預估] " : "") + e.title), "DESCRIPTION:" + icsText(desc), "END:VEVENT");
    });
    L.push("END:VCALENDAR");
    return L.join("\r\n") + "\r\n";
  }

  const api = {
    CATS, API_CATS, FIELDS, parseCSV, normalizeEvent, parseUpload, templateCSV, taipeiToday, eventTime,
    addDays, weekday, monthCells, filterEvents, sortEvents, groupByDate, nextImportant, daysBetween, toICS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.EconCal = api;
})(typeof window !== "undefined" ? window : globalThis);
