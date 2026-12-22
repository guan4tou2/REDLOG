# Windows 安裝版驗收：`v0.20.0-rc.2`（2026-12-11）

照 [安裝包人工驗收](../../RELEASE-SMOKE-TEST.md) 的五節，在一台 Windows 機器上對已安裝的
候選版逐項操作。發行 `rc.2` 時寫的是「沒有人在任何一台機器上安裝過這個候選版」
（[決定](DECISIONS.md) §7）；這是第一份安裝後的結果。

| 項目 | 值 |
|---|---|
| 對象 | `RedLog.Setup.0.20.0-rc.2.exe`，GitHub Release `v0.20.0-rc.2` |
| SHA-256 | `13057cc8fc4902a6ff1f348073248187d990bd4083f884a19ec9c738e6884198`，與 `SHA256SUMS.txt` 相符 |
| 建置識別（關於頁） | `ea7c0646+local`（見 #96） |
| OS | Windows 11 Pro Insider Preview，build 26340，x64，顯示比例 130% |
| Shell | Windows PowerShell 5.1；Git for Windows 的 bash；WSL2 Ubuntu-24.04（bash 5.2.21）、kali-linux（bash 5.2.37），NAT 網路 |
| 工具 | mitmproxy 11.0.2（測試中用 `uv tool install` 安裝）、Chrome（擷取瀏覽器） |
| 測試專案 | `rc2-smoke-win`、`rc2-project-b` |

測試途中 `v0.20.0-rc.3` 發行了。它與 `rc.2` 的差別只在更新檢查
（`src/main/services/updater.ts`、`App.tsx`、preload），下面每一項發現在 `rc.3` 一樣成立。

## 測試方式與偏離

大部分操作照 app 畫面的指示做，用螢幕操作點擊與輸入。以下幾處**不是**照畫面做的，
結果判讀要考慮進去：

- **安裝用 `/S` 靜默安裝**，沒有走過 SmartScreen 的 GUI 安裝流程。
- **核對用直接讀資料庫**：以唯讀方式開 `timeline.db` 數事件與輸出長度。API 會扣下範圍未回答的事件，
  不能拿來數。
- **HTTP 驗證**時，有一部分請求是從測試工具的 shell 用 `curl` 送的；擷取瀏覽器的分頁有一次是用它的
  CDP（`/json/new`）開的，因為測試工具不能操作瀏覽器。
- **app 的結束**：結束只在系統匣圖示的右鍵選單，測試工具沒有右鍵工作列的權限，所以三次重啟都用
  `Stop-Process -Force`。這也等於測了「當掉後重開」，但沒有測正常結束。
- **輸入**：多數指令以模擬鍵盤逐字輸入；少數用剪貼簿貼上，其中一次造成 Git Bash 的 bracketed paste
  不執行（見 §3），已排除。
- **視窗大小**用 Win32 API 調整，不是拖拉邊框。

## 1. 下載與安裝

| 項目 | 結果 | 說明 |
|---|---|---|
| 下載與 SHA-256 | PASS | 與 `SHA256SUMS.txt` 相符 |
| 安裝 | PASS（靜默） | `/S` 結束碼 0，裝在 `%LOCALAPPDATA%\Programs\RedLog`，每使用者安裝 |
| SmartScreen／從開始選單啟動 | 部分 | 用開始功能表的 `.lnk` 啟動成功；SmartScreen 提示沒有看到，因為是靜默安裝 — NOT TESTED |
| 第一次畫面乾淨、不改既有設定 | PASS | 無專案、無來源；既有 `profile.ps1` 的雜湊在安裝、接入、移除前後都沒變 |
| 100 道指令計時 | 見 §3 | Git Bash 100 道從 16:22:36 到 16:25:03，約 2 分半（受模擬輸入速度限制，不是 app 的速度）；「安裝開始到第一份可驗證的記錄」沒有分開計時 — NOT TESTED |

## 2. 建立專案與擷取設定

| 項目 | 結果 | 說明 |
|---|---|---|
| 建立專案、設定範圍 | PASS | 範圍頁寫明一筆範圍涵蓋所有連接埠 |
| PowerShell 接入 | PASS | 預覽列出 `Microsoft.PowerShell_profile.ps1 · 新建` 與要加的兩行，按「安裝」前不寫入；canary 收到 |
| Git Bash 外部接入 | FAIL | 卡片有「接入」，按下去只說「目前無法接入 Bash，尚未安裝」。Windows 上本來就拒絕這種安裝，畫面沒說 — #100 |
| WSL 外部接入 | 部分 | 照頂端的兩步加進 `~/.bashrc` 後有記錄，但經暫存檔延遲交付；網路模式的提醒只在頁尾 — #101 |
| HTTP 擷取設定 | 部分 | 最後成功，但路上八處說明有誤或缺 — #97 |
| 800×720、只用鍵盤 | FAIL | 版面不破；Ctrl+1–9 換頁可用；按 Tab 看不到焦點在哪 — #102 |
| 移除整合 | PASS | 設定 ▸ 指令與終端 ▸ 停用：8 秒復原提示後刪掉 profile 檔，`profile.ps1` 不變 |

## 3. 指令與輸出

| 項目 | 結果 | 說明 |
|---|---|---|
| 內建終端 Git Bash：100 道指令 | PASS | 連前 3 道共 103 組開始／結束；結束碼全對（10 道 exit 3）；每道輸出框得到，含 stderr；無重複、無串到下一道。cast 與事件時間差約 0.25 秒 |
| 內建終端 PowerShell 的輸出 | FAIL | 指令與結束碼對，輸出每一道都是 0 B — #94 |
| 內建終端 WSL 的輸出 | FAIL | 指令與結束碼對（0、1、4、1），輸出四道都是 0 B — #94 |
| 外部 PowerShell | PASS | 指令、結束碼（失敗記 1）、目標 127.0.0.1 偵測；`redlog status` 正確 |
| `Redlog-Run` | 部分 | 內層 stdout、stderr、exit 4 正確；外層又記一筆 exit 0 — #95 |
| `redlog attach` | 部分 | 兩個檔案（含空格路徑）附上、SHA 相符、來源標「終端機」；有檔案不存在時仍記 exit 0 — #95 |
| 沒開專案時 | PASS | 終端機標「未錄製」，橫幅說明；這段的指令兩個專案都沒有 |
| 當掉 → 離線暫存 → 重開 | PASS | 有專案身分時寫進 `pending`，重開後以原時間戳補進，exit 5 正確 |
| 當掉後的延遲 | FAIL | `api-port` 留著，hook 以為 app 在跑，每道指令多約 4.3 秒 — #25 留言 |
| 「在終端機執行」 | FAIL | 終端機沒開過時第一次按會丟掉指令 — #98 |
| `redlog-session`、Ctrl-C、Ctrl-Z、resize | NOT TESTED | |
| 原生 WSL（#36） | 未重現 | bash 5.2.21 用 #36 的腳本兩輪都完整；沒有 5.3 可測 — #36 留言 |

Git Bash 第一次測試時三道指令「卡住」：測試工具用剪貼簿貼上含換行的文字，bash 的 bracketed paste
把換行當文字插入。cast 裡那段是反白（`\e[7m`）。改成逐字輸入後正常，不是 app 的問題。

## 4. HTTP／HTTPS

| 項目 | 結果 | 說明 |
|---|---|---|
| app 啟動自己的代理 | PASS | mitmdump 由 RedLog 啟動，聽 127.0.0.1:6661 |
| HTTP、HTTPS nonce | PASS | 兩者都有 flow_id、headers、status、body（577 B，雜湊與直接抓取相同） |
| 未信任的 CA | PASS | 不信任時被拒；系統信任沒有被改 |
| 擷取瀏覽器 | PASS | 隔離設定檔，「✓ 已驗證（Chromium）」 |
| 停止後 | PASS | 6661 與 9222 無 listener，mitmdump 與擷取用 Chrome 結束，使用者自己的 Chrome 不受影響，系統代理未開，`http_proxy_stopped` 有記 |
| 擷取瀏覽器的 CDP | 待決定 | 固定開著不需驗證的 9222 — #99 |
| 隱藏非工作流量 | FAIL | 開著時仍列出 `update.googleapis.com`、`www.gstatic.com` — #38 留言 |
| 安裝偵測 | FAIL | app 開著時裝 mitmproxy，新專案的儀表板說「未安裝」，但按啟動立刻成功 — #97 第 7 項 |
| 終端機工具經代理、`certutil` 使用者信任、DNS 擷取 | NOT TESTED | |

## 5. 證據交付與隔離

| 項目 | 結果 | 說明 |
|---|---|---|
| 截圖 | PASS | 「已擷取畫面」，事件有檔案路徑 |
| 標記 | PASS | 標題含中文，原樣保存 |
| 拖入檔案 | NOT TESTED | 測試工具對檔案總管只有點擊權限，不能拖放 |
| 兩個專案 | PASS | 切換時有確認框；B 的指令只在 B，兩個專案之間的指令哪裡都沒記 |
| 多個分頁 | PASS | PowerShell、Git Bash、WSL 三個分頁同時錄；切專案後沿用的分頁錄進新專案。沒有分割窗格這個功能 |
| 匯出與驗證 | PASS | 隨包 verifier exit 0；改一個字元得到 `CHAIN BROKEN`，exit 1 |
| 匯出預覽 | PASS | 「其中本機位址（因範圍納入）2」 |
| 重啟後搜尋、讀輸出、再匯出 | PASS | 搜得到 `echo c57-out` 與錄影片段；詳情顯示 `c57-out · 9 B`；再匯出成功 |
| 解除安裝 | PASS | 程式、捷徑、登錄、`redlog://`、profile 的 hook 都移除；專案資料保留；殘留過期狀態檔 — #102 |

再匯出時 313 筆裡 275 筆是「待確認」，被扣下：沒有目標的指令（例如那 100 道 `echo`）一律要先回答範圍。
這是規格寫明的（FR-112），不是錯誤；記在這裡，是因為第一次匯出的人會看到大部分紀錄沒進包。

## 既有 issue 的結果

| Issue | 結果 |
|---|---|
| #25 | 補了 Windows 的數字；當掉後每道指令多約 4.3 秒 |
| #27 | 補了實際 ACL：token 只有擁有者，資料庫靠繼承；簽章私鑰多一條登入工作階段 SID 的讀取 |
| #36 | bash 5.2.21 未重現 |
| #37 | 閒置約一顆核心的 0.6%，未重現 |
| #38 | 重現 |
| #39 | 修正在；約 53 分鐘 0 筆 `opsec_state_changed`。未跑 24 小時 |
| #40 | 6 項中 1 項已修、1 項已處理、4 項仍在 |

## 這次開的 issue

| Issue | 內容 |
|---|---|
| #94 | 內建終端 PowerShell 與 WSL 的輸出都是 0 B（P1） |
| #95 | `Redlog-Run` 重複記錄；`redlog attach` 部分失敗記 exit 0 |
| #96 | 發行版的建置識別帶 `+local` |
| #97 | HTTP 擷取設定的八處說明 |
| #98 | 「在終端機執行」第一次按會丟掉指令 |
| #99 | 擷取瀏覽器固定開著不需驗證的 CDP 9222（待決定） |
| #100 | Windows 上 Git Bash 卡片的「接入」必定失敗 |
| #101 | WSL NAT 模式下三處說法不一 |
| #102 | 焦點、分頁徽章、結束、解除安裝的小問題 |

## 沒有測的

- SmartScreen 的 GUI 安裝；從系統匣正常結束；拖入檔案。
- `redlog-session`、Ctrl-C、Ctrl-Z／fg、終端機 resize。
- 終端機工具經代理（「讓新終端機透過 HTTP 擷取代理」）、`certutil` 使用者信任、DNS 擷取模式。
- 更新檢查：`rc.2` 在 `rc.3` 發行後重開，沒有出現更新提示，符合 `rc.2` 的行為（裁定 98 在 `rc.3` 才加入）。沒有測 `rc.3` 的更新流程。
- #39 的 24 小時、#19／#23 的大型專案、#22 的六條流程、#27 的系統管理員身分。
- bash 5.3（#36）。
