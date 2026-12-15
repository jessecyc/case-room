# 發布新版本

寫給維護者（目前是我自己）。使用者的 Case Room 會去看 GitHub 上 `jessecyc/case-room` 的 **Latest release**，版本號比他們手上的新，就自動下載安裝。所以發布一個新版本只有三件事：改版本號、寫更新內容、建立 Release。

## 步驟

1. 確認東西都正常：

   ```bash
   npm test
   pytest
   ```

   動過啟動檔、`uv.lock` 或安裝流程時，再跑 `pytest tests/launcher`：它會在一份全新的複本上實際安裝和啟動（要連網路）。CI 在 Windows、macOS、Linux 各跑一次。

   `pytest` 預設檢查 Node 後端。發布前也要對 Python 後端跑一次：先設定環境變數 `CASEROOM_SERVER_CMD=["python","-m","caseroom"]` 再跑 `pytest`。CI 會兩個都跑。

   如果改了面試官或評分的 prompt，也重跑幾場評測比較前後差異（會用到 API 額度，做法在 [evals/README.md](evals/README.md)）。

2. 把 `package.json` 和 `pyproject.toml` 的 `version` 改成新的版本號，例如 `1.0.0` 改成 `1.1.0`，再執行 `npm install --package-lock-only` 和 `uv lock` 更新兩個鎖定檔。
   - 只修 bug：改最後一碼（1.0.0 → 1.0.1）
   - 加功能：改中間（1.0.1 → 1.1.0）
   - 會讓舊資料不相容的大改：改第一碼（1.1.0 → 2.0.0）

3. 在 `CHANGELOG.md` 最上面加一段這個版本的重點，用使用者看得懂的話寫。

4. 提交並推上去：

   ```bash
   git add .
   git commit -m "v1.1.0"
   git push
   ```

5. 建立 Release（tag 要和 package.json 的版本一致，前面加 v）。下面這行會把 CHANGELOG 裡這個版本那一段當成更新內容；也可以到 GitHub 網頁的 Releases → Draft a new release 手動填：

   ```bash
   gh release create v1.1.0 --title "v1.1.0" --notes "（貼上這個版本的更新重點）"
   ```

發布後，使用者下次打開 Case Room 就會自動更新；已經開著的人，網站頂端會出現「新版本已推出」的提示。

## 注意

- 不要把 Release 標成 pre-release 或留在 draft，那樣使用者收不到（自動更新只看 Latest release）。
- 版本號只能往上加。tag 打錯了就刪掉 Release 和 tag 重建，不要拿舊的號碼重發。
- 更新會覆蓋程式檔案，但永遠不會動到使用者的 `.env`、`data/sessions/`、`data/generated/`、`data/settings.json`、`data/drill-log.jsonl`。如果新版本改了這些檔案的格式，要在程式裡做相容處理。
- 改了 `package.json` 的 dependencies 也沒關係，使用者的啟動檔會自動重新安裝套件。Python 套件也一樣，但改了 `pyproject.toml` 的 dependencies 之後一定要執行 `uv lock`，因為使用者裝的是 `uv.lock` 裡的版本。
