(function (global) {
  "use strict";

  // 國泰證券自選股匯出檔 (.dsl) → 富邦證券自選股匯入檔 (.ins)。Pure functions, unit tested.
  //
  // 國泰 .dsl：OLE Compound File，每個 FileContentSymbolList_N stream 是一個群組，Big5 文字：
  //   1,<GUID>;群組名,子分類A:,2330.TW,2317.TW,子分類B:,3595.TE,...
  //   （沒有子分類時直接是 群組名,代號,代號,...）
  // 富邦 .ins：Big5 INI、CRLF：
  //   [FOLDER_V01]
  //   00=群組名;00
  //   (兩個空行)
  //   [00]
  //   00=2881:富邦金;0;0

  const MAX_INDEX = 100; // 富邦用兩位數編號 00~99

  // ---- OLE Compound File (MS-CFB) reader ----------------------------------
  const FREESECT = 0xffffffff;
  const ENDOFCHAIN = 0xfffffffe;
  const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

  // Returns { streamName: Uint8Array } for every stream (names only, no paths).
  function readCfb(bytes) {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (buf.length < 512 || !MAGIC.every((b, i) => buf[i] === b)) {
      throw new Error("不是有效的國泰 .dsl 檔（不是 OLE 格式）");
    }
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const u16 = (o) => dv.getUint16(o, true);
    const u32 = (o) => dv.getUint32(o, true);
    const secSize = 1 << u16(30);
    const miniSize = 1 << u16(32);
    const numFat = u32(44);
    const dirStart = u32(48);
    const miniCutoff = u32(56);
    const miniFatStart = u32(60);
    const difatStart = u32(68);
    const secOff = (s) => (s + 1) * secSize;

    // FAT sector list from header DIFAT + DIFAT chain
    const fatSecs = [];
    for (let i = 0; i < 109 && fatSecs.length < numFat; i++) fatSecs.push(u32(76 + i * 4));
    for (let s = difatStart, guard = 0; s !== ENDOFCHAIN && s !== FREESECT && fatSecs.length < numFat; guard++) {
      if (guard > 1e5) throw new Error("DIFAT 鏈結錯誤");
      const per = secSize / 4 - 1;
      for (let i = 0; i < per && fatSecs.length < numFat; i++) fatSecs.push(u32(secOff(s) + i * 4));
      s = u32(secOff(s) + per * 4);
    }
    const fat = [];
    for (const s of fatSecs) for (let i = 0; i < secSize / 4; i++) fat.push(u32(secOff(s) + i * 4));

    function chain(start, table) {
      const out = [];
      for (let s = start; s !== ENDOFCHAIN && s !== FREESECT; s = table[s]) {
        if (s >= table.length || out.length > table.length) throw new Error("FAT 鏈結錯誤");
        out.push(s);
      }
      return out;
    }
    function readChain(start) {
      const secs = chain(start, fat);
      const out = new Uint8Array(secs.length * secSize);
      secs.forEach((s, i) => out.set(buf.subarray(secOff(s), secOff(s) + secSize), i * secSize));
      return out;
    }

    const dir = readChain(dirStart);
    const ddv = new DataView(dir.buffer);
    const entries = [];
    for (let o = 0; o + 128 <= dir.length; o += 128) {
      const type = dir[o + 66];
      if (type === 0) continue;
      const nameLen = Math.max(0, ddv.getUint16(o + 64, true) - 2);
      let name = "";
      for (let i = 0; i < nameLen; i += 2) name += String.fromCharCode(ddv.getUint16(o + i, true));
      entries.push({
        name,
        type,
        start: ddv.getUint32(o + 116, true),
        size: ddv.getUint32(o + 120, true),
      });
    }
    const root = entries.find((e) => e.type === 5);
    const miniStream = root ? readChain(root.start) : new Uint8Array(0);
    let miniFat = [];
    if (miniFatStart !== ENDOFCHAIN && miniFatStart !== FREESECT) {
      const mf = readChain(miniFatStart);
      const mdv = new DataView(mf.buffer);
      for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(mdv.getUint32(i, true));
    }

    const streams = {};
    for (const e of entries) {
      if (e.type !== 2) continue;
      let data;
      if (e.size < miniCutoff) {
        const secs = chain(e.start, miniFat);
        data = new Uint8Array(secs.length * miniSize);
        secs.forEach((s, i) => data.set(miniStream.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize));
      } else {
        data = readChain(e.start);
      }
      streams[e.name] = data.slice(0, e.size);
    }
    return streams;
  }

  // ---- Big5 -----------------------------------------------------------------
  function big5Decoder() {
    return new TextDecoder("big5");
  }

  let encodeTable = null;
  // Browsers only encode UTF-8, so build char → Big5 bytes by decoding every pair.
  // Follows the WHATWG Big5 encoder: skip HKSCS lead bytes (< 0xA1), first code
  // wins, except these duplicated chars where the last one wins (十 → A451, 卅 → A4CA).
  const LAST_WINS = new Set(["═", "╞", "╡", "╪", "十", "卅"]);
  function buildEncodeTable() {
    const dec = big5Decoder();
    const table = new Map();
    const pair = new Uint8Array(2);
    for (let hi = 0xa1; hi <= 0xfe; hi++) {
      for (let lo = 0x40; lo <= 0xfe; lo++) {
        if (lo > 0x7e && lo < 0xa1) continue;
        pair[0] = hi;
        pair[1] = lo;
        const ch = dec.decode(pair);
        if (ch.length !== 1 || ch === "�") continue;
        if (!table.has(ch) || LAST_WINS.has(ch)) table.set(ch, (hi << 8) | lo);
      }
    }
    return table;
  }

  function encodeBig5(str) {
    if (!encodeTable) encodeTable = buildEncodeTable();
    const out = [];
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      if (cp < 0x80) {
        out.push(cp);
        continue;
      }
      const v = encodeTable.get(ch);
      if (v === undefined)
        out.push(0x3f); // "?"
      else out.push(v >> 8, v & 0xff);
    }
    return new Uint8Array(out);
  }

  // ---- 國泰 .dsl --------------------------------------------------------------
  function stripSuffix(sym) {
    return sym.trim().replace(/\.(TW|TE|TWO|OTC)$/i, "");
  }

  // → { name, sections: [{ sub: string|null, codes: [] }] }
  function parseSymbolList(text) {
    const clean = String(text).replace(/\0+$/, "").trim();
    const body = clean.includes(";") ? clean.slice(clean.indexOf(";") + 1) : clean;
    const tokens = body.split(",").map((t) => t.trim());
    if (!tokens[0]) throw new Error("無法解析群組內容");
    const group = { name: tokens[0], sections: [] };
    let cur = null;
    for (const tok of tokens.slice(1)) {
      if (!tok) continue;
      if (tok.endsWith(":")) {
        cur = { sub: tok.slice(0, -1), codes: [] };
        group.sections.push(cur);
      } else {
        if (!cur) {
          cur = { sub: null, codes: [] };
          group.sections.push(cur);
        }
        cur.codes.push(stripSuffix(tok));
      }
    }
    return group;
  }

  function groupCodes(group) {
    return [...new Set(group.sections.flatMap((s) => s.codes))];
  }

  function parseDsl(bytes) {
    const streams = readCfb(bytes);
    const dec = big5Decoder();
    const list = Object.keys(streams)
      .map((name) => ({ name, m: /^FileContentSymbolList_(\d+)$/.exec(name) }))
      .filter((x) => x.m)
      .sort((a, b) => Number(a.m[1]) - Number(b.m[1]));
    if (!list.length) throw new Error("檔案裡找不到自選股群組");
    return list.map((x) => parseSymbolList(dec.decode(streams[x.name])));
  }

  // ---- 富邦 .ins --------------------------------------------------------------
  // → [{ name, items: [{ code, name }] }]
  function parseIns(text) {
    const sections = {};
    let cur = null;
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const m = /^\[(.+)\]$/.exec(line);
      if (m) {
        cur = m[1];
        sections[cur] = sections[cur] || [];
        continue;
      }
      if (cur === null || !line.includes("=")) continue;
      sections[cur].push(line.slice(line.indexOf("=") + 1));
    }
    return (sections.FOLDER_V01 || []).map((val) => {
      const i = val.lastIndexOf(";");
      const name = i >= 0 ? val.slice(0, i) : val;
      const sec = i >= 0 ? val.slice(i + 1) : "";
      const items = (sections[sec] || []).map((v) => {
        const sym = v.split(";")[0];
        const j = sym.indexOf(":");
        return j >= 0 ? { code: sym.slice(0, j), name: sym.slice(j + 1) } : { code: sym, name: "" };
      });
      return { name: name || sec, items };
    });
  }

  const pad2 = (n) => String(n).padStart(2, "0");

  function renderIns(groups) {
    const lines = ["[FOLDER_V01]"];
    groups.forEach((g, i) => lines.push(`${pad2(i)}=${g.name};${pad2(i)}`));
    lines.push("", "");
    groups.forEach((g, i) => {
      lines.push(`[${pad2(i)}]`);
      g.items.forEach((it, j) => lines.push(`${pad2(j)}=${it.code}:${it.name};0;0`));
      lines.push("");
    });
    return lines.join("\r\n") + "\r\n";
  }

  // ---- 轉換 / 同步 ------------------------------------------------------------
  // names: { code: { name } } (stock_info.json) or { code: "name" }
  // split: "group" = 每個國泰群組一個富邦群組（子分類攤平去重）；"sub" = 每個子分類一個群組
  function convert(groups, names, split) {
    const missing = [];
    const lookup = (code) => {
      const v = names && names[code];
      const nm = typeof v === "string" ? v : v && v.name;
      if (!nm && !missing.includes(code)) missing.push(code);
      return { code, name: nm || code };
    };
    const out = [];
    for (const g of groups) {
      if (split === "sub" && g.sections.some((s) => s.sub)) {
        for (const s of g.sections) {
          out.push({
            name: s.sub ? `${g.name}-${s.sub}` : g.name,
            items: [...new Set(s.codes)].map(lookup),
          });
        }
      } else {
        out.push({ name: g.name, items: groupCodes(g).map(lookup) });
      }
    }
    return { groups: out, missing };
  }

  // 同名群組以國泰為準覆蓋（保留原位置）；富邦獨有群組保留；新群組附加在後。
  function merge(existing, incoming) {
    const inc = new Map(incoming.map((g) => [g.name, g]));
    const result = existing.map((g) => {
      const hit = inc.get(g.name);
      if (!hit) return g;
      inc.delete(g.name);
      return hit;
    });
    return result.concat(incoming.filter((g) => inc.has(g.name)));
  }

  function warnings(groups) {
    const w = [];
    if (groups.length > MAX_INDEX) w.push(`群組數 ${groups.length} 超過 ${MAX_INDEX}，富邦可能無法匯入`);
    for (const g of groups) {
      if (g.items.length > MAX_INDEX) w.push(`群組「${g.name}」有 ${g.items.length} 檔，超過 ${MAX_INDEX}`);
    }
    return w;
  }

  const api = {
    readCfb,
    encodeBig5,
    parseSymbolList,
    groupCodes,
    parseDsl,
    parseIns,
    renderIns,
    convert,
    merge,
    warnings,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") global.WatchlistConvert = api;
})(typeof window !== "undefined" ? window : globalThis);
