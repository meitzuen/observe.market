// Cache-busting guard for shared assets.
//
// Pages load shared CSS/JS as `assets/ui.css?v=<tag>`. Browsers and the CDN cache
// by URL, so editing an asset without changing <tag> ships new HTML with stale
// CSS/JS (this broke the rule-box cards after #46). asset-versions.json records,
// for every versioned asset, the tag pages use and a hash of the file. The unit
// test fails when the file changed but the tag did not.
//
//   node asset-versions.js --update   # after bumping ?v=, refresh the record
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DOCS = path.resolve(__dirname, "../../docs");
const RECORD = path.join(__dirname, "asset-versions.json");
const REF = /(?:src|href)="([^"?#]*assets\/[^"?#]+)\?v=([^"&#]+)"/g;

function htmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return htmlFiles(p);
    return e.name.endsWith(".html") ? [p] : [];
  });
}

// CRLF-normalised so Windows checkouts hash the same as CI.
function hashFile(file) {
  const text = fs.readFileSync(file).toString("utf8").replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

// { "assets/ui.css": { versions: { rulebox1: ["gap.html", …] }, missing: false, hash } }
function collect() {
  const assets = {};
  for (const html of htmlFiles(DOCS)) {
    const page = path.relative(DOCS, html).split(path.sep).join("/");
    for (const [, src, v] of fs.readFileSync(html, "utf8").matchAll(REF)) {
      const file = path.resolve(path.dirname(html), src);
      const key = path.relative(DOCS, file).split(path.sep).join("/");
      const a = (assets[key] ||= { versions: {}, file });
      (a.versions[v] ||= []).push(page);
    }
  }
  for (const a of Object.values(assets)) {
    a.missing = !fs.existsSync(a.file);
    a.hash = a.missing ? null : hashFile(a.file);
  }
  return assets;
}

function readRecord() {
  return fs.existsSync(RECORD) ? JSON.parse(fs.readFileSync(RECORD, "utf8")) : {};
}

function update() {
  const record = {};
  for (const [key, a] of Object.entries(collect()).sort(([x], [y]) => x.localeCompare(y))) {
    const vs = Object.keys(a.versions);
    if (vs.length !== 1) throw new Error(`${key} 在不同頁面用了不同版本號：${vs.join(", ")}`);
    if (a.missing) throw new Error(`${key} 不存在`);
    record[key] = { v: vs[0], hash: a.hash };
  }
  fs.writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");
  return record;
}

module.exports = { collect, readRecord, update, RECORD };

if (require.main === module && process.argv.includes("--update")) {
  const r = update();
  console.log(`已更新 ${path.relative(process.cwd(), RECORD)}（${Object.keys(r).length} 個檔案）`);
}
