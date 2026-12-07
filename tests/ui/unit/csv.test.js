const test = require("node:test");
const assert = require("node:assert");
const { csvCell, toCSV } = require("../../../docs/assets/csv.js");

test("csvCell leaves plain values alone", () => {
  assert.strictEqual(csvCell("2330"), "2330");
  assert.strictEqual(csvCell(12.5), "12.5");
  assert.strictEqual(csvCell("台積電"), "台積電");
});

test("csvCell quotes commas, quotes and newlines", () => {
  assert.strictEqual(csvCell("a,b"), '"a,b"');
  assert.strictEqual(csvCell('say "hi"'), '"say ""hi"""');
  assert.strictEqual(csvCell("a\nb"), '"a\nb"');
});

test("csvCell turns null / undefined / NaN into empty cells", () => {
  assert.strictEqual(csvCell(null), "");
  assert.strictEqual(csvCell(undefined), "");
  assert.strictEqual(csvCell(NaN), "");
  assert.strictEqual(csvCell(0), "0");
});

test("toCSV writes a header of keys and CRLF rows in order", () => {
  const cols = [
    { key: "stock_code", get: (r) => r.id },
    { key: "name", get: (r) => r.name },
  ];
  const out = toCSV(
    [
      { id: "0050", name: "元大台灣50" },
      { id: "2330", name: "台積,電" },
    ],
    cols,
  );
  assert.strictEqual(out, 'stock_code,name\r\n0050,元大台灣50\r\n2330,"台積,電"\r\n');
});

test("toCSV with no rows is just the header", () => {
  assert.strictEqual(toCSV([], [{ key: "stock_code", get: () => "" }]), "stock_code\r\n");
});
