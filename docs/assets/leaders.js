(function (root) {
  "use strict";

  // 市值龍頭：每個產業／概念依市值排名，標出前 TOP 名。
  // caps 來自 data/market_cap.json（src/build_market_cap.py）：{ 代號: 市值（億元） }
  const TOP = 3;

  // 依市值由大到小排序，算不出市值的排在最後並維持原順序。
  // 只有 1 檔有市值時沒有比較對象，不標名次。
  function rank(members, caps) {
    const sorted = members
      .map((m, i) => ({ m, i, cap: caps?.[m.id] ?? null }))
      .sort((a, b) => (b.cap ?? -1) - (a.cap ?? -1) || a.i - b.i);
    const known = sorted.filter((x) => x.cap !== null).length;
    return sorted.map(({ m, cap }, k) => ({
      ...m,
      cap,
      rank: known > 1 && cap !== null && k < TOP ? k + 1 : null,
    }));
  }

  // 產業龍頭：該領域市占、規模或技術領先的公司，人工查證後寫在 assets/industry-leaders.json：
  //   evidence: { key: { id, text, title, date, url } }，groups: { 分類名稱: key，或 null = 查過但查無 }
  // 回傳 evidence；查無（或查到的公司已不在成分股內）回傳 null；還沒查證的分類回傳 undefined。
  function industryLeader(name, members, data) {
    const key = data?.groups?.[name];
    if (key === undefined) return undefined;
    const e = key === null ? null : data.evidence?.[key];
    return e && members.some((m) => m.id === e.id) ? e : null;
  }

  function capText(cap) {
    if (cap === null || cap === undefined) return "";
    if (cap >= 10000) return (cap / 10000).toFixed(2) + " 兆";
    return Math.max(1, Math.round(cap)).toLocaleString("en-US") + " 億";
  }

  const api = { TOP, rank, industryLeader, capText };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Leaders = api;
})(typeof window !== "undefined" ? window : globalThis);
