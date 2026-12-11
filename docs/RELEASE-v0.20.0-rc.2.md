# RedLog v0.20.0-rc.2（候選版）

這是給三平台實機驗收用的第二個候選版，不是正式版。它取代 `v0.20.0-rc.1`：rc.1 沒有人安裝驗收過，之後 `main` 又多了六項操作者看得到的變更，所以驗收改對這一版做。GitHub 上標成 pre-release：README 的下載連結與 app 內的更新檢查仍指向 v0.19.0，已安裝 v0.19.0 或 rc.1 的人不會被提示更新到這一版。

驗收步驟見 [安裝包人工驗收](RELEASE-SMOKE-TEST.md)。驗收發現的問題修在 `main`，再出下一個候選版。

## 安裝

- Windows x64：`RedLog.Setup.0.20.0-rc.2.exe`。
- Kali／Debian／Ubuntu x64：`redlog_0.20.0-rc.2_amd64.deb`，以 `sudo apt install ./redlog_0.20.0-rc.2_amd64.deb` 安裝。
- macOS Apple Silicon：`RedLog-0.20.0-rc.2-arm64.dmg`，拖入 Applications。
- 每份安裝包都列在 `SHA256SUMS.txt`。安裝前請先核對。

**安裝包沒有簽章，也沒有公證，第一次開啟要手動放行：**

- macOS：Gatekeeper 會擋下。到「系統設定 ▸ 隱私權與安全性」按「仍要打開」。
- Windows：SmartScreen 會顯示不明的發行者。按「其他資訊 → 仍要執行」。
- Linux：不需要。

**裝了 rc.1 的機器要手動下載這一版。** 更新檢查不會提示候選版。

## rc.1 之後的變更

完整列表在 CHANGELOG 的 Unreleased 段落最上面八項。

- **`redlog attach <檔案>...`**：在已載入 hook 的 bash、zsh、PowerShell 裡，把檔案直接加進目前開著的專案當證據。app 不跳確認框。紀錄標明來源是終端機。
- **分頁程式回到你的終端機上**：錄製期間 `git log`、`man` 不再被改成一次印完；你自己的分頁程式照常分頁，它顯示的內容不進紀錄，那一筆紀錄標成「互動式程式 — 輸出未轉送」。
- **PowerShell 的 `redlog status`**：回報這個終端機有沒有在錄；指令沒有被保存時，下一個提示會說原因，每種原因說一次。
- **連接終端機前先看會改什麼**：流程列出會改的檔案與加進去的那幾行，按「安裝」才動手。打開流程本身不再安裝任何東西。
- **安裝版帶命令列工具**：`redlog-cli.js` 在 app 的 resources 裡，設定 ▸ 關於列出執行它的那一行。要用你自己的 Node.js 執行。
- **匯出預覽**：範圍內的紀錄有幾筆是這台機器自己的位址，預覽會寫出來。
- **狀態列**的錄製標籤不再蓋到旁邊的 IP 狀態。
- **相依套件**：Electron 45.7.0，以及 ws、chokidar、js-yaml 等的小版本。

v0.19.0 到 rc.1 的變更見 [rc.1 的說明](RELEASE-v0.20.0-rc.1.md)。

## 升級注意

- **hook 要重新載入。** 上面前三項都在 shell hook 裡。升級後在設定裡重新安裝 hook，或開新的終端機，才會生效。
- **`redlog attach` 開了一條新的路。** 本機 API 多了 `POST /api/artifact`。拿得到 API token 的程式都能呼叫它，讓 app 把這個使用者讀得到的檔案複製進專案；專案的內容會進匯出。這是擁有者知情後接受的（[裁定 91](records/2026-12-11/DECISIONS.md)）。這樣進來的檔案，紀錄上的來源是「終端機」。
- **書籤**：開啟有書籤的專案時，每一筆會寫成鏈上的一筆標記，只做一次。標題、備註與網址保留。
- 從這一版回到 v0.19.0 沒有測過。驗收請用測試專案，或先備份專案目錄。

## 驗證與限制

- 出這一版的 `main` commit 在 Windows、macOS、Ubuntu 三個平台的 unit 與 e2e 全數通過，才會開始建置。
- **這一版還沒有做已安裝套件的實機驗收**，這正是它的用途。以下都還沒有跑：
  - Windows 11 的 NSIS 安裝、PowerShell、HTTP／HTTPS、匯出與解除安裝；
  - Kali 的 apt 安裝與同樣的流程；
  - macOS DMG 的下載、Gatekeeper 放行與同樣的流程。
- **rc.1 之後的六項功能都沒有在真實視窗或真實終端機裡手動操作過**，只有自動測試：
  - `redlog attach`：bash、zsh（Linux、macOS）、Git Bash（Windows）與 PowerShell（三個平台）對著測試用的假 app 跑過。WSL 的路徑轉換沒有跑過。
  - 分頁程式：在偽終端機裡跑了真的 `less` 與 `git log`。`man`、`systemctl`、`journalctl` 沒有跑過。
  - 連接終端機的預覽、設定 ▸ 關於的命令列工具、匯出預覽的那一行：沒有在視窗裡看過。
- 相依套件是只改 lockfile 升級的，本機沒有對新版本跑過測試；依據是 CI。
- rc.1 的說明裡列的限制仍然適用：「HTTP 擷取看不到什麼」是讀程式得到的；rc.1 那兩天的畫面變更也沒有在真實視窗裡看過。
