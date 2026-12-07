const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const W = require("../../../docs/assets/watchlist-convert.js");

const FIX = path.join(__dirname, "..", "fixtures", "watchlist");
// Real 國泰 export with synthetic group contents (some streams span non-contiguous mini sectors).
const DSL = fs.readFileSync(path.join(FIX, "cathay-sample.dsl"));
// Real 富邦 export: one group, 2881 富邦金 + 00400A.
const INS = fs.readFileSync(path.join(FIX, "fubon-sample.ins"));
const big5 = (b) => new TextDecoder("big5").decode(b);

test("readCfb lists every stream of the 國泰 file", () => {
  const streams = W.readCfb(new Uint8Array(DSL));
  const lists = Object.keys(streams).filter((n) => n.startsWith("FileContentSymbolList_"));
  assert.equal(lists.length, 21);
  assert.equal(streams._SSHeader_.length, 36);
});

test("readCfb rejects non-OLE input", () => {
  assert.throws(() => W.readCfb(new Uint8Array(INS)), /OLE/);
});

test("parseDsl keeps group order and sub-categories, strips .TW/.TE", () => {
  const groups = W.parseDsl(new Uint8Array(DSL));
  assert.equal(groups.length, 21);
  assert.deepEqual(groups[0], {
    name: "測試群組",
    sections: [
      { sub: "上游", codes: ["2330", "2317"] },
      { sub: "下游", codes: ["2317", "3595"] },
    ],
  });
  assert.deepEqual(groups[1], {
    name: "無子分類",
    sections: [{ sub: null, codes: ["0050", "00400A"] }],
  });
  assert.equal(groups[20].name, "群組20");
});

test("groupCodes flattens and de-duplicates in order", () => {
  const g = W.parseSymbolList("1,X;散熱,三雄:,3653.TW,3017.TW,液冷:,3017.TW,3595.TE");
  assert.deepEqual(W.groupCodes(g), ["3653", "3017", "3595"]);
});

test("renderIns + encodeBig5 reproduce the real 富邦 file byte for byte", () => {
  const text = W.renderIns([
    {
      name: "群組1",
      items: [
        { code: "2881", name: "富邦金" },
        { code: "00400A", name: "主動國泰動能高息" },
      ],
    },
  ]);
  assert.deepEqual(Buffer.from(W.encodeBig5(text)), INS);
});

test("parseIns reads the real 富邦 file", () => {
  assert.deepEqual(W.parseIns(big5(INS)), [
    {
      name: "群組1",
      items: [
        { code: "2881", name: "富邦金" },
        { code: "00400A", name: "主動國泰動能高息" },
      ],
    },
  ]);
});

test("convert looks names up in stock_info and reports missing codes", () => {
  const groups = W.parseDsl(new Uint8Array(DSL)).slice(0, 2);
  const info = {
    2330: { name: "台積電", type: "twse" },
    2317: { name: "鴻海", type: "twse" },
    "0050": "元大台灣50",
  };
  const { groups: out, missing } = W.convert(groups, info, "group");
  assert.deepEqual(out[0].items, [
    { code: "2330", name: "台積電" },
    { code: "2317", name: "鴻海" },
    { code: "3595", name: "3595" },
  ]);
  assert.deepEqual(missing, ["3595", "00400A"]);
});

test("convert split=sub makes one group per sub-category", () => {
  const groups = W.parseDsl(new Uint8Array(DSL)).slice(0, 2);
  const { groups: out } = W.convert(groups, {}, "sub");
  assert.deepEqual(
    out.map((g) => g.name),
    ["測試群組-上游", "測試群組-下游", "無子分類"],
  );
});

test("merge replaces same-name groups in place and keeps 富邦-only ones", () => {
  const old = [
    { name: "富邦獨有", items: [{ code: "2881", name: "富邦金" }] },
    { name: "散熱", items: [{ code: "1101", name: "台泥" }] },
  ];
  const incoming = [
    { name: "散熱", items: [{ code: "3017", name: "奇鋐" }] },
    { name: "PCB", items: [{ code: "3037", name: "欣興" }] },
  ];
  const out = W.merge(old, incoming);
  assert.deepEqual(
    out.map((g) => g.name),
    ["富邦獨有", "散熱", "PCB"],
  );
  assert.equal(out[1].items[0].code, "3017");
});

test("round trip: render → encode → decode → parse", () => {
  const groups = [
    { name: "記憶體", items: [{ code: "2408", name: "南亞科" }] },
    { name: "ETF", items: [{ code: "0050", name: "元大台灣50" }] },
  ];
  assert.deepEqual(W.parseIns(big5(W.encodeBig5(W.renderIns(groups)))), groups);
});

test("warnings flag more than 100 groups", () => {
  const many = Array.from({ length: 101 }, (_, i) => ({
    name: `g${i}`,
    items: [],
  }));
  assert.equal(W.warnings(many).length, 1);
  assert.equal(W.warnings(many.slice(0, 5)).length, 0);
});

test("encodeBig5 picks the standard code for duplicated chars (十 → A451)", () => {
  assert.deepEqual([...W.encodeBig5("十銓")], [0xa4, 0x51, 0xbb, 0xcd]);
  assert.deepEqual([...W.encodeBig5("A?")], [0x41, 0x3f]);
});
