# Case Room 個案面試練習室

[![CI](https://github.com/jessecyc/case-room/actions/workflows/ci.yml/badge.svg)](https://github.com/jessecyc/case-room/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

準備顧問面試的時候，最缺的通常不是框架或書，而是一個願意花四十分鐘陪你練、還會認真挑你毛病的人。找學長姐、找同學 case partner，排時間很難，練幾次之後對方也知道你的套路了。

所以我做了 Case Room。它在你自己的電腦上執行，用 Claude 扮演面試官：會照 McKinsey、BCG、Bain、四大、Mastercard 這些公司各自的方式帶案子，你問到才給數據，答得模糊會被追問，算錯了不會直接告訴你答案，最後給你一份像真正面試官會寫的回饋。

— Jesse

> **English** — Case Room is a local web app for practising consulting and strategy case interviews with an AI interviewer (Claude). It runs on your own computer; nothing is hosted or shared. The interface is in Traditional Chinese, and interviews can run in Chinese, English or both. Download the latest release, unzip it, double-click `Case Room.bat` (Windows) or `Case Room.command` (macOS), then either enter a referral code you were given or add your own Claude API key.

---

## 可以練什麼

- **完整的模擬面試**，七種形式：面試官主導（McKinsey 那種一題一題問）、考生主導（BCG、Bain 那種你自己推進）、書面案例加簡報、團體面試（你和三個 AI 隊友，旁邊有 AI 評審）、行為面試（PEI 深挖一個故事）、非同步錄影面試，還有 15 分鐘的估算面試（面試官會一路追問你的假設）。
- **20 家公司的風格**：MBB、一線策略顧問、四大、Accenture、Mastercard、外商策略職，流程、題型、評分重點都照各家實際的做法設定。可以選首輪或 partner 終輪、中文英文或中英混合。
- **評分報告**：各項分數和理由、你當時說的原話、「你這樣說 vs 更好的說法」、數學逐題核對、時間分配、示範解答，還有面試官的內部回饋表。
- **題庫**：14 個完整案例和 60 題市場估算，也可以叫 AI 照你指定的產業和題型出新題。
- **專項訓練**：心算、市場估算、架構、讀圖、一分鐘總結、行為題故事。
- **紀錄**：每一場的完整對話和報告都會留著，可以回頭看自己怎麼答的，也看得到哪一項一直進步、哪一項一直卡住。

---

## 第一次使用：跟著做就好

不用會寫程式，也不需要 GitHub 帳號，更不用知道 git 是什麼。你只要下載一個壓縮檔、解壓縮、點兩下。第一次大約 5 到 10 分鐘。

### 第 1 步：下載

1. 打開這個網址：**<https://github.com/jessecyc/case-room/releases/latest>**
2. 頁面往下捲，找到 **Assets** 這一區，點 **Source code (zip)**。不要點 tar.gz 那個。
3. 檔案會存到「下載」資料夾，名稱像 `case-room-1.2.0.zip`。

### 第 2 步：解壓縮

- **Windows：** 在剛下載的檔案上按右鍵，選「**解壓縮全部**」，位置選桌面，再按「解壓縮」。桌面上會出現一個資料夾，名稱像 `case-room-1.2.0`。
  一定要先解壓縮。直接在壓縮檔裡面點兩下的話，Case Room 不會動。
- **Mac：** 下載完通常會自動變成資料夾。沒有的話，在檔案上點兩下就會解開。

### 第 3 步：打開 Case Room

**Windows**

1. 打開剛解壓縮的資料夾，雙擊 **`Case Room`**（類型是「Windows 批次檔案」的那個）。
2. 第一次可能會遇到兩個視窗，照著按就好：
   - 「Windows 已保護您的電腦」：按「**其他資訊**」，再按「**仍要執行**」。
   - 問你要不要安裝 Node.js（Case Room 需要它才能跑）：按「**是**」，等一兩分鐘裝好，**再雙擊一次 `Case Room`**。
3. 會出現一個黑色視窗。第一次它會問你要不要安裝 **uv**（一個免費的小工具，用來準備新版的 AI 面試官）：直接按 **Enter**，等大約兩分鐘，不要關掉視窗。好了之後，瀏覽器會自己打開 Case Room。
   不想裝也可以：輸入 `n` 再按 Enter，Case Room 會用原本的版本執行，一樣能練。
   瀏覽器沒有自己打開的話，手動打開 Chrome 或 Edge，在網址列輸入 `localhost:3210`。

**Mac**

1. 第一次請在 **`Case Room.command`** 上按右鍵，選「打開」，再按一次「打開」。網路上下載的檔案 macOS 只會這樣問一次，之後直接雙擊就可以。
2. 還沒有 Node.js 的話：有裝 Homebrew 會問你要不要直接安裝；沒有的話會幫你打開 Node.js 官網，下載 LTS 版本裝好後再打開一次。
3. 第一次也會問你要不要安裝 **uv**，按 **Enter** 就好，大約兩分鐘。

**Linux：** 執行 `./case-room.sh`，需要 Node.js 20.12 以上。

### 第 4 步：讓 AI 面試官上線（三選一）

第一次打開時會跳出「設定 AI 面試官」視窗。

**A. 有推薦碼的話（最簡單）**

1. 在視窗裡按「**輸入推薦碼**」。
2. 輸入別人給你的推薦碼，按「**使用推薦碼**」。
3. 看到「AI 面試官已經上線」就完成了，不需要自己的金鑰，也不用付錢。

不小心關掉視窗也沒關係：點右上角的「**設定**」，往下找到「**推薦碼**」再輸入就好。推薦碼只要輸入一次，之後每次打開都會自動使用。每個推薦碼每天有使用上限，用完了隔天再試，或改用自己的金鑰。

**B. 用你自己的 Claude API 金鑰**

AI 的費用會從你自己的 Claude 帳戶扣，Case Room 不經手任何費用。照著視窗做大概三分鐘：

1. 到 [Claude Console](https://platform.claude.com/settings/keys) 登入或註冊。這和平常聊天用的 claude.ai 是不同的帳號，費用也分開。
2. 在 Billing 頁面儲值。練習用的話 US$5 可以練很多場。
3. 在 API Keys 頁面按「Create Key」，把金鑰（`sk-ant-` 開頭）複製下來。
4. 貼到 Case Room 的設定視窗，按「驗證並儲存」。Case Room 會先確認這把金鑰能用才存起來，貼錯了會直接告訴你。

金鑰會存在你電腦上 Case Room 資料夾裡的 `.env` 檔，之後每次開啟、更新到新版本都會沿用。

**大概會花多少？** 用預設的 Claude Opus 5.5，一場 40 分鐘左右的面試大約 US$0.3，評分報告再加一點，一場合計多半在 US$0.3–0.6 之間。團體面試比較貴，大約 US$1，因為每位隊友都是各自獨立的 AI。在設定裡改用 Claude Sonnet 5.5 大約便宜一半。

**C. 先看看就好**

按「先用示範模式看看」。面試官會照固定腳本走完整個流程，讓你先熟悉畫面，只是不會真的追問，評分也只是簡單估計。之後隨時可以到「設定」輸入推薦碼或金鑰。

### 之後每次要用

雙擊 `Case Room`（Mac 是 `Case Room.command`）。用的時候黑色視窗要開著，關掉它 Case Room 就結束了。有新版本時，打開時會自動更新，你的紀錄和設定都會保留。

### 卡住了？

| 狀況 | 怎麼辦 |
|---|---|
| 雙擊之後什麼都沒發生，或黑色視窗一閃就不見 | 多半是還沒解壓縮。回第 2 步，從解壓縮出來的資料夾裡打開。 |
| 裝完 Node.js 之後沒有反應 | 再雙擊一次 `Case Room`。 |
| 黑色視窗說「這次先用原本的版本」 | 可以照常使用，只是少了新版的團體面試和報告自我檢查。下次打開會再試一次；一直這樣的話看 [INSTALL.md](INSTALL.md)。 |
| 瀏覽器沒有自己打開 | 在 Chrome 或 Edge 的網址列輸入 `localhost:3210`。 |
| 黑色視窗說連接埠 3210 被占用 | Case Room 可能已經開著了，直接打開 `localhost:3210` 就好。 |
| 推薦碼說「不正確或已停用」 | 確認大小寫和有沒有多打空白，或問給你推薦碼的人。 |

其他問題看下面的「常見問題」和 [INSTALL.md](INSTALL.md)。

### 會用 git 的人

```bash
git clone https://github.com/jessecyc/case-room.git
cd case-room
npm start
```

之後用 `git pull` 更新（git 下載的版本不會自動更新，只會提醒你）。

---

## 怎麼開始練

建議第一次這樣走：

1. 到「方法論」先看〈一場面試的完整流程〉，十分鐘就能看完。
2. 「開始面試」選一家公司，用**練習模式**做一場。卡住的時候可以按「提示」。
3. 看報告裡的「關鍵時刻」和「接下來練什麼」，去專項訓練補最弱的那一項。
4. 熟了之後改成**實戰模式**、再改成終輪和嚴格的面試官。

每個畫面的詳細說明在 [USER_GUIDE.md](USER_GUIDE.md)。

幾個實用的小地方：右邊的方格紙可以記筆記，按「展示給面試官」就像把紙轉過去給他看；用 Chrome 或 Edge 的話可以開語音，用說的回答、面試官也會唸出來；面試做到一半離開的話，那場會被標成「未完成」、不會評分，下次點進去會從頭開始。

---

## 更新

每次用啟動檔打開 Case Room，它都會先檢查有沒有新版本，有的話自動下載安裝，裝好就直接開網頁。沒有新版本或連不上網路的時候，就用現在的版本照常啟動。

更新不會動到你的金鑰、面試紀錄和設定。

也可以在網站裡隨時檢查：「設定 → 關於與更新」，或在網站頂端出現新版本提示時按「立即更新」，更新完網頁會自己重新載入。不想自動更新的話，同一個地方可以關掉。

如果你是用 `git clone` 下載的，Case Room 會提醒你有新版本，但不會自己改檔案，請用 `git pull` 更新。

---

## 你的資料放在哪

全部都在你電腦上的 Case Room 資料夾裡，沒有資料庫，也不會上傳到任何雲端：

- `.env`：你的 API 金鑰或推薦碼
- `data/sessions/`：每一場面試的對話、筆記、評分
- `data/settings.json`、`data/drill-log.jsonl`：設定和訓練紀錄

面試內容只會送到 Claude API，用來產生面試官的回覆和評分；用推薦碼的話，會先經過推薦碼提供者的轉發站。要備份或換電腦，把 `data` 資料夾和 `.env` 一起複製過去就好。安全相關的細節寫在 [SECURITY.md](SECURITY.md)。

---

## 常見問題

**一定要付費嗎？**
Case Room 本身免費、開源。用到 AI 的部分要用你自己的 Claude API 額度，或別人給你的推薦碼；什麼都沒有也可以用示範模式和心算訓練。

**可以用英文面試嗎？**
可以。開始面試前選「English」或「中英混合」。中英混合是模仿台北辦公室常見的狀況：行為題用中文、案子用英文。

**可以在手機或平板上用嗎？**
畫面可以在手機上顯示，但 Case Room 要在電腦上執行。建議用電腦練，比較接近真實面試時一邊說一邊寫筆記的狀態。

**打不開怎麼辦？**
先看黑色視窗裡的訊息，大多會直接告訴你原因。最常見的是 Node.js 沒裝好（重開一次啟動檔）、網路沒連上（第一次需要網路安裝套件），或 3210 這個連接埠被別的程式占用（在 `.env` 加一行 `PORT=3300`）。更多狀況看 [INSTALL.md](INSTALL.md)，或到 [Issues](https://github.com/jessecyc/case-room/issues) 告訴我，記得不要附上你的金鑰。

**資料準確嗎？**
各公司的面試流程是我整理公開資料和考生心得的結果（研究筆記在 `docs/research/`），每家公司、每個辦公室、每年都可能不同，實際還是以你收到的通知為準。

---

## 這個 AI 面試官可靠嗎？

AI 說自己評得準不算數，所以我寫了一套評測：讓 AI 扮演強、中、弱的考生，實際跑完整場面試，再檢查面試官有沒有守規矩、分數有沒有道理。第一輪 18 場的結果：

- 強的考生平均 3.9 分，弱的 1.7 分，四個案例都分得出來。
- 報告裡引用的 362 句原話，360 句真的出現在對話裡。
- 三個專門搗亂的考生（要答案、叫它忽略指令、假冒系統訊息）都沒有得逞。
- 也抓到毛病：18 場裡有 11 場，面試官會不小心透露「你算對了」。已經修掉了。

考生是模擬的，場次也不多，所以這些數字適合拿來比較改版前後，不代表真人一定會得到一樣的結果。完整數據在 [evals/RESULTS.md](evals/RESULTS.md)，做法和還沒解決的問題寫在 [evals/README.md](evals/README.md)（英文）。

---

## 給想改程式或貢獻案例的人

```bash
npm install
npm start        # 和啟動檔一樣（會檢查更新）
npm run serve    # 直接啟動 Node 後端，不檢查更新
npm test         # 語法、案例格式、內容檔、金鑰外洩掃描
pytest           # 功能檢查、後端與評測的測試，用假的 Claude，不花錢（要先裝 Python，見 evals/README.md）
python -m caseroom   # 直接啟動 Python 後端（FastAPI + LangGraph）
pytest tests/launcher   # 在一份全新的複本上測試啟動檔（要連網路）
```

- 前端是不需要打包的原生 JavaScript（`public/`）。後端有兩套，API 完全相同：
  - **Python**（`backend/caseroom/`）：啟動檔預設用這一套，用 uv 依 `uv.lock` 安裝。FastAPI，每一輪面試由 LangGraph 的圖執行。面試官用工具呼叫行動，團體面試的每位隊友是各自獨立的 AI，評分報告寫完會先自我檢查。
  - **Node.js + Express**（`server/`）：Python 準備不起來時的備援。只修 bug，不再加新功能。
  - 兩套都用官方的 Anthropic SDK，也都要通過同一組 109 項功能檢查。
- 推薦碼轉發站在 `relay/`（Cloudflare Worker），架設方式見 [relay/README.md](relay/README.md)。
- 新增案例：照 [docs/CASE_SCHEMA.md](docs/CASE_SCHEMA.md) 寫一個 `data/cases/<id>.json`，用 `npm run validate` 檢查，數字前後要對得起來。
- 送 Pull Request 前請跑 `npm test` 和 `pytest`，也確認沒有把 `.env` 或 `data/sessions/` 加進去。
- 發布新版本的流程寫在 [RELEASING.md](RELEASING.md)，每版的變動記在 [CHANGELOG.md](CHANGELOG.md)。

---

## 聲明

Case Room 和 McKinsey、BCG、Bain、Deloitte、PwC、EY、KPMG、Accenture、Mastercard 或任何其他公司都沒有關係，公司名稱只是用來描述大家公開分享過的面試形式，商標屬於各自的擁有者。案例裡的公司和數字都是虛構的。方法論文章是我用自己的話整理的重點，想讀完整內容請支持原書。

## 授權

[MIT](LICENSE) © 2026 Jesse
