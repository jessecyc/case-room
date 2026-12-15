# Security & privacy / 安全與隱私

## Design: local, single-user, bring your own key

Case Room runs entirely on your own computer. There is no shared server, no account system and no database.

- **Your Claude API key** is stored only in the `.env` file in your copy of the project. It is never sent to the browser in full (the settings page shows only `sk-ant-…` plus the last 4 characters) and never sent anywhere except to the Claude API by the official Anthropic SDK.
- **Your interview data** (transcripts, answers, notes, evaluations, your name, drill scores) is stored as JSON files in `data/` on your computer. The interview content is sent to the Claude API to generate the interviewer's replies and the evaluation.
- `.env`, `data/sessions/`, `data/generated/`, `data/settings.json` and `data/drill-log.jsonl` are listed in `.gitignore`, so they are not committed if you fork or contribute.

## Built-in protections

Both backends, the Node one in `server/` and the Python one in `backend/`, apply the same protections. The same contract tests check them.

In the Python backend's group case, each teammate is a separate model call. A teammate's prompt holds only that teammate's own private note, so it cannot leak another's; `backend/tests/test_agents.py` checks this.

- The server listens on `127.0.0.1` only by default.
- Requests whose `Host` header is not `localhost` / `127.0.0.1` / `[::1]` (or a name you list in `ALLOWED_HOSTS`) are rejected — this blocks DNS-rebinding attacks.
- Every write request must be same-origin and `Content-Type: application/json`; the server never sends CORS headers. Other websites open in your browser therefore cannot make your local Case Room spend your API credits, read your data or change your key.
- Changing the API key or settings is accepted only from the computer running Case Room, even if you set `HOST=0.0.0.0`.

## Referral codes

The author can let people without a key use the author's key, through a relay in `relay/` (a Cloudflare Worker). The key lives only in the relay's secrets: it is never in this repository, in the app, or on anyone else's computer. People enter a referral code instead, which is stored in their `.env` as `CASEROOM_REFERRAL_CODE` and sent where a key would go.

The relay only forwards the two kinds of request Case Room makes, refuses tools, limits models and `max_tokens`, counts requests per code per day, and blocks an address after 20 wrong codes in an hour. Interview content passes through the relay on its way to Claude; it is not stored. The hard limit on spending is the monthly limit set on the key's workspace in the Claude Console. Setup: [relay/README.md](relay/README.md).

A referral code works like a password: anyone who knows it can spend the author's credits up to those limits. Never put a real code in the repository.

## Updates

The launcher and the Settings page install new versions only from the GitHub Releases of the repository named in `package.json` (`caseRoom.updateRepo`, currently `jessecyc/case-room`), downloaded over HTTPS. The archive is unpacked in memory, paths that try to leave the app folder are rejected, and `.env` and the personal files in `data/` are never overwritten. Copies installed with `git clone` are never modified automatically. Auto-update can be turned off in Settings → 關於與更新.

## Do not

- **Do not deploy Case Room as a public website.** It has no login: anyone who can reach it can use your API key's credits and read your interview history. Each person should run their own copy with their own key.
- **Do not commit `.env`** or paste your key into issues, screenshots or chats. If a key is ever exposed, revoke it immediately in the Claude Console (Settings → API keys) and create a new one.
- Before you push, check what will be committed: `git status` and `git diff --cached --stat`.

## Reporting a vulnerability

Please open a GitHub issue **without** including any key or personal data, or contact the maintainer privately through GitHub.

---

## 中文摘要

- Case Room 只在你自己的電腦上執行：沒有共用伺服器、帳號或資料庫。每個人用自己的 Claude API 金鑰。
- 金鑰只存在 `.env`；面試資料只存在 `data/`；兩者都已被 `.gitignore` 排除，不會被上傳到 GitHub。
- 金鑰儲存前會先驗證，打錯的金鑰不會蓋掉可用的金鑰。
- 推薦碼：作者的金鑰只放在轉發站（`relay/`），不在程式裡。使用者輸入推薦碼，面試內容經過轉發站送到 Claude，轉發站不保存內容。推薦碼就像密碼，不要寫進 repo。
- 自動更新只從作者的 GitHub Releases（HTTPS）下載，永遠不會覆蓋 `.env` 和你的紀錄；可在設定關閉。
- 內建防護：只監聽本機、拒絕非本機 Host（防 DNS rebinding）、所有寫入請求必須同源且為 JSON（其他網站無法讓你的瀏覽器動用你的額度或改你的金鑰）、金鑰與設定只能從本機修改。
- **不要把 Case Room 架成公開網站**（沒有登入機制，別人可以用你的額度、看你的紀錄）。
- **不要提交 `.env`**。金鑰一旦外流，立刻到 Claude Console 撤銷並建立新的。
