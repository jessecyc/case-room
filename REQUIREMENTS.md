# 系統需求與功能規格

## 執行環境需求

| 項目 | 需求 |
|---|---|
| 作業系統 | Windows 10／11、macOS、Linux |
| Node.js | 20.12 以上（使用 `process.loadEnvFile`）；建議 22 LTS 以上；已在 26.13 測試 |
| npm | 隨 Node.js 安裝 |
| uv | 選用，0.9 以上；啟動檔用它安裝 Python 3.13 和套件。沒有時改用 Node 後端 |
| 瀏覽器 | Chrome／Edge（完整支援，含語音）；Firefox／Safari（除語音輸入外皆可） |
| 網路 | 呼叫 Claude API、載入 Google Fonts（離線時退回系統字型） |
| Claude API | 選用。`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN` 或 `ant auth login` 登入皆可 |

## 套件相依（package.json）

| 套件 | 版本 | 用途 |
|---|---|---|
| `@anthropic-ai/sdk` | ^1.18.0 | 官方 Claude SDK（串流、結構化輸出、beta 功能） |
| `express` | ^5.3.0 | 本機網站伺服器 |
| `zod` | ^4.6.7 | 評分報告、案例產生、訓練評分的結構化輸出 schema |
| `marked` | ^18.4.1 | Markdown 轉 HTML（方法論文章、面試官訊息） |
| `dompurify` | ^3.5.1 | 清理 HTML，防止注入 |

前端為原生 ES modules，不需要建置工具。

### Python 後端（`backend/caseroom/`，見 `pyproject.toml`）

Python 3.11 以上（啟動檔會裝 3.13）。**啟動檔預設用這個後端**；套件的確切版本鎖在 `uv.lock`。

啟動流程（`scripts/launcher.mjs`、`scripts/python-env.mjs`）：
- 用 `uv sync --frozen` 裝進 `.python-env/`，只有 `uv.lock` 的套件有變動時才重裝。
- 以下任何一種情況都會改用 Node 後端並說明原因：沒有 uv、使用者選擇不裝、套件安裝失敗、Python 後端還沒準備好就結束（不論原因）、90 秒內沒有準備好（卡住時會強制結束）。唯一的例外是連接埠被占用：Node 也用不了，所以只說明怎麼處理。
- 後端以結束代碼和啟動檔溝通：75 是更新後請重新啟動，76 是連接埠被占用。
- `GET /api/version` 的 `backend` 欄位是 `python` 或 `node`。

| 套件 | 用途 |
|---|---|
| `fastapi`、`uvicorn` | 本機網站伺服器：與 Node 版相同的路由、JSON 格式、SSE 串流、本機安全防護 |
| `langgraph` | 兩張圖。① 每一輪面試：`prepare` → `demo_reply`、`claude_reply` 或團體面試的 `direct` → `speak`（每個人輪流，直到這一輪的人都說完）→ `finish`；任何一步失敗就整輪復原。② 評分報告：`write` → `check` →（有問題時）`revise` → `check` |
| `anthropic` | 官方 Python SDK（串流、Pydantic 結構化輸出、拒答備援 beta、prompt caching、推薦碼轉發） |
| `pydantic` | 評分報告與訓練評分的 schema |
| `pytest`、`uv`（開發用） | 測試、更新 `uv.lock` |

`langgraph` 會帶進 `langsmith`（LangChain 公司的追蹤服務）。後端啟動時一律關閉它的追蹤，面試內容不會送過去。

Python 後端比 Node 版多做的三件事：

- **面試官用工具呼叫行動**：`say`、`set_stage`、`show_exhibit`（只能選這個案例真的有的圖表）、`start_timer`、`end_interview`。說的話放在 `say` 裡，並用 `eager_input_streaming` 邊產生邊顯示。模型寫在工具呼叫旁的純文字是它的自言自語（例如「再追問一題風險就進 Q&A」），不會念給考生聽；只有完全沒有 `say` 時，純文字才當成回覆，文字標記也照樣解析。設環境變數 `CASEROOM_ACTIONS=markers` 可以改回文字標記。使用推薦碼時會自動改用文字標記，因為轉發站一律拒絕帶工具的請求；中途才輸入或移除推薦碼也能接著面試。
- **團體面試是真的多個 AI**：
  - 由導演（Haiku 5.5）決定誰發言。
  - 評審和每位隊友都是各自獨立的呼叫。評審用你選的模型；隊友用 Sonnet 5.5（如果你選的是更便宜的模型就用你選的），省下約一半的費用。
  - 評審說再見就結束這場面試。
  - 時間由評審掌控：討論時間到，評審會喊停並請大家報告；評審一開始提問或道別，這一輪還沒發言的隊友就不再發言；問答階段只有評審和考生對話，隊友不會搶答；超時就由評審收尾。
  - 每位隊友只看得到共同資料、討論內容和**自己的**私人資訊；評審看得到完整解答，但看不到隊友的私人筆記（解答本身可能寫了同樣的事實）。考生按「展示筆記」時，在場每個人都看得到筆記內容。
  - 只有評審能切換階段或結束面試。
  - 設 `CASEROOM_AGENTS=single` 可以改回由一個模型扮演全部角色（這時用文字標記，因為要標示每句話是誰說的）。
- **評分報告會自我檢查**：寫完後由程式核對引用的原話是否真的出現過、評分面向是否完整、總分和各項是否一致、判定是否符合通過規則（有 fit 的面試，fit 至少要 3 分）。引用不管多短都會核對。有問題就退回重寫一次，結果記在報告的 `selfCheck` 欄位。

與 Node 版的對等由測試保證：
- 109 項功能檢查兩個後端都要通過（CI 各跑一次）。
- `backend/tests/test_prompt_parity.py` 確認兩邊送給 Claude 的提示詞逐字相同。
- 面試紀錄的 JSON 格式相同，同一場面試可以由任一後端打開，做到一半也能換後端接著做（`server/history.js`、`backend/caseroom/text_tools.py`）。
- 面試途中如果提示詞變了（Case Room 更新、換後端），Claude API 會拒絕先前的思考區塊。兩個後端都設定 `prefix_mismatch_behavior: "drop_block"`，讓 API 略過那些區塊繼續；對話內容不受影響。
- 自動更新沿用 Node 的 `scripts/updater.mjs`，Python 後端以 `node scripts/updater.mjs check|apply` 呼叫。

### 選擇後端的設定

| 設定 | 用途 |
|---|---|
| `CASEROOM_BACKEND=node` | 一律用 Node 後端 |
| `CASEROOM_UV` | 指定 uv 的完整路徑 |
| `.caseroom-backend.json` | 使用者選擇不安裝 uv 時由啟動檔寫入；刪掉就會重新詢問 |

### 測試與評測用的環境變數

| 變數 | 用途 |
|---|---|
| `CASEROOM_USER_DIR` | 個人檔案（金鑰、面試紀錄、設定）改放這個資料夾，讓測試不會碰到真正的資料 |
| `CASEROOM_SERVER_CMD` | 功能檢查與評測要啟動哪個後端，例如 `["python","-m","caseroom"]`；沒設定時用 Node 後端 |
| `CASEROOM_START_SECONDS` | 啟動檔等 Python 後端準備好的秒數，預設 90；超過就改用 Node |
| `CASEROOM_SIM_CLOCK=1` | 面試時鐘可以快轉（`simSeconds`），讓模擬面試有正常的時間壓力；沒設定時完全無效 |

### 推薦碼相關設定

| 設定 | 用途 |
|---|---|
| `package.json` 的 `caseRoom.relayUrl` | 推薦碼轉發站的網址；空白時推薦碼功能關閉 |
| `CASEROOM_RELAY_URL` | 環境變數，覆蓋上面的網址（測試用；設成空字串即關閉） |
| `CASEROOM_REFERRAL_CODE` | 使用者的推薦碼，由設定頁寫入 `.env`；有它時優先於 API 金鑰 |

## Claude API 使用方式

| 用途 | 呼叫 | 預設思考深度（effort） |
|---|---|---|
| 面試官即時對話 | `client.beta.messages.stream`，系統提示詞與最後一則使用者訊息加 prompt caching | low |
| 時間提醒 | mid-conversation `role: "system"` 訊息（不破壞快取） | — |
| 評分報告 | 串流 + `output_config.format`（Zod JSON schema） | high |
| AI 產生案例 | 串流 JSON 輸出（完整案例 schema 太大，無法用嚴格結構化輸出）＋案例驗證器，失敗時自動修正一次 | high |
| 專項訓練評分 | 結構化輸出 | medium |
| 練習模式提示 | 一般文字呼叫 | low |

- 預設模型 `claude-opus-5-5`，可在設定改為 `claude-sonnet-5-5`、`claude-haiku-5-5`、`claude-fable-5-2`。
- 思考為 adaptive（預設開啟，不送 `thinking` 參數），以 `output_config.effort` 控制深度。
- 預設啟用伺服器端拒答備援：beta `server-side-fallback-2026-07-01` + `fallbacks: "default"`（Haiku 不適用，可在設定關閉）。
- 對話歷史只附加、不修改；助理回覆的內容區塊（含 thinking）原樣保留。中途備援時依規則省略備援點之前的內部區塊。

## 功能規格（已實作）

### 面試
- [x] 7 種形式：面試官主導、考生主導、書面案例＋簡報、團體案例、行為面試、非同步錄影面試、估算面試（題目取自 60 題估算題庫；面試官追問範圍、拆解、假設與驗證；六個評分面向：釐清範圍、拆解邏輯、假設品質、數量分析、驗證與意涵、溝通）
- [x] 20 家公司風格（data/firms.json）：流程、案子風格、fit 指示、評分重點、面試官職稱、在台情況、語言
- [x] 面試官人設（姓名、職稱、辦公室、個人背景）每場固定
- [x] 練習／實戰模式、首輪／終輪、面試官風格（友善／中立／嚴格）、時長、fit 開關與時間
- [x] 語言：中文、英文、中英混合
- [x] 資訊紀律：被問到才給數據、不透露解答、不透露答得對不對、提示階梯、挑戰與追問、終輪矛盾資訊
- [x] 階段追蹤、圖表出示、思考／準備／閱讀計時、時間提醒、自動結束
- [x] 筆記紙（自動儲存、展示給面試官）、圖表分頁、資料包、投影片編輯、計算機（數據型案例）
- [x] 語音輸入（Web Speech API）與語音朗讀（多發言者不同音高）
- [x] 練習模式教練提示
- [x] 失敗時整輪回滾並把回答放回輸入框；開場失敗時可重新按「開始面試」
- [x] 未完成的面試：開始後沒做完就離開 → 標記「未完成」、不計分；再次進入視為沒開始過、自動從頭重新開始（隨機案例會換新題）；離開面試室前跳出提醒；「結束面試」可選「結束並產生報告」或「先離開」（`POST /api/sessions/:id/restart`）
- [x] 示範模式（無金鑰時的腳本面試官與示範報告）

### 評分報告
- [x] 總分、判定、各面向分數（依形式不同）、證據引用、改進建議
- [x] 時間分配圖、階段評語、關鍵時刻對照、數學核對、示範解答、練習建議、面試官內部回饋表
- [x] 逐字稿、筆記、投影片、案例完整解答、API 用量；列印／存 PDF；重新評分

### 內容
- [x] 14 個完整案例（獲利、市場進入、降本、PE、成長＋書面、成長、定價、營運、競爭回應、永續＋團體、數據分析、指標根因、公部門、市場估算）
- [x] 案例格式規範與驗證器（docs/CASE_SCHEMA.md、scripts/validate-cases.mjs）
- [x] AI 產生新案例（結構化輸出＋格式驗證＋自動修正）
- [x] 專項訓練題庫：市場估算 60（台灣 42 題，涵蓋消費生活、B2B、金融支付、能源、醫療、交通；亞洲與全球 18 題；難度 1／2／3 分別 20／26／14 題；`npm test` 會檢查每一題的欄位）、架構 15、總結 8、行為題 30
- [x] 方法論文章 10 篇
- [x] 研究筆記 3 份（docs/research/）

### 其他
- [x] 紀錄頁：篩選（公司／形式／狀態）、每場「報告」與「對話」重看、AI 評分平均、通過率、分數趨勢圖、最強／最弱能力、各能力平均與進步幅度、面試官最常建議的練習、最近幾場的改進重點、訓練紀錄
- [x] 設定頁：金鑰儲存／測試／移除、模型、各用途 effort、拒答備援、姓名、語音試聽
- [x] 開源與安全：MIT 授權、SECURITY.md、強化的 .gitignore（金鑰、個人紀錄、設定、本機工具與私人開發紀錄不上傳）、.gitattributes；伺服器防護（只聽本機、拒絕非本機 Host 防 DNS rebinding、寫入必須同源且為 JSON、金鑰與設定只能從本機修改、移除 x-powered-by、HOST 對外時啟動警告）；`npm test` 自我檢查（語法、案例、內容、金鑰掃描）與 GitHub Actions CI（Node 20、22）
- [x] 響應式版面（桌機三欄、平板與手機單欄＋筆記抽屜）、鍵盤焦點、減少動態效果
- [x] 環境檢查（npm run check）
- [x] 功能檢查（`tests/contract/`，pytest）：109 項，從外部透過 HTTP 檢查每一項功能，用假的 Claude API，不需要金鑰也不花錢；CI 每次 push 都會跑。換後端時用同一套確認功能沒有少（`CASEROOM_SERVER_CMD` 可指定要測的伺服器）
- [x] AI 評測（`evals/`，Python）：18 場模擬面試、17 項程式檢查、AI 評審 6 條規則（以故意植入的違規校準）、重複評分與分數操縱測試、人工評分頁、花費上限；結果在 `evals/RESULTS.md`
- [x] 一鍵啟動：`Case Room.bat`（Windows，缺 Node.js 時以中文對話框詢問並用 winget 安裝）、`Case Room.command`（macOS，Homebrew 或官網）、`case-room.sh`（Linux）；`scripts/launcher.mjs` 負責安裝套件、自動更新、啟動並開啟瀏覽器、重複啟動時只開網頁、更新後自動重新啟動伺服器
- [x] 自動更新：從 GitHub `jessecyc/case-room` 的 Latest release 下載 tarball，在記憶體中解壓並覆蓋程式檔，永不動到 `.env` 與 `data/` 中的個人資料；移除上一版有、新版沒有的程式檔；依賴變動時自動 `npm install`；git 安裝只提醒不修改；可在設定關閉（`scripts/updater.mjs`、`GET /api/update`、`POST /api/update/apply`）
- [x] 推薦碼：設定頁與首次設定精靈都可以輸入；推薦碼經轉發站（`relay/`，Cloudflare Worker）驗證後存在 `.env`，之後所有 Claude 請求改送轉發站，由轉發站換上作者的金鑰。轉發站只開放 Case Room 用到的兩種請求、拒絕工具、限制模型與 max_tokens、每個推薦碼每日次數上限、同一 IP 一小時錯 20 次即暫停；有自己的測試（`relay/worker.test.mjs`，`npm test` 會跑）
- [x] 首次設定精靈：四步驟引導取得並貼上自己的 Claude API 金鑰；儲存前先驗證，錯誤金鑰不會覆蓋可用的金鑰；額度不足等錯誤有明確說明
- [x] 介面：統一的對話框（標題、關閉鈕、焦點鎖定、Esc 關閉）、取代所有瀏覽器原生 confirm、分類提示訊息、頁面載入狀態、更新提示列、頁尾（版本、作者 Jesse、說明、回報問題）

## 尚未實作／可延伸
- 真人 case partner 連線對練（目前所有「人」的角色都由 AI 擔任）
- 真正的錄影（非同步錄影面試目前只保留語音轉文字）
- Excel／SQL 資料集型的帶回家作業
- 雲端同步或多使用者
