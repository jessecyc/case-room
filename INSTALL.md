# 安裝與疑難排解

大部分的人照 [README](README.md) 的「第一次使用：跟著做就好」做就好：下載、解壓縮、雙擊啟動檔。這份寫的是細節，以及卡住時可以怎麼辦。

## 需要什麼

- Windows 10／11、macOS，或 Linux
- **Node.js 20.12 以上**。Windows 和 macOS 的啟動檔發現沒有裝時，會幫你安裝或帶你去官網下載。
- **uv**（建議）：一個免費的小工具，負責安裝 Python 和套件。第一次啟動時會問你要不要裝，按 Enter 就好；你不需要自己裝 Python。不裝的話會用 Node 後端，一樣能用，只是沒有新版的團體面試和報告自我檢查。
- 硬碟空間約 250 MB，大部分是 Python。
- 網路：第一次啟動要下載套件；之後用 AI 功能、檢查更新也需要。
- 瀏覽器：Chrome 或 Edge 最完整（語音輸入只有它們支援），其他瀏覽器也能用。
- 你自己的 Claude API 金鑰（沒有也能用示範模式）。

## 啟動檔做了哪些事

雙擊 `Case Room.bat`（Windows）、`Case Room.command`（macOS）或執行 `./case-room.sh`（Linux）時：

1. 確認有 Node.js。沒有的話，Windows 會問你要不要用 winget 自動安裝，macOS 有 Homebrew 時會問你要不要用它安裝，否則打開 Node.js 官網。
2. 第一次執行，或新版本需要不同套件時，自動執行 `npm install`。
3. 檢查 GitHub 上有沒有新版本，有就下載安裝（不會動到你的金鑰和紀錄）。連不上網路就跳過。
4. 準備 Python 後端：用 uv 把 Python 3.13 和 `uv.lock` 指定版本的套件裝進 Case Room 資料夾裡的 `.python-env`，不會動到你電腦上其他的 Python。沒有 uv 的話會先問你要不要安裝（Windows 用 winget；macOS 用 Homebrew 或 uv 官方安裝程式；Linux 用 uv 官方安裝程式）。這一步只要失敗，就改用 Node 後端啟動。
5. 啟動 Case Room 並打開瀏覽器。如果 Case Room 已經在跑（例如你不小心點了兩次），就只幫你打開網頁。

關掉那個視窗，Case Room 就停止了。

## 手動安裝（開發者或想自己控制的人）

```bash
git clone https://github.com/jessecyc/case-room.git
cd case-room
npm install
npm start          # 和啟動檔一樣
npm run serve      # 只啟動 Node 後端，不檢查更新
```

然後打開 <http://localhost:3210>。用 git 下載的版本不會自動改檔案，有新版本時請用 `git pull` 和 `npm install`。

### 選擇後端

`npm start` 和啟動檔預設用 Python 後端。目前用的是哪一個，寫在網站的「設定 → 關於與更新 → 執行方式」。

- **固定用 Node 後端**：在 `.env` 加一行 `CASEROOM_BACKEND=node`。
- **之前選了不安裝 uv，現在想用新版**：刪掉 Case Room 資料夾裡的 `.caseroom-backend.json`，再打開一次。
- **uv 裝在特別的位置**：在 `.env` 加一行 `CASEROOM_UV=完整路徑`。
- **全部重裝 Python 環境**：刪掉 `.python-env` 資料夾，再打開一次。

兩個後端的紀錄和設定是共用的，面試做到一半換後端也能接著做。

想自己管理 Python 環境來開發：

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"     # macOS／Linux：.venv/bin/python
.venv/Scripts/python -m caseroom
```

`npm install` 還是要先做，因為網頁用到的兩個套件（marked、dompurify）和自動更新程式在 Node 那邊。

## 連上 Claude

最簡單的方式：打開 Case Room 會跳出設定畫面，照著貼上金鑰。之後想換，到「設定 → Claude API 連線 → 更換金鑰」。

也可以手動：把 `.env.example` 複製成 `.env`，填上 `ANTHROPIC_API_KEY=sk-ant-...`，重新啟動。

有推薦碼的人不需要金鑰：在設定畫面點「輸入推薦碼」，或到「設定 → 推薦碼」。推薦碼存在 `.env` 的 `CASEROOM_REFERRAL_CODE`，有它的時候會優先使用。

已經安裝 Anthropic 命令列工具 `ant` 的人，可以執行 `ant auth login` 用瀏覽器登入，不需要金鑰，再到「設定」按「重新檢查連線」。

## 疑難排解

| 狀況 | 怎麼辦 |
|---|---|
| 雙擊 `Case Room.bat` 後出現「Windows 已保護您的電腦」 | 按「其他資訊」→「仍要執行」。這是 Windows 對所有網路下載的程式都會做的提醒。 |
| macOS 說「無法打開，因為無法確認開發者」 | 在 `Case Room.command` 上按右鍵 →「打開」→「打開」。只需要一次。 |
| 自動安裝 Node.js 失敗 | 到 <https://nodejs.org/zh-tw/download> 下載 LTS 版本手動安裝，裝好後重開啟動檔。 |
| 黑色視窗顯示「套件安裝失敗」 | 確認網路正常後重開一次。公司或學校網路擋 npm 時，可以換個網路試試。 |
| 黑色視窗說「這次先用原本的版本」 | 前一句會寫原因。多半是網路擋了 PyPI 或 GitHub，換個網路再開一次就會重試。期間可以照常使用。 |
| 「這台電腦沒有 uv」 | 照 <https://docs.astral.sh/uv/getting-started/installation/> 安裝後再開一次。 |
| 第一次啟動停在「請稍等」很久 | 防毒軟體正在檢查新裝的檔案，等一兩分鐘。超過 90 秒還沒好，會自動改用原本的版本。 |
| 網站右上角一直是「示範模式」 | 到「設定」設定金鑰。金鑰驗證失敗時畫面會說明原因。 |
| 「這把金鑰無法使用」 | 回 Claude Console 重新複製一次，確認是完整的 `sk-ant-` 開頭字串；或建立一把新的。 |
| 「你的 Claude API 帳戶額度不足」 | 到 Claude Console 的 Billing 頁面儲值。 |
| 「請求太頻繁」 | 等一下再試，或到 Claude Console 調整用量上限。 |
| 「連接埠 3210 已經被其他程式使用」 | 在 `.env` 加一行 `PORT=3300`，之後用 <http://localhost:3300>。 |
| 語音按鈕不能按 | 改用 Chrome 或 Edge，並在網址列旁邊允許使用麥克風。 |
| 更新失敗 | Case Room 會先用原本的版本啟動，不會壞掉。稍後再開一次就會重試；也可以到 Releases 下載新版，把舊資料夾裡的 `.env` 和 `data` 複製過去。 |

## 讓同一個網路的平板也能連（進階）

在 `.env` 加入：

```
HOST=0.0.0.0
ALLOWED_HOSTS=192.168.1.20
```

`ALLOWED_HOSTS` 填這台電腦在區網的 IP 或名稱。注意：同一個網路上的人都能用你的 API 額度、看到你的紀錄（金鑰和設定仍然只能在這台電腦上改）。只在自己家裡這種信任的網路這樣做，也不要把 Case Room 架成公開網站。細節見 [SECURITY.md](SECURITY.md)。

## 搬家或備份

把 `.env` 和整個 `data` 資料夾複製到新的 Case Room 資料夾就好，紀錄和設定都會跟著過去。

## 移除

刪掉整個 Case Room 資料夾就好，`.python-env` 也在裡面。啟動時裝的工具可以另外移除：

- Windows：`winget uninstall astral-sh.uv`，以及 `winget uninstall OpenJS.NodeJS.LTS`
- macOS（Homebrew）：`brew uninstall uv node`

移除 uv 之前先執行 `uv python uninstall --all` 和 `uv cache clean`，可以清掉它下載的 Python 和暫存檔。如果你也用 uv 做別的專案，就不要執行這兩行。

## 如果你 fork 或上傳到自己的 GitHub

`.env`、`data/sessions/`、`data/generated/`、`data/settings.json`、`data/drill-log.jsonl` 都已經在 `.gitignore` 裡，不會被上傳。推之前跑一次 `npm test`，它會檢查要上傳的檔案裡有沒有金鑰。金鑰萬一外流，馬上到 Claude Console 撤銷再建一把新的。
