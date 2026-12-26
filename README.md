# Market Observer | 市場觀測站

每天自動抓取台灣股市（上市 TWSE／上櫃 TPEx）的大盤與個股資料，跑完各種選股策略後，用純靜態網頁（GitHub Pages）呈現的市場觀測工具。

## 目錄

- [功能一覽](#功能一覽)
- [運作方式](#運作方式)
- [快速開始](#快速開始)
- [資料管線與 R2](#資料管線與-r2)
- [專案結構](#專案結構)
- [測試](#測試)
- [CI／CD](#cicd)
- [授權](#授權)

## 功能一覽

網站導覽列依用途分成七類（頁面檔名皆在 `docs/` 下）。

| 分類 | 頁面 | 說明 |
|---|---|---|
| 市場 | `index`、`twse`、`tpex` | 上市＋上櫃整合大盤、單一市場大盤與個股行情；Chart.js 趨勢圖、搜尋、價格與成交量篩選 |
| 市場 | `heatmap` | 產業與個股熱力圖、熱門題材（`heatmap?view=themes`）。可切換交易日、市場、當日／5 日／20 日，依估算成交額或漲跌排序，點選族群查看成分股。 |
| 市場 | `breadth` | 市場寬度與漲跌家數 |
| 市場 | `punish` | 最新處置股票名單 |
| 市場 | `econ-calendar` | 經濟行事曆：FOMC、CPI、非農、PCE、央行會議、台美股休市、期貨結算、月營收截止與重要財報（台北時間）。月曆／清單、類別與重要度篩選、下載或訂閱 .ics。資料來自 webservice.market `/api/mktobs/econ_calendar`；管理者登入後可上傳 JSON／CSV、觸發規則與 BLS 自動更新。API 連不到時改用 `docs/assets/econ-calendar-seed.json` |
| 市場 | `us-bills` | 美國法案進度：各法案走到哪一關、十個重點、對台股的潛在風險與來源。資料由人工維護於 `docs/assets/us-bills.json`，`events` 的日期會出現在經濟行事曆的「美國法案」類別 |
| 市場 | `stock` | 個股名片、訊號總覽（近 20 日觸發的策略與各策略歷史回測成績）、籌碼（法人、融資、借券、大戶對照股價）與分點買賣超排行、歷史走勢（從任一股票代號進入） |
| 選股 | `screener` | 任意日期區間的漲幅／跌幅／成交量／連續上漲天數排行 |
| 選股 | `bollinger-screener` | 布林收斂、帶量突破、沿上軌走、縮量回踩、下軌反彈，可複選並比較前一交易日訊號 |
| 選股 | `watchlist` | 依類股分類的精選股票 |
| 選股 | `WantGoo` | WantGoo 基本面排行 |
| 選股 | `capital` | 股本分類：小於 10 億小型、10～100 億中型、大於 100 億大型，可再依產業與市場篩選 |
| 選股 | `industry-classification` | 產業分類與概念股查詢，標出市值龍頭（含第 2、3 名）與查證過的產業龍頭（`assets/industry-leaders.json`） |
| 選股 | `industry-research` | 高價股研究總表 |
| 技術 | `tech-signals` | 技術訊號：新高帶量突破、多頭中 RSI(2) 超跌、NR7 窄幅突破 |
| 技術 | `head-shoulders` | 頭肩底／頭肩頂型態選股 |
| 技術 | `vcp` | 依 Mark Minervini 的 VCP（Volatility Contraction Pattern）篩選收縮型態 |
| 技術 | `gap` | 跳空缺口：Gap Jump／Gap Drop 強弱勢個股 |
| 技術 | `volume-candle` | 爆量長紅 K／長黑 K |
| 技術 | `volatility` | 區間日／年化波動率與期間漲跌 |
| 策略 | `backtest` | 各策略訊號的事後報酬與回撤 |
| 策略 | `bollinger` | 布林通道回測：收盤在「月線～上軌」或「下軌～月線」，觀察期間內回測邊界至少 N 次） |
| 策略 | `momentum` | 動能策略：趨勢（Trend Template）、帶量突破、量能（爆量長紅／吸籌）、RSI(2) 均值回歸。參數可調（`docs/assets/momentum-config.json`）、個股 K 線標訊號日，並列出與基準比較的歷史績效 |
| 策略 | `disposal` | 可能處置名單、觸發價與歷史表現 |
| 策略 | `surge` | 飆股分析：起漲日後漲到各門檻所需交易日 |
| 策略 | `research` | 各策略的回測研究報告 |
| 權證 | `warrant-filter`、`premium-warrant` | 權證篩選器、精選權證 |
| 當沖 | `day-trade-calculator`、`xiaoge-strategy` | 當沖損益與成本試算、小哥策略當沖選股（多方／空方） |
| 工具 | `bookmark`、`portfolio` | 常用連結、持股損益試算 |
| 工具 | `margin-calculator` | 融資融券維持率與追繳價試算 |
| 工具 | `gain-calculator` | 連續漲跌後的股價試算 |
| 工具 | `replay` | K 棒回放：台股歷史日 K 逐根播放，練習進出場、停損與部位管理，含隨機盲測與績效報告 |
| 工具 | `fire` | FIRE 退休試算 |
| 工具 | `screenshot-ocr` | 從截圖辨識台股代號與名稱 |
| 工具 | `watchlist-sync` | 自選股工具：國泰自選股匯出檔（.dsl）轉成富邦匯入檔（.ins），可合併富邦現有自選股 |
| 工具 | `dashboard` | 管理員登入後可設定全站配色、導覽順序與隱藏頁面 |

新增頁面時，請在 `<head>` 的 `assets/ui.css` 後載入 `assets/theme.js`，並在 `docs/assets/shell.js` 的 `NAV` 加入對應項目。200px 寬的選單卡片必須完整顯示標題一行、副標 `desc` 一行。額外的搜尋詞可放入 `keywords`。

管理員可在 `/dashboard` 的「全站配色」預覽五套深色主題或調整六種色碼。儲存後由 webservice.market 的 `/api/mktobs/site_config/theme` 提供全站設定（公開 GET、管理員 PUT）。還原預設後按儲存可清除自訂配色。讀取失敗時沿用上次成功取得的設定或預設配色。

另外：全站搜尋（⌘K / Ctrl+K）、「資料截至」提示、手機版版面，以及不在導覽中的元件展示頁 `ui-gallery`。

## 運作方式

```
 TWSE / TPEx / WantGoo / MoneyDJ …
              │  (GitHub Actions 每個交易日)
              ▼
   src/*.py  抓取 + 策略計算 ──► docs/data/*.json
                                    │
                                    ▼
                       Cloudflare R2 (公開讀取)
                                    │  fetch (UIData.dataUrl)
                                    ▼
          docs/*.html  靜態頁面 ──► GitHub Pages
```

- **資料與程式分離**：`docs/data/` 不進 git（在 `.gitignore`），由 R2 儲存並提供給前端。
- **前端是純靜態多頁應用**：沒有建置步驟，共用 `docs/assets/` 裡的設計系統與工具。`volatility`、`screener` 等頁面直接讀每日快照在瀏覽器計算，不需要額外的資料管線。
- **市場熱力圖**使用 `daily_price` 的收盤價 × 成交股數估算成交額。產業取自 `stock_info.json` 的 `industry`，舊檔缺少欄位時使用 `docs/assets/industry-seed.json`（2026-12-18 的 FinMind 分類備份）。題材讀取 `concept/stock_concepts.json`。回看歷史使用現行成分，5 日、20 日漲跌以未還原收盤價計算。

## 快速開始

需求：Python 3.11+、Node.js 22+（只有跑 UI 測試才需要）。

### 1. 安裝 Python 環境

```bash
pip install -r requirements.txt
```

### 2. 預覽網頁

```bash
python3 scripts/serve.py 8000
```

開啟 <http://localhost:8000>。請不要用 `python -m http.server`，因為需要 `/stock` 對應到 `stock.html` 的路由。

`/data/*` 會先讀本機的 `docs/data`，沒有就由 server 代理到 R2，所以**不用先下載資料**。

### 3. 手動執行資料腳本（選用）

腳本需要本機有 `docs/data`（先 `scripts/sync-data-r2.sh pull`，見下節）。以下為 CI 的執行順序：

```bash
D=2026-04-20
python src/fetch_market_data.py --date_str $D        # 大盤、個股、處置股、權證
python src/build_stock_history.py                    # daily_price → 個股歷史
python src/build_adj_factor.py --market twse --days 14  # 除權息還原因子（證交所／櫃買公開網站）
python src/build_indicators.py --date_str $D         # 動能策略指標表（--backfill 重算全部歷史）
python src/run_strategies.py --date_str $D           # 所有選股策略（--backfill 依現行規則重算歷史；--only 只跑部分）
python src/build_stock_signals.py                    # 個股頁訊號總覽：{market}/stock_signals.json
python src/build_manifest.py                         # 更新資料索引
python src/fetch_stock_info.py                       # 個股基本資料
```

動能策略的價格還原涵蓋普通股除權息、減資及變更股票面額，使用官方參考價／事件前價格的比率校正 OHLC。
`adj_factor.json` 的 `schema_version: 2` 分別記錄三類來源的連續覆蓋區間；中間缺段、落後於價格日期、
不明欄位、截斷回應或無效價格都不能當作完整資料。每日流程若補抓或驗證失敗，會停止發布並保留前次正式結果。
指標檔的 `factor_revision` 記錄當日以前的事件版本，補回或更正歷史因子後，不沿用舊版 RSI／OBV 狀態。

首次補齊或更正歷史時，執行 **Backfill Momentum Indicators**：先回補兩市場三類事件，再由
`src/rebuild_momentum.py` 一次重算全部指標、五種動能訊號、訊號索引及回測，最後驗證 `adjustment_quality.json`。
發布前在 R2 `backups/adjustments-<run_id>/` 備份既有結果；只有全部步驟成功才發布動能資料，manifest 最後更新。
可選的 `factor_seed` 只能指定 `staging/adjustments-*` 下已取得的官方因子快照，仍須通過完整性檢查。
回測顯示的是還原價報酬，非逐筆股息、配股與現金流入帳後的實際帳戶損益；成交量與成交金額保留實際交易單位。
其他直接使用原始價的頁面（例如熱力圖、一般策略回測）仍維持各自標示的計算口徑。

其他命令列工具：`src/tool_backtest.py`（`--json` 輸出 `backtest.json`、`--by` 做敏感度分析）、`src/tool_gain_timing.py`（起漲後漲幅與所需時間）、`src/tool_strategy_scan.py`（候選策略的樣本內／外勝率）、`src/tool_moneydj_concept.py`、`src/tool_add_concepts_to_watchlist.py`（概念股分類寫入 watchlist API）。

### 4. 格式化

```bash
scripts/format-python.sh    # poetry run ruff format src/
scripts/format-html.sh
```

Python 依賴以 `pyproject.toml`／`poetry.lock` 為準；`requirements.txt` 只給 CI 快速安裝，內容需與 `[project].dependencies` 保持一致。

## 資料管線與 R2

`docs/data` 的 JSON 由 Cloudflare R2 bucket 提供，**不在 git 內**。全新 clone 沒有資料，需要的話：

```bash
export R2_ACCOUNT_ID=… R2_BUCKET=… AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=…
scripts/sync-data-r2.sh pull    # bucket → docs/data
scripts/sync-data-r2.sh push    # docs/data → bucket（不會刪除遠端檔案）
```

- **前端**：所有資料網址都經過 `UIData.dataUrl()`（`docs/assets/data.js`）。`DATA_BASE` 指向 R2 自訂網域 `https://observer.smallplum.xyz/`；改回 `"data/"` 即可改讀同源。
- **自動更新**：`update_data.yml` 先從 R2 拉下現有資料，執行上節的腳本，通過檢查後推回 R2。需要 repo secrets：`R2_ACCOUNT_ID`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`。
- **Bucket 設定**：綁定自訂網域，並在 R2 dashboard → bucket → Settings → CORS policy 套用 `scripts/r2-cors.json`。
- **資料格式**：`twse/`、`tpex/` 下依類型分資料夾（`daily_index`、`daily_price`、`daily_punish`、`gap_jump`、`gap_drop`、`vcp`、`hs_bottom`、`hs_top`、`stock_history` …），另有 `warrant/`、`manifest.json`（資料索引）、`stock_info.json`。`scripts/compact_data.py` 可把舊的縮排 JSON 轉成精簡格式。

> ⚠️ 這個 repo 與 R2 資料都是公開的，不要放入工具持股、損益等私人資料。

## 管理功能與登入

新增／編輯／刪除（`bookmark`、`watchlist`、`surge`、個股頁的加入自選股）只有登入的管理員能用，不再依賴網址的 `?admin=True`。

- 到 `/dashboard` 用 Google 登入（Google Identity Services）。取得的 Google ID token 存在瀏覽器 `localStorage`，約 1 小時過期，過期後需重新登入。
- 各頁用 `UIAuth.isAdmin()`（`GET /api/mktobs/auth/me`，帶 `Authorization: Bearer <ID token>`）決定是否顯示管理按鈕；寫入請求一律經 `UIAuth.apiFetch`（自動帶 Bearer）。
- 後端每次請求都驗 token（audience、`email_verified`、白名單）；前端的判斷只影響顯示。
- 後端契約與環境變數見 [`docs/superpowers/specs/2026-11-20-admin-auth-openapi.yaml`](docs/superpowers/specs/2026-11-20-admin-auth-openapi.yaml)。
- 本機預覽（`localhost:8000`）要把該來源加到 Google OAuth client 的「已授權的 JavaScript 來源」，且後端 `FRONTEND_ORIGINS` 要包含它。

## 專案結構

```
observe.market/
├── src/                  # Python：抓取、策略、回測
│   ├── config.py         # 共用設定（路徑、來源網址）
│   ├── fetch_market_data.py, fetch_stock_info.py
│   ├── run_strategies.py, strategy_common.py  # 策略共用資料讀取、流動性門檻、單日／回補執行
│   ├── strategy_gap.py, strategy_vcp.py, strategy_head_shoulders.py,
│   │   strategy_volume_candle.py, strategy_xiaoge.py, strategy_bollinger.py,
│   │   strategy_signals.py
│   ├── tool_backtest.py, tool_gain_timing.py, tool_strategy_scan.py
│   ├── build_manifest.py, build_stock_history.py
│   └── tool_moneydj_concept.py, tool_add_concepts_to_watchlist.py
├── docs/                 # GitHub Pages 根目錄（純靜態）
│   ├── *.html            # 各功能頁面（見「功能一覽」）
│   ├── assets/
│   │   ├── ui.css        # 設計系統
│   │   ├── shell.js      # 導覽／搜尋／頁尾
│   │   ├── data.js       # 資料載入（含逾時與重試）
│   │   ├── auth.js       # 管理登入（Google ID token）與帶 Bearer 的寫入請求
│   │   ├── fmt.js        # 共用格式化與跳脫函式
│   │   ├── ui-table.js   # 表格元件
│   │   ├── chart-theme.js, market-page.js, surge.js, stock-ocr.js
│   └── data/             # 不進 git，由 R2 提供
├── scripts/              # serve.py、sync-data-r2.sh、format-*.sh、compact_data.py
├── tests/
│   ├── test_*.py         # Python 單元測試（pytest）
│   └── ui/               # Playwright 與前端單元測試、fixtures
└── .github/workflows/    # CI／CD
```

## 測試

```bash
# Python
pip install pytest && python -m pytest tests -q

# 前端（單元 + Playwright）
cd tests/ui
npm ci && npx playwright install chromium
npm run test:unit
npm test
```

UI 測試不需要真實資料：`tests/ui/serve.js` 會從 `tests/ui/fixtures/data` 提供 `/data/*`。

## CI／CD

| Workflow | 觸發 | 內容 |
|---|---|---|
| `update_data.yml` | Cloudflare Worker cron（主要，見 [`workers/dispatch-cron`](workers/dispatch-cron/README.md)）、平日排程（備援）、手動 | 抓資料、跑策略、檢查後推到 R2；自動觸發時當天資料已在 R2 就跳過 |
| `deploy-pages.yml` | push 到 `main`（`docs/`、`tests/ui/`） | 內容和 PR 測過的完全相同時只測關鍵頁面，否則跑完整 UI 測試；通過後部署到 GitHub Pages。連續合併時，排隊中的只留最新一次 |
| `ui-smoke.yml` | PR（`docs/`、`tests/ui/`） | 完整 UI 測試；推新 commit 會取消舊的那次 |
| `python-tests.yml` | PR／push `main`（`src/`、`tests/*.py`） | pytest（Python 3.11 與 3.14） |
| `delete-merged-branches.yml` | PR 合併、部署或測試跑完、手動 | PR 合併後，等 `main` 上的部署與測試都成功才刪除該 PR 的 branch；失敗、又有新 commit 或還有開著的 PR 就保留 |
| `backtest.yml` | 每週六 10:00（台北）、手動 | 依現行規則重算所有歷史訊號，再產生 `backtest.json`（回測頁與各策略頁的回測小卡） |
| `sbl.yml` | 平日 22:30（台北）、手動 | 借券賣出餘額（證交所、櫃買中心）寫到 `{market}/sbl/`，並補最近 10 天缺的日子；第一次手動執行填 `days=370` 回補一年 |
| `backfill_indicators.yml` | 手動 | 動能策略全歷史重算：除權息因子 → 指標表 `{market}/indicators/` → 每日結果 → 訊號索引 → `momentum_backtest.json` |
| `backfill_ohlcv.yml` | 手動 | 從證交所／櫃買中心公開網站回補歷史日 K 到 `{market}/ohlcv_archive/`（只補缺的日子、原始 K 棒不動；可續跑） |
| `ui-tests.yml` | 被上面兩個 workflow 呼叫 | 共用的 UI 測試流程（完整測試拆 6 份同時跑，含 npm、Playwright 與中文字型快取） |

### 部署到 GitHub Pages

在儲存庫 **Settings → Pages → Build and deployment** 將 **Source** 設為 **GitHub Actions**。之後推到 `main` 會由 `deploy-pages.yml` 自動部署 `docs/`。

## 授權

本專案採用 [LICENSE](LICENSE) 授權。
