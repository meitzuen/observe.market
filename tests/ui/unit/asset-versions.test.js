const test = require("node:test");
const assert = require("node:assert");
const { collect, readRecord } = require("../asset-versions.js");

const FIX = "改完 ?v= 後在 tests/ui 執行 `npm run asset-versions` 更新紀錄。";
const assets = collect();
const record = readRecord();

test("every versioned asset reference points at a real file", () => {
  const missing = Object.entries(assets).filter(([, a]) => a.missing).map(([k]) => k);
  assert.deepStrictEqual(missing, [], `找不到檔案：${missing.join(", ")}`);
});

test("each shared asset uses one ?v= tag on every page", () => {
  const mixed = Object.entries(assets)
    .filter(([, a]) => Object.keys(a.versions).length > 1)
    .map(([k, a]) => `${k} → ${Object.entries(a.versions).map(([v, ps]) => `${v}（${ps.length} 頁，如 ${ps[0]}）`).join("、")}`);
  assert.deepStrictEqual(mixed, [], `同一個檔案用了不同版本號，請統一：\n${mixed.join("\n")}`);
});

test("an asset whose content changed also changed its ?v= tag", () => {
  const problems = [];
  for (const [key, a] of Object.entries(assets)) {
    if (a.missing) continue;
    const v = Object.keys(a.versions)[0];
    const rec = record[key];
    if (!rec) problems.push(`${key}：新的版本化檔案，尚未記錄。${FIX}`);
    else if (rec.hash !== a.hash && rec.v === v)
      problems.push(`${key}：內容改了但 ?v=${v} 沒換，線上會吃到舊快取。請在所有引用它的頁面換新的版本號，再到 tests/ui 執行 npm run asset-versions 更新紀錄。`);
    else if (rec.hash !== a.hash || rec.v !== v) problems.push(`${key}：紀錄過期（紀錄 v=${rec.v}，頁面 v=${v}）。${FIX}`);
  }
  for (const key of Object.keys(record)) if (!assets[key]) problems.push(`${key}：頁面已不再引用，${FIX}`);
  assert.deepStrictEqual(problems, [], problems.join("\n"));
});
