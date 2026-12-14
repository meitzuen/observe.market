const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("../../../docs/assets/econ-calendar.js");

test("parseCSV handles quotes, CRLF and BOM", () => {
  const rows = C.parseCSV('﻿a,b\r\n"x,1","say ""hi"""\n\n');
  assert.deepEqual(rows, [["a", "b"], ["x,1", 'say "hi"']]);
});

test("normalizeEvent validates and fills defaults", () => {
  const ok = C.normalizeEvent({ date: "2027/1/8", time: "8:30", category: "美國總經", title: " 非農 " }, 1);
  assert.deepEqual(ok.event, {
    date: "2027-01-08", time: "08:30", category: "us", importance: 2,
    title: "非農", note: "", estimated: false, source: "",
  });
  assert.equal(C.normalizeEvent({ date: "2027-01-08", category: "tw", title: "x", importance: "★★★" }, 1).event.importance, 3);
  assert.equal(C.normalizeEvent({ date: "2027-01-08", category: "tw", title: "x", estimated: "預估" }, 1).event.estimated, true);
  assert.match(C.normalizeEvent({ date: "2027-02-30", category: "tw", title: "x" }, 2).error, /第 2 筆.*不存在/);
  assert.match(C.normalizeEvent({ date: "2027-02-01", time: "25:00", category: "tw", title: "x" }, 1).error, /時間/);
  assert.match(C.normalizeEvent({ date: "2027-02-01", category: "xx", title: "x" }, 1).error, /類別/);
  assert.match(C.normalizeEvent({ date: "2027-02-01", category: "tw", title: "x", importance: 5 }, 1).error, /重要程度/);
  assert.match(C.normalizeEvent({ date: "2027-02-01", category: "tw" }, 1).error, /標題/);
});

test("parseUpload reads the CSV template and JSON shapes", () => {
  const csv = C.parseUpload("a.csv", C.templateCSV());
  assert.equal(csv.errors.length, 0);
  assert.equal(csv.events.length, 2);
  assert.equal(csv.events[0].estimated, true);
  assert.equal(csv.events[1].time, null);
  const arr = C.parseUpload("a.json", JSON.stringify([{ date: "2027-01-01", category: "tw", title: "x" }, { date: "bad" }]));
  assert.equal(arr.events.length, 1);
  assert.equal(arr.errors.length, 1);
  assert.match(C.parseUpload("a.json", "{oops").errors[0], /JSON/);
  assert.match(C.parseUpload("a.csv", "x,y\n1,2").errors[0], /欄位/);
});

test("bundled seed file is valid", () => {
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../docs/assets/econ-calendar-seed.json"), "utf8"));
  const r = C.parseUpload("seed.json", JSON.stringify(seed));
  assert.deepEqual(r.errors, []);
  assert.ok(r.events.length > 50);
  const uids = r.events.filter((e) => e.uid).map((e) => e.uid);
  assert.equal(new Set(uids).size, uids.length);
});

test("monthCells is Sunday-first and covers whole weeks", () => {
  const dec = C.monthCells(2026, 12);
  assert.equal(dec.length, 35);
  assert.equal(dec[0].date, "2026-11-29");
  assert.equal(dec[0].inMonth, false);
  assert.equal(dec.filter((c) => c.inMonth).length, 31);
  assert.equal(C.monthCells(2027, 2).length, 35); // Feb 2027 starts Monday: 5 weeks
  assert.equal(C.monthCells(2027, 5).length, 42); // May 2027 starts Saturday: 6 weeks
});

test("taipeiToday and nextImportant use Taipei time", () => {
  assert.equal(C.taipeiToday(new Date("2026-12-14T17:00:00Z")), "2026-12-15");
  const evs = [
    { date: "2027-01-28", time: "03:00", category: "cb", importance: 3, title: "FOMC" },
    { date: "2027-01-13", time: "21:30", category: "us", importance: 3, title: "CPI" },
    { date: "2027-01-10", time: null, category: "tw", importance: 2, title: "營收" },
  ];
  assert.equal(C.nextImportant(evs, new Date("2027-01-01T00:00:00Z")).title, "CPI");
  assert.equal(C.nextImportant(evs, new Date("2027-01-13T13:31:00Z")).title, "FOMC");
  assert.equal(C.nextImportant(evs, new Date("2027-02-01T00:00:00Z")), null);
  assert.equal(C.daysBetween("2026-12-14", "2027-01-13"), 30);
});

test("filterEvents and groupByDate", () => {
  const evs = [
    { date: "2027-01-02", time: null, category: "tw", importance: 2, title: "b" },
    { date: "2027-01-02", time: "09:00", category: "us", importance: 3, title: "a" },
  ];
  assert.equal(C.filterEvents(evs, { cats: ["us"] }).length, 1);
  assert.equal(C.filterEvents(evs, { minImportance: 3 }).length, 1);
  assert.deepEqual(C.groupByDate(evs)["2027-01-02"].map((e) => e.title), ["a", "b"]);
});

test("toICS writes Taipei timed and all-day events", () => {
  const ics = C.toICS([
    { date: "2027-01-13", time: "23:30", category: "us", importance: 3, title: "CPI, 12月", note: "", estimated: false, source: "" },
    { date: "2027-02-11", time: null, category: "tw", importance: 3, title: "開紅盤", note: "", estimated: true, source: "", uid: "u1" },
  ]);
  assert.match(ics, /DTSTART;TZID=Asia\/Taipei:20270113T233000\r\nDTEND;TZID=Asia\/Taipei:20270113T235900/);
  assert.match(ics, /SUMMARY:CPI\\, 12月/);
  assert.match(ics, /DTSTART;VALUE=DATE:20270211\r\nDTEND;VALUE=DATE:20270212/);
  assert.match(ics, /SUMMARY:\[預估\] 開紅盤/);
  assert.match(ics, /UID:u1@observe.market/);
});
