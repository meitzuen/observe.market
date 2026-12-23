// 美國法案進度（docs/us-bills.html）與經濟行事曆（docs/econ-calendar.html）共用的純函式。
// 資料在 us-bills.json；node 單元測試也用這支。
(function (root) {
  "use strict";

  const STEPS = ["提案", "委員會", "眾院", "參院", "總統", "施行"];
  const STAGES = {
    done: { mark: "", say: "已完成" },
    now: { mark: "進行中", say: "進行中" },
    fail: { mark: "✕", say: "未通過" },
    todo: { mark: "", say: "未到" },
  };
  const STATUSES = ["等待簽署", "卡關", "已立法", "審議中"];
  const DIRS = ["壓力", "雙向", "觀望"];

  function filterBills(bills, status) {
    return status ? bills.filter((b) => b.status === status) : bills.slice();
  }

  // 選到的法案被篩掉時，改選第一個
  function pickBill(bills, id) {
    return bills.find((b) => b.id === id) || bills[0] || null;
  }

  function trackLabel(stages) {
    return stages.map((s, i) => STEPS[i] + STAGES[s].say).join("、");
  }

  function upcoming(events, today) {
    return events.filter((e) => e.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  }

  // 轉成經濟行事曆的事件格式
  function calendarEvents(data) {
    return data.events.map((e) => ({
      date: e.date,
      time: null,
      category: "bill",
      importance: e.importance,
      title: e.title,
      note: e.note || "",
      estimated: !!e.estimated,
      source: "",
      bill: e.bill,
    }));
  }

  const api = { STEPS, STAGES, STATUSES, DIRS, filterBills, pickBill, trackLabel, upcoming, calendarEvents };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.UsBills = api;
})(typeof window !== "undefined" ? window : this);
