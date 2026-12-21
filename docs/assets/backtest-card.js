// 策略頁上的「歷史回測」小卡：讀 backtest.json（每週由 .github/workflows/backtest.yml 產生），
// 顯示隔日開盤進場、扣成本後的勝率與淨超額。完整數字在 backtest 頁。
//
// 用法：<div data-backtest="gap_jump,gap_drop"></div> + <script src="assets/backtest-card.js"></script>
(function (root) {
  "use strict";

  const HOLDS = [0, 1, 5, 20];
  // backtest.json 每列有 label；舊版檔案沒有時用這裡的名稱
  const LABELS = {
    gap_jump: "向上跳空",
    gap_drop: "向下跳空（放空）",
    vcp: "VCP",
    vol_candle_red: "爆量長紅",
    vol_candle_black: "爆量長黑（放空）",
    xiaoge_long: "小哥多方",
    xiaoge_short: "小哥空方（放空）",
    hs_bottom: "頭肩底突破",
    hs_bottom_vol: "頭肩底帶量突破",
    hs_top: "頭肩頂跌破（放空）",
    bollinger_pullback: "布林月線回測",
    bollinger_squeeze: "布林窄帶開口",
    disposal_watch: "可能處置名單",
    new_high_breakout: "新高帶量突破",
    rsi2_oversold: "多頭中 RSI(2) 超跌",
    nr7_breakout: "NR7 窄幅突破",
    vol_candle_red_7x: "爆量長紅（量比≥7）",
    vol_candle_black_7x: "爆量長黑（量比≥7，放空）",
  };

  function pct(v, d) {
    return (v * 100).toFixed(d == null ? 2 : d) + "%";
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  // rows: backtest.json 的 rows；回傳 { strategy: { hold: row } }，只取隔日開盤進場
  function pick(rows, strategies) {
    const out = {};
    for (const r of rows || []) {
      if (r.entry !== "next_open" || !strategies.includes(r.strategy) || !HOLDS.includes(r.hold)) continue;
      (out[r.strategy] = out[r.strategy] || {})[r.hold] = r;
    }
    return out;
  }

  function cell(r) {
    if (!r) return '<td class="bt-num bt-na">—</td>';
    const cls = r.excess_net > 0 ? "bt-pos" : r.excess_net < 0 ? "bt-neg" : "";
    const few = r.n < 100 ? ' title="樣本少於 100 筆，僅供參考"' : "";
    return (
      `<td class="bt-num"${few}><span class="${cls}">${r.excess_net > 0 ? "+" : ""}${pct(r.excess_net)}</span>` +
      `<small>勝率 ${pct(r.win, 0)} · ${r.n.toLocaleString()} 筆${r.n < 100 ? "*" : ""}</small></td>`
    );
  }

  function html(report, strategies) {
    const picked = pick(report.rows, strategies);
    const keys = strategies.filter((k) => picked[k]);
    if (!keys.length) return "";
    const holds = HOLDS.filter((h) => keys.some((k) => picked[k][h]));
    const label = (k) => {
      const any = Object.values(picked[k])[0];
      return (any && any.label) || LABELS[k] || k;
    };
    const g = report.generated_from || {};
    return (
      '<div class="card bt-card"><div class="card-title"><span>📊 歷史回測</span>' +
      '<a class="bt-link" href="backtest">看完整回測 →</a></div>' +
      '<div class="table-container"><table><thead><tr><th>訊號</th>' +
      holds.map((h) => `<th class="bt-num">${h === 0 ? "當沖" : "持有 " + h + " 日"}</th>`).join("") +
      "</tr></thead><tbody>" +
      keys.map((k) => `<tr><td>${esc(label(k))}</td>${holds.map((h) => cell(picked[k][h])).join("")}</tr>`).join("") +
      "</tbody></table></div>" +
      `<p class="bt-note">隔日開盤進場、扣來回成本後相對全市場等權平均的「淨超額」（正數＝贏過大盤平均）。` +
      `回測區間 ${esc(g.start || "?")} ～ ${esc(g.end || "?")}，每週六更新；* 樣本少於 100 筆。過去表現不代表未來。</p></div>`
    );
  }

  const CSS =
    ".bt-card .card-title{display:flex;justify-content:space-between;align-items:center}" +
    ".bt-link{font-size:13px;font-weight:500}" +
    ".bt-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}" +
    ".bt-num small{display:block;font-size:11px;color:var(--text-muted)}" +
    ".bt-pos{color:var(--up);font-weight:600}.bt-neg{color:var(--down);font-weight:600}.bt-na{color:var(--text-muted)}" +
    ".bt-note{font-size:12px;color:var(--text-muted);line-height:1.6;margin-top:var(--s3)}";

  async function mountAll() {
    const els = document.querySelectorAll("[data-backtest]");
    if (!els.length || !root.UIData) return;
    let report;
    try {
      report = await root.UIData.loadJSON(root.UIData.dataUrl("backtest.json"), { retries: 0 });
    } catch (e) {
      return; // 回測資料是附加資訊，載不到就不顯示
    }
    if (!document.getElementById("bt-card-css")) {
      const st = document.createElement("style");
      st.id = "bt-card-css";
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    els.forEach((el) => {
      el.innerHTML = html(report, el.dataset.backtest.split(",").map((s) => s.trim()));
    });
  }

  const api = { pick, html, HOLDS, mountAll };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") {
    root.BacktestCard = api;
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountAll);
    else mountAll();
  }
})(typeof window !== "undefined" ? window : globalThis);
