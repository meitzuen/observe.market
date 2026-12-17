(function (root) {
  "use strict";

  const PERCENT_STEPS = [0.5, 1, 2, 3, 4];
  // "股價" view: start-close bands, each with its own absolute price targets.
  // Under 100 the targets step by 25 from the band's top; from 100 up, bands
  // are 100 wide and targets start at the band's top, stepping by 100.
  const PRICE_BANDS = (() => {
    const bands = [
      { label: "50 元以下", min: 0, max: 50, targets: [50, 75, 100, 125, 150] },
      { label: "50 – 100 元", min: 50, max: 100, targets: [100, 125, 150, 175, 200] },
    ];
    for (let lo = 100; lo < 1000; lo += 100) {
      const hi = lo + 100;
      bands.push({
        label: lo + " – " + hi + " 元",
        min: lo,
        max: hi,
        targets: [0, 1, 2, 3, 4].map((k) => hi + k * 100),
      });
    }
    for (let lo = 1000; lo < 3000; lo += 500) {
      const hi = lo + 500;
      bands.push({
        label: lo + " – " + hi + " 元",
        min: lo,
        max: hi,
        targets: [0, 1, 2, 3, 4].map((k) => hi + k * 250),
      });
    }
    bands.push({
      label: "3000 元以上",
      min: 3000,
      max: Infinity,
      targets: [3500, 4000, 4500, 5000, 5500],
    });
    return bands;
  })();

  function priceTargets(startClose) {
    const b = PRICE_BANDS.find((x) => startClose >= x.min && startClose < x.max);
    return b ? b.targets : [];
  }
  const EPS = 1e-9;
  // Prices are not adjusted for ex-rights/splits, so a single-day move beyond
  // this is flagged (same threshold as src/tool_backtest.py).
  const SPLIT_PCT = 0.105;

  // Surge start = the lowest close before the highest close. Ties on the low
  // take the latest day (closest to the run-up); ties on the peak take the
  // first day. Returns null when the stock never rose above its first close.
  function findSurgeStart(rows) {
    if (!rows.length) return null;
    let peakIdx = 0;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].close > rows[peakIdx].close) peakIdx = i;
    }
    if (peakIdx === 0) return null;
    let startIdx = 0;
    for (let i = 1; i <= peakIdx; i++) {
      if (rows[i].close <= rows[startIdx].close) startIdx = i;
    }
    return { startIdx, peakIdx };
  }

  // Point (NT$) milestones: 1000+ closes use 250..1250 (step 250), 100+ use
  // 100..500 (step 100), below 100 use 25..125 (step 25).
  function pointTiers(startClose) {
    if (startClose >= 1000) return [250, 500, 750, 1000, 1250];
    return startClose >= 100
      ? [100, 200, 300, 400, 500]
      : [25, 50, 75, 100, 125];
  }

  // Trading days from the start row to the first later close at or above
  // target, or null if it never got there.
  function daysToReach(rows, startIdx, target) {
    const tol = EPS * Math.max(1, Math.abs(target));
    for (let j = startIdx + 1; j < rows.length; j++) {
      if (rows[j].close >= target - tol) return j - startIdx;
    }
    return null;
  }

  // Index of the first later close at or above target, or null.
  function indexToReach(rows, startIdx, target) {
    const tol = EPS * Math.max(1, Math.abs(target));
    for (let j = startIdx + 1; j < rows.length; j++) {
      if (rows[j].close >= target - tol) return j;
    }
    return null;
  }

  // Moves beyond the daily price limit after the start day: likely ex-rights
  // or a split that the raw prices do not reflect. When the history skips
  // days (a gap in our data), the move spans several sessions, so the limit
  // compounds: up to 1.1^n - 1 up and 1 - 0.9^n down over n sessions, with
  // n counted as weekdays (holidays only make it looser, never stricter).
  function sessionsBetween(a, b) {
    const n = weekdays(a, b);
    return Number.isFinite(n) && n > 1 ? n : 1;
  }

  function limitFor(n) {
    const tol = SPLIT_PCT - 0.1; // same slack as the single-day threshold
    return { up: Math.pow(1.1, n) - 1 + tol, down: 1 - Math.pow(0.9, n) + tol };
  }

  function findAnomalies(rows, startIdx) {
    const out = [];
    for (let i = startIdx + 1; i < rows.length; i++) {
      const change = rows[i].close / rows[i - 1].close - 1;
      const sessions = sessionsBetween(rows[i - 1].date, rows[i].date);
      const lim = limitFor(sessions);
      if (change > lim.up || change < -lim.down) {
        out.push({
          idx: i,
          date: rows[i].date,
          prevClose: rows[i - 1].close,
          close: rows[i].close,
          change,
          sessions,
        });
      }
    }
    return out;
  }

  // Trading days (from a calendar shared by all loaded stocks) that fall
  // between the start day and this stock's last row but are missing from it.
  function findMissingDays(rows, startIdx, calendar) {
    if (!calendar || !calendar.length) return [];
    const have = new Set(rows.map((r) => r.date));
    const from = rows[startIdx].date;
    const to = rows[rows.length - 1].date;
    return calendar.filter((d) => d > from && d <= to && !have.has(d));
  }

  // Mon-Fri days after a, up to and including b (public holidays count).
  function weekdays(a, b) {
    const end = Date.parse(b);
    if (!Number.isFinite(end) || !Number.isFinite(Date.parse(a))) return NaN;
    let n = 0;
    for (let t = Date.parse(a) + 86400000; t <= end; t += 86400000) {
      const dow = new Date(t).getUTCDay();
      if (dow !== 0 && dow !== 6) n++;
    }
    return n;
  }

  // Milestone for one target: days, plus when/where it was hit. suspect = hit
  // after an anomaly, or never hit while an anomaly sits in the way.
  function milestone(rows, startIdx, label, target, firstAnomalyIdx, dayIndex) {
    const hit = indexToReach(rows, startIdx, target);
    const afterAnomaly = firstAnomalyIdx != null;
    if (hit == null) {
      return { label, target, days: null, suspect: afterAnomaly };
    }
    return {
      label,
      target,
      days: dayIndex ? dayIndex(hit) - dayIndex(startIdx) : hit - startIdx,
      date: rows[hit].date,
      close: rows[hit].close,
      suspect: afterAnomaly && hit >= firstAnomalyIdx,
    };
  }

  // Trading days since the previous hit milestone (the start day for the
  // first one), stored as m.gap.
  function addGaps(list) {
    let prev = 0;
    for (const m of list) {
      if (!m || m.days == null) continue;
      m.gap = m.days - prev;
      prev = m.days;
    }
  }

  // opts.calendar (sorted trading dates) makes day counts calendar-based, so
  // days missing from this stock's history still count, and lists them as
  // missingDays. opts.startDate pins the start day; otherwise it is auto-detected. Returns
  // null when there is no rise (auto) or the date is not a trading day (pinned).
  function analyzeSurge(history, opts) {
    const rows = history
      .filter((r) => Number.isFinite(r.close) && r.close > 0)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const pinned = opts && opts.startDate;
    let startIdx, peakIdx;
    if (pinned) {
      startIdx = rows.findIndex((r) => r.date === pinned);
      if (startIdx < 0) return null;
      peakIdx = startIdx;
      for (let i = startIdx + 1; i < rows.length; i++) {
        if (rows[i].close > rows[peakIdx].close) peakIdx = i;
      }
    } else {
      const found = findSurgeStart(rows);
      if (!found) return null;
      ({ startIdx, peakIdx } = found);
    }
    const startClose = rows[startIdx].close;

    const anomalies = findAnomalies(rows, startIdx);
    const firstAnomalyIdx = anomalies.length ? anomalies[0].idx : null;

    const calendar = opts && opts.calendar;
    let dayIndex = null;
    if (calendar && calendar.length) {
      const pos = new Map(calendar.map((d, i) => [d, i]));
      // Every row date must be on the calendar, otherwise fall back to rows.
      if (rows.every((r) => pos.has(r.date))) dayIndex = (i) => pos.get(rows[i].date);
    }
    const missingDays = dayIndex ? findMissingDays(rows, startIdx, calendar) : [];

    const percent = PERCENT_STEPS.map((p) =>
      milestone(
        rows,
        startIdx,
        "+" + Math.round(p * 100) + "%",
        startClose * (1 + p),
        firstAnomalyIdx,
        dayIndex,
      ),
    );
    const points = pointTiers(startClose).map((pt) =>
      milestone(rows, startIdx, "+" + pt + "元", startClose + pt, firstAnomalyIdx, dayIndex),
    );

    const prices = priceTargets(startClose).map((p) =>
      milestone(rows, startIdx, p + "元", p, firstAnomalyIdx, dayIndex),
    );

    addGaps(percent);
    addGaps(points);
    addGaps(prices);

    return {
      startIdx,
      startDate: rows[startIdx].date,
      startClose,
      peakDate: rows[peakIdx].date,
      peakClose: rows[peakIdx].close,
      lastClose: rows[rows.length - 1].close,
      // The run-up may have begun before our data does.
      startAtDataEdge: startIdx === 0,
      anomalies,
      missingDays,
      percent,
      points,
      prices,
    };
  }

  const api = {
    PRICE_BANDS,
    priceTargets,
    findSurgeStart,
    pointTiers,
    daysToReach,
    findAnomalies,
    weekdays,
    findMissingDays,
    analyzeSurge,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Surge = api;
})(typeof window !== "undefined" ? window : globalThis);
