(function (root) {
  "use strict";

  // Minimal RFC 4180 CSV builder. Loaded as window.UICsv.

  // Quote a cell when it holds a comma, quote, CR or LF; double inner quotes.
  // null / undefined / NaN become an empty cell.
  function csvCell(v) {
    if (v == null || (typeof v === "number" && Number.isNaN(v))) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  // columns: [{ key, get(row) }]. The header row is the column keys.
  // Lines end in CRLF, as RFC 4180 and Excel expect.
  function toCSV(rows, columns) {
    const lines = [columns.map((c) => csvCell(c.key)).join(",")];
    for (const row of rows) {
      lines.push(columns.map((c) => csvCell(c.get(row))).join(","));
    }
    return lines.join("\r\n") + "\r\n";
  }

  // Trigger a browser download. A UTF-8 BOM is prepended so Excel opens
  // Chinese names correctly.
  function downloadCSV(filename, text) {
    const blob = new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  const api = { csvCell, toCSV, downloadCSV };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.UICsv = api;
})(typeof window !== "undefined" ? window : globalThis);
