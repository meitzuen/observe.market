# dispatch-cron：用 Cloudflare Worker 準時觸發 Update Stock Data

GitHub Actions 的 `schedule` 常常晚 0.5 到 12 小時，偶爾整天不跑。這個 Worker 用 Cloudflare Cron Triggers 準時呼叫 GitHub 的 `workflow_dispatch` API。

| 時間（台北） | Cron（UTC） | 用途 |
|---|---|---|
| 平日 15:30 | `30 7 * * 1-5` | 主要執行 |
| 平日 17:30 | `30 9 * * 1-5` | 重試：15:30 已經拿到價格和指數的話，這次什麼都不做 |

Worker 送出 `skip_if_done=true`，所以 workflow 的 `check` job 會先看 R2 的 `manifest.json`：twse、tpex 的 `daily_price` 和 `daily_index` 都已經有當天日期，就跳過。GitHub 自己的 `schedule`（平日 07:30 UTC）留著當備援，也走同樣的判斷。手動在 Actions 頁面按 Run workflow 而沒有勾 `skip_if_done`，一律照跑。

Worker 沒有公開網址（`workers_dev: false`、沒有 route），只能由 cron 觸發。

## 要你動手的步驟

### 1. 建立 GitHub fine-grained token

1. 開 <https://github.com/settings/personal-access-tokens/new>
2. Token name：`observe-market-dispatch-cron`；Expiration：選一個日期並記下來，過期後 Worker 會失敗。
3. Repository access：**Only select repositories** → `meitzuen/observe.market`
4. Permissions → Repository permissions → **Actions: Read and write**（Metadata: Read-only 會自動帶上）。其他不用給。
5. Generate，複製 token（只會顯示一次）。

### 2. 部署 Worker

需要 Node.js 18 以上，以及一個 Cloudflare 帳號（就是放 R2 的那個）。

```bash
cd workers/dispatch-cron
npm install
npx wrangler login              # 開瀏覽器登入 Cloudflare
npx wrangler deploy             # 建立 Worker 和兩個 Cron Trigger
npx wrangler secret put GITHUB_TOKEN   # 貼上步驟 1 的 token
```

免費方案每個帳號最多 5 個 Cron Trigger，這個 Worker 用 2 個。

### 3. 確認

- Cloudflare dashboard → Workers & Pages → `observe-market-dispatch-cron` → Settings → Trigger Events，應該看到兩個 cron。
- 想馬上試打一次（會真的觸發 workflow；當天已有資料的話 workflow 會跳過 build）：

  ```bash
  echo 'GITHUB_TOKEN=<你的 token>' > .dev.vars     # 已在 .gitignore
  npm run dev                                       # wrangler dev --test-scheduled
  curl "http://localhost:8787/__scheduled?cron=30+7+*+*+1-5"
  ```

  然後到 GitHub Actions 看有沒有一筆 `workflow_dispatch` 的 Update Stock Data。
- 執行紀錄：`npx wrangler tail`，或 dashboard 的 Observability → Logs。

## 開發

```bash
npm test     # node --test，不需要網路
```

改 cron 時間只要改 `wrangler.jsonc` 的 `triggers.crons` 再 `npx wrangler deploy`。
