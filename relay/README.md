# 推薦碼轉發站

讓沒有 Claude API 金鑰的人，輸入你給的推薦碼後就能用 Case Room，費用從**你的**帳戶扣。

金鑰只放在這個轉發站（Cloudflare Worker）裡，不會出現在程式、GitHub 或別人的電腦上。別人的 Case Room 把請求送到這裡，轉發站確認推薦碼正確，才換上你的金鑰轉給 Claude。

```
別人的 Case Room ──推薦碼──> 轉發站（你的金鑰在這裡）──> Claude API
```

## 會擋掉什麼

- 推薦碼不對就拒絕；同一個 IP 一小時內錯 20 次就暫停一小時，避免有人亂猜。
- 只轉發 Case Room 會用到的兩種請求，不能拿去做別的事，也不能用工具。
- 只能用 Opus 5.5、Sonnet 5.5、Haiku 5.5，每次輸出有上限。
- 每個推薦碼每天最多 200 次請求，大約 7 場面試。Python 後端的團體面試每個人各自呼叫，一場大約 60 次，所以一天大約 3 場。

**真正的上限要在 Claude Console 設。** 轉發站的次數限制擋得住意外，但能保證你最多花多少錢的，只有 Console 的花費上限（第 1 步）。

## 架設步驟

需要 Node.js（跑 Case Room 的電腦已經有了）和一個 Cloudflare 帳號，免費方案就夠用。全部大約 15 分鐘。

> **Windows 使用者：** 下面的指令都寫成 `npx.cmd`。PowerShell 常會擋掉 `npx`，出現「已停用指令碼執行」的錯誤，用 `npx.cmd` 就不會。macOS 和 Linux 請把 `npx.cmd` 換成 `npx`。

### 1. 在 Claude Console 準備一把專用金鑰

1. 到 [Claude Console](https://platform.claude.com) 的 **Workspaces** 頁面，建立一個新的 workspace，例如 `case-room-friends`。
2. 進入這個 workspace 的 **Limits**，設定每月花費上限，例如 US$20。
3. 到 **API Keys** 建立新金鑰，workspace 選剛建立的那個。複製金鑰，先貼在記事本裡，第 6 步會用到。

這樣別人用多少都不會超過這個上限，也不會占用你自己的額度。

### 2. 確認 Cloudflare 帳號的 email

到註冊信箱點開 Cloudflare 的驗證信。沒有驗證 email，第 5 步部署時會失敗。

### 3. 在 relay 資料夾打開終端機

用檔案總管打開 Case Room 資料夾裡的 `relay` 資料夾，點上方的網址列，輸入 `powershell` 後按 Enter。也可以在任何 PowerShell 視窗執行 `cd`，後面接 relay 資料夾的路徑。

### 4. 登入 Cloudflare

```bash
npx.cmd wrangler@4 login
```

- 第一次會問要不要安裝 wrangler（`Ok to proceed? (y)`），按 Enter。
- 瀏覽器會打開 Cloudflare 的授權頁面，按 **Allow**。看到「Successfully logged in」就可以關掉那個分頁。
- 如果出現一段推薦 `cf` 指令的黃色說明，可以忽略。

### 5. 建立計數用的儲存空間（KV）

```bash
npx.cmd wrangler@4 kv namespace create USAGE
```

- 會印出一段設定，裡面有一行 `id = "一長串英數字"`。
- 如果問你要不要自動加進設定檔（add it on your behalf），回答 **n**，因為 `wrangler.toml` 裡已經預留好位置了。
- 用記事本打開這個資料夾的 `wrangler.toml`，把 `[[kv_namespaces]]` 底下 `id = "..."` 引號裡的值換成那串 id，存檔。（目前填的是作者自己的 id，你 fork 去架自己的轉發站時要換掉。）
- 忘了記下 id 的話，執行 `npx.cmd wrangler@4 kv namespace list` 可以再看到。

### 6. 部署

```bash
npx.cmd wrangler@4 deploy
```

- 如果帳號還沒有 workers.dev 子網域，會請你取一個名字，例如你的 GitHub 帳號。
- 成功後會印出網址，像 `https://case-room-relay.<你的子網域>.workers.dev`。把它記下來。

### 7. 放入金鑰和推薦碼

```bash
npx.cmd wrangler@4 secret put ANTHROPIC_API_KEY
```

出現 `Enter a secret value` 時，貼上第 1 步的金鑰再按 Enter。**貼上後畫面只會顯示星號或什麼都不顯示**，這是正常的。

```bash
npx.cmd wrangler@4 secret put REFERRAL_CODES
```

輸入你要發出去的推薦碼再按 Enter。要給好幾個人不同的推薦碼，就用逗號分開，例如 `code-a,code-b`。

推薦碼就像密碼：知道的人都能用你的額度，所以不要寫進程式或公開的地方。存好之後馬上生效，不用重新部署。

### 8. 測試

把網址和推薦碼換成你的：

```bash
curl.exe -s https://case-room-relay.<你的子網域>.workers.dev/v1/models/claude-sonnet-5-5 -H "x-api-key: <你的推薦碼>" -H "anthropic-version: 2026-10-21"
```

- 看到含有 `"id":"claude-sonnet-5-5"` 的一段文字，就是成功了。
- 把推薦碼故意打錯再試一次，應該會看到 `authentication_error`。中文訊息在終端機可能顯示成亂碼，沒關係。
- 看到 `anthropic-version: header is required`：推薦碼是對的，只是指令少了最後那個 `-H "anthropic-version: ..."`。

### 9. 讓 Case Room 知道這個網址

把網址填進 `package.json` 的 `caseRoom.relayUrl`，再發布新版本（見 [RELEASING.md](../RELEASING.md)）。大家更新後，「設定」頁的推薦碼欄位就能用了。

## 之後要改

- **停用或更換推薦碼：** 再跑一次 `npx.cmd wrangler@4 secret put REFERRAL_CODES`，填入新的清單。舊的推薦碼會立刻失效。
- **調整每日次數或可用的模型：** 改 `wrangler.toml` 的 `[vars]`，再 `npx.cmd wrangler@4 deploy`。
- **看用量：** 在 Claude Console 的 Usage 頁選這個 workspace。
- **金鑰外洩，或想全部停掉：** 到 Claude Console 撤銷這把金鑰。

## 疑難排解

| 看到 | 怎麼辦 |
|---|---|
| 「因為這個系統上已停用指令碼執行」 | 指令開頭用 `npx.cmd`，不要用 `npx`。 |
| 部署時出現要驗證 email 的錯誤 | 回第 2 步，驗證完再部署一次。 |
| `KV namespace '...' is not valid` | 第 5 步的 id 沒有貼進 `wrangler.toml`，或貼錯。用 `npx.cmd wrangler@4 kv namespace list` 查到正確的 id 再貼一次。 |
| 測試時出現 `authentication_error` | 推薦碼打錯，或第 7 步還沒做。 |
| 測試時出現 `"invalid x-api-key"` | 第 7 步放進去的 Claude 金鑰不對，重跑 `secret put ANTHROPIC_API_KEY`。 |

## 要知道的事

- 用推薦碼的人，面試內容會經過這個轉發站再送到 Claude。轉發站不記錄內容，只計算次數。
- Cloudflare 免費方案的 KV 每天最多寫入 1,000 次。每次請求寫一次，所以大約夠 5 個推薦碼同時用滿每日上限。
- 你是這把金鑰的 API 客戶，別人用它做的事也算在你的帳戶上，並且要遵守 Anthropic 的使用政策。
- 測試：`node --test relay/worker.test.mjs`（`npm test` 也會跑）。
