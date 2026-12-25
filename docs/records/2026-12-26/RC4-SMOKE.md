# `v0.20.0-rc.4` 安裝版人工驗收清單（2026-12-26）

這份是 rc.4 發行前要在三台實機上逐項操作的清單，還沒有結果。格式沿用 [rc.2 Windows 驗收](../2026-12-11/WINDOWS-ACCEPTANCE-rc2.md)，判讀規則沿用 [安裝包人工驗收](../../RELEASE-SMOKE-TEST.md)。結果寫成另一份有日期的紀錄，並把本頁的「結果」欄填進去。本頁不打 tag，也不代表 rc.4 已建置。

| 項目 | 值 |
|---|---|
| 對象 | `v0.20.0-rc.4`，尚未建置；從某個 `main` commit 切出時，把 commit 填在這裡 |
| 對照的上一版 | `v0.20.0-rc.3`（tag 存在，`69ed4e59`，2026-12-11） |
| 範圍 | `git log v0.20.0-rc.3..origin/main --first-parent`，於 `main@1bb4fce4` 共 182 個合併；本頁只列操作者看得到的路徑，不列重構、測試與文件 |
| 平台 | macOS（Apple Silicon，DMG）；Windows 11（NSIS；PowerShell 5.1、PowerShell 7、WSL2）；Kali 或 Debian／Ubuntu x64（DEB） |

## 怎麼記

- 每項填 **PASS／FAIL／NOT TESTED**。沒做、被略過或前置條件不足都不是 PASS。FAIL 留原始輸出或畫面。
- 照畫面操作。不照畫面做的地方（直接讀資料庫、用 `curl` 代替瀏覽器、靜默安裝）寫在結果紀錄的「測試方式與偏離」。
- 每台機器記：安裝檔名與 SHA-256、關於頁的建置識別、OS 版本、shell 與版本、mitmproxy 版本、瀏覽器。
- 要用真的 shell、PTY 或代理的項目，就用真的。合成資料做出來的結果不算這一項。

### CI 欄的意思

| 值 | 意思 |
|---|---|
| **無 CI** | 沒有任何 CI leg 跑到。只有這份清單會發現它壞掉 |
| 單元 PTY | Vitest 用真的 bash／zsh PTY，只在 Linux 與 macOS 的 leg 跑（`test/capabilities.json`：Windows 的 `pty`、`zsh`、`tmux` 是 absent） |
| 單元 pwsh | Vitest 跑真的 PowerShell，三個 OS 都有，但沒有 PTY |
| e2e | Playwright 驅動 `out/main` 的 Electron，**只在 Ubuntu**，不是安裝版 |
| 安裝 smoke | `windows-install-smoke.yml`／`linux-install-smoke.yml` 安裝 NSIS／DEB 後跑一條記錄與交付流程。手動或路徑觸發，不是每個 PR 都跑。macOS 沒有這一條 |

## 0. 三個 OS 都要做：安裝與升級

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | mac | Win | Linux |
|---|---|---|---|---|---|---|---|---|
| 0.1 | 下載與雜湊 | 從 Release 下載，`shasum -a 256`／`Get-FileHash` 對 `SHA256SUMS.txt` | 相符 | 下載檔 | **無 CI** | | | |
| 0.2 | 乾淨安裝 | 在沒裝過 RedLog 的帳號安裝並從啟動器開啟 | 無專案、無來源；`~/.zshrc`、`~/.bashrc`、`profile.ps1` 的雜湊在接入前不變 | 安裝程式 | 安裝 smoke（Win、Linux）；macOS **無 CI** | | | |
| 0.3 | 從 rc.3 升級 | 先裝 rc.3，建一個有指令與 HTTP 的專案，再裝 rc.4 | 舊專案開得起來，開啟檢查通過；舊 hook 繼續記錄；舊專案的 token 降為 legacy 後外部終端仍能送（#259） | 真的升級 | **無 CI** | | | |
| 0.4 | rc.3 的更新提示 | 在 rc.3 上重開 app | 提示 rc.4（裁定 98） | `api.github.com` | **無 CI** | | | |
| 0.5 | 關於頁的建置識別 | 設定 ▸ 關於 | 是切出 rc.4 的 commit，不帶 `+local`（#96） | — | **無 CI** | | | |

## 1. macOS

### 1.1 安裝

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| M1 | Gatekeeper | 拖到 `/Applications`，照 README 第一次開啟 | 能開；畫面說明與 README 一致 | DMG | **無 CI** | |
| M2 | 螢幕錄製權限（#193） | 首次設定走到截圖之前 | 先說明需要「螢幕錄製」權限，有「開啟系統設定」，不擋後續步驟；沒給權限時截圖只有桌布 | 系統權限 | **無 CI** | |

### 1.2 只在 macOS 的路徑

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| M3 | zsh 開著的分頁（#181） | 接入前先開一個 zsh 分頁；接入後在那個分頁貼上畫面給的一行 | 那一行先載入 hook，再按一次 Enter；canary 收到 | Terminal.app／iTerm2 的 zsh | 單元 PTY（`terminal-activation-reload`） | |
| M4 | bash 3.2 的 `PROMPT_COMMAND`（#308） | `/bin/bash` 的 rc 在 hook 之後加 `PROMPT_COMMAND="$PROMPT_COMMAND; history -a"`；打 `false`、`(exit 3)`、`echo x` | 三行都記到，結束碼 1、3、0；沒有把 `history -a` 記成一行 | macOS 內建 bash 3.2 | 單元 PTY | |
| M5 | HUD 閒置（#37、#223、#226） | 開 HUD，閒置 10 分鐘，看活動監視器 | GPU 接近 0；警報閃爍仍正常 | 真的 GPU | **無 CI** | |
| M6 | Claude Code 的 cause bridge（#272） | AI 代理擷取 ▸ Claude Code 勾「將 Claude Code 執行的指令關聯到它的工具呼叫」，讓 Claude Code 跑一個 Bash 工具 | 那道指令在 Inspector 連到工具呼叫；取消勾選後 `~/.claude/settings.json` 的 hook 移除 | 真的 Claude Code、zsh | e2e（`agent-cause-bridge`，假的 Claude Code） | |

## 2. Windows 11

### 2.1 安裝

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| W1 | SmartScreen 與 GUI 安裝 | 雙擊安裝檔，不用 `/S` | 「其他資訊 → 仍要執行」可過；繁中提示與按鈕名稱一致（#120） | NSIS GUI | **無 CI**（安裝 smoke 用靜默安裝） | |
| W2 | 從系統匣結束 | 系統匣右鍵 ▸ 結束 | app 結束，mitmdump 與擷取瀏覽器跟著結束 | Win32 系統匣 | **無 CI** | |

### 2.2 PowerShell

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| W3 | **內建終端 PowerShell 的輸出**（#94、#105） | 內建終端開 PowerShell 分頁，打 `echo w3-out`、`Get-ChildItem`、`exit 3` | 每道的輸出都不是 0 B，內容對；結束碼對 | ConPTY + PowerShell 5.1 | **無 CI**（rc.2 在這裡錄到 0 B） | |
| W4 | 外部 PowerShell 5.1 與 7 | 一鍵接入後開新的 PowerShell，打 `whoami`、`exit 2` | 指令與結束碼記到；`redlog status` 正確 | 真的 PowerShell | 安裝 smoke（`packaged-powershell-matrix`） | |
| W5 | outbox 與送出 runspace（#300） | 外部 PowerShell 連打 50 道指令並計時；再把 app 關掉打 5 道 | 提示字元不等網路；app 關著時只說一次原因（「RedLog 沒在執行，也沒有專案」），不是每道都說 | PowerShell runspace | 單元 pwsh | |
| W6 | RedLog 不在時不等逾時（#143、#211、#231） | 用工作管理員結束 RedLog，在已接入的 PowerShell 打指令 | 每道不多等數秒；重開後補進 | 真的 PowerShell | 單元 pwsh | |
| W7 | `Redlog-Run` 與 `redlog attach` | `Redlog-Run cmd /c "exit 4"`；`redlog attach` 一個存在、一個不存在的檔案 | 只記一筆 exit 4（#95）；有檔案不存在時結束碼非 0 | 真的 PowerShell | 安裝 smoke（部分） | |

### 2.3 WSL

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| W8 | **內建終端 WSL 的輸出**（#94、#105） | 內建終端開 WSL 分頁，打 `echo w8-out`、`ls /`、`false` | 輸出不是 0 B；結束碼 0、0、1 | ConPTY + WSL2 bash | **無 CI** | |
| W9 | 只在一處提供 WSL、NAT 提醒（#150、#208、#101） | 首次設定選「記我的 WSL」；設定 ▸ 指令與終端 | WSL 只出現一次；NAT 模式時提醒在接入步驟旁 | WSL2 NAT | **無 CI** | |
| W10 | NAT 下的 RedLog 分頁（#309） | NAT 模式的 RedLog WSL 分頁打 `redlog status` | 說指令經暫存送進、輸出仍保留；不說「輸出不保留」 | WSL2 NAT | 單元 PTY（Linux 上模擬） | |

## 3. Linux（Kali 或 Debian／Ubuntu）

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| L1 | DEB 安裝與啟動 | `sudo apt install ./redlog_*.deb`，從選單開啟 | 能開；`redlog-cli` 在 PATH | dpkg、桌面環境 | 安裝 smoke（Linux） | |
| L2 | Wayland 與 X11 | 在 Wayland 與 X11 各截一張圖、開 HUD | 截圖不是黑畫面；HUD 在最上層 | 真的顯示伺服器 | **無 CI**（CI 只有 xvfb） | |
| L3 | tmux pane（#232） | 在 tmux 兩個 pane 各打一道指令 | 時間軸列名與 Inspector 顯示各自的 pane | tmux + bash／zsh | 單元 PTY（`tmux-pane`） | |
| L4 | 容器 spool（#252） | 照 [Container capture](../../container-capture.md) 掛共享目錄進 Exegol 或 Kali Docker，打 3 道指令 | 記到指令、結束碼、目錄與耗時，不記輸出；容器裡沒有 token | Docker + 容器內 bash | **無 CI**（單元只測讀 spool） | |
| L5 | spool 只讀一般檔（#250） | 在 `~/.redlog/pending` 放一個 symlink 與一個 FIFO | 都不被讀；app 不卡住 | 真的檔案系統 | 單元 | |

## 4. 三個 OS 各做一次

結果欄依序填 mac／Win／Linux。Windows 的 shell 用外部 PowerShell，WSL 另記。

### 4.1 首次設定與專案

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C1 | 首次畫面（#166） | 第一次開新專案 | 擷取瀏覽器排第一；首頁有「連接 AI 代理」；離線時有「先記錄指令，稍後設定 HTTP」 | — | e2e（`first-run`） | ／／ |
| C2 | 這台機器有什麼（#324） | 首次畫面與 設定 ▸ 指令與終端 的「On this machine」 | 列出 shell、tmux、8080 port（開著 Burp／Caido 時寫出佔用的程式）、Claude Code／Codex 目錄；只讀不改 | 真的 PATH、socket | e2e（`environment-scan`） | ／／ |
| C3 | 三層擷取（#325、#330） | 設定 ▸ 其他擷取來源 | 頁首「What to turn on first」分核心／情境／進階；不改任何開關 | — | e2e（`capture-tiers`） | ／／ |
| C4 | 從 Burp／Caido 範圍建專案（#185、#262） | 建立專案 ▸ 進階設定，匯入 Burp 與 Caido 的範圍檔各一 | 預覽只收能完全對應的規則，其他逐條寫原因；勾「沿用上一個專案」只帶排除與個人網域 | 真的 Burp／Caido 匯出檔 | e2e（`scope-import`，fixture 檔） | ／／ |
| C5 | 這台機器上的變更（#186） | 設定 ▸ 指令與終端 ▸ 這台機器上的變更 ▸ 還原 | 列出每個加過 hook 的檔案；還原只移除 RedLog 的行；CA 只給指令不執行 | 真的 rc 檔 | 單元 | ／／ |
| C6 | 儲存空間（#182） | 設定 ▸ 資料規則與保留 | 「Storage used」分項；大型 sidecar 可清理並先說影響 | 真的磁碟 | 單元 | ／／ |

### 4.2 指令

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C7 | 100 道指令與延遲（#25：#209、#283、#301） | 外部 bash 與 zsh 各打 100 道 `echo`，同一機器不裝 hook 再打一次 | 每道都記到；裝 hook 的每道多出的時間記下數字（#25 尚未結案，只記不判） | 真的 bash／zsh | 單元 PTY（`zsh-latency`，需 `REDLOG_PERF=1`，不是 gate） | ／／ |
| C8 | 外部 shell 打 `exit`（#157） | 外部 bash 與 zsh 打 `exit 7` | 最後一道以 7 結束，不是開著不關 | 真的 bash／zsh | 單元 PTY | ／／ |
| C9 | 包裝指令（#141、#160） | `timeout 5 curl -I http://example.com`、`rlwrap nc -h`、`nohup sleep 1` | 目標與工具讀穿包裝；`watch`、`fzf` 不讀穿 | 真的 shell | 單元 | ／／ |
| C10 | 通道區間與 HUD 中繼節點（#243、#247、#249） | `ssh -N -L 8000:127.0.0.1:80 <host>`（前景）與 `ssh -f -N -D 1080 <host>` | 時間軸終端列下多一條區間；背景那條是短虛線，寫「未記錄結束」；HUD 列出中繼節點 30 分鐘；不再寫 `pivot` 列 | 真的 ssh | e2e（`tunnel-intervals`、`relay-nodes-from-commands`） | ／／ |
| C11 | 掃描輸出檔（#238、#239） | 附加 Nmap XML、ffuf JSON、nuclei JSONL 各一 | Inspector 讀成表（最多 500 列） | 真的工具輸出 | e2e（`scan-preview`，fixture） | ／／ |
| C12 | AD 與 SSH 戰利品（#234） | `cat` 一段 NTLMv2、Kerberoast、NTDS、OpenSSH 私鑰的測試字串 | 證據 ▸ 戰利品依類型列出 | 真的 shell | 單元 | ／／ |

### 4.3 HTTP

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C13 | 擷取瀏覽器走 pipe（#106、#151） | 啟動擷取瀏覽器；`lsof -i :9222`／`netstat` | 沒有 9222 listener；啟動結果依第一個回應判斷 | 真的 Chromium | e2e（`capture-browser-*`） | ／／ |
| C14 | 自動填入不外連（#274，#38） | 擷取瀏覽器開一個有表單的頁面 | HTTP 頁沒有 autofill 的伺服器查詢 | 真的 Chromium + mitmproxy | e2e（`capture-browser-noise`） | ／／ |
| C15 | Burp／Caido 串接檢查（#264） | Burp 的 upstream 指向 RedLog，按「檢查串接」；Caido 再做一次 | Burp 通過；Repeater 送的請求出現在 HTTP 頁。Caido 的結果記下（#265 尚未實機驗證） | 真的 Burp Suite、Caido | e2e（`upstream-chain`，假的上游） | ／／ |
| C16 | 本機 API 擋瀏覽器（#284） | 在任一瀏覽器開一個會 `fetch('http://127.0.0.1:<api-port>/api/health')` 的本機頁面；再用 `curl` 打同一網址 | DevTools 的網路分頁顯示 403；`curl` 照常回應 | 真的瀏覽器 | 單元（`api-cross-site`，手寫 socket） | ／／ |
| C17 | 複製原始請求（#165） | HTTP 頁 ▸ 一筆請求 ▸ 「複製原始請求」，貼進 `sqlmap -r` | sqlmap 讀得進 | 剪貼簿 | 單元 | ／／ |

### 4.4 AI 代理

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C18 | 對話閱讀（#214、#233、#236、#278） | 用真的 Claude Code 跑一段含子代理的對話 | 分回合；工具輸入讀得到；子代理掛在工具呼叫下；來源只標 Operator／Verified／Reported | 真的 Claude Code | e2e（假的 transcript） | ／／ |
| C19 | 多個 session（#299） | 活動紀錄 ▸ AI 對話開 5 個 session，切來切去 | 最多留 4 個分頁；切回來位置與摺疊狀態不變；目標與 Verified 篩選可用 | — | e2e（`transcript-sessions`） | ／／ |
| C20 | `/compact` 與換檔（#290、#318） | 在 Claude Code 跑 `/compact`；再暫停、恢復 | `/compact` 後繼續記錄，不從頭重讀；暫停中的內容不留；讀不到時健康度顯示錯誤並自動重試 | 真的 Claude Code | 單元 | ／／ |
| C21 | Codex | 安裝 Codex 整合，跑一段對話 | 對話記到 | 真的 Codex | **無 CI** | ／／ |

### 4.5 證據、標記與截圖

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C22 | 貼上截圖（#173） | 截圖頁按 ⌘V／Ctrl+V 貼一張圖 | 存成鏈上截圖 | 系統剪貼簿 | 單元 | ／／ |
| C23 | 定期截圖（#319） | 設定 ▸ 其他擷取來源 ▸ Screenshots 開「Take screenshots periodically」，30 秒，跑 3 分鐘；中間暫停 1 分鐘 | 畫面沒變時不存；暫停期間沒有；匯出預設不帶，選了才帶 | 真的螢幕 | 單元（`periodic-screenshot-*`） | ／／ |
| C24 | 拖入檔案（#189、#242） | 從檔案總管／Finder 拖兩個檔案進視窗 | 覆蓋層寫出專案名、數量與雜湊；確認後才加入 | 真的拖放 | **無 CI**（rc.2 也沒測） | ／／ |
| C25 | 閱讀器與複製（#144、#174） | 長輸出開「只看符合的行」「行號」「終端機顏色」；「複製為 Markdown」 | 三個開關有效；貼出的片段先寫出處 | — | e2e（`cast-content-reader`） | ／／ |

### 4.6 專案資料

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C26 | 封存（#255） | 關閉專案 ▸ 封存 ▸ 開啟 | 狀態列「唯讀」；不擷取、不寫入 | — | e2e（`project-archive-readonly`） | ／／ |
| C27 | 備份與還原（#258） | 備份一個專案；從備份還原 | 還原到新資料夾，不覆蓋；同一個 engagement 已存在時拒絕 | 真的磁碟 | e2e（`project-backup`） | ／／ |
| C28 | 換一台電腦還原（#260） | 在 mac 備份，在 Windows（或反過來）還原，再記一道指令 | 新列用新電腦的金鑰；提示寫出指紋；驗證器報兩把金鑰 | 兩台實機 | **無 CI** | ／／ |
| C29 | 開啟檢查與復原（#261、#267） | 開一個大專案；另把一份複本的 `timeline.db` 截掉尾端再開 | 開啟時顯示檢查進度，可取消；損壞的拒絕開啟，「復原到副本…」產生 `recovery-report.json` | 真的 SQLite 檔 | e2e（`project-integrity`、`project-open-check`） | ／／ |

### 4.7 交付

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C30 | 證據包 v5 與兩個驗證器（#212、#216、#218、#224） | 匯出證據包；跑內附的 `redlog-verify.py`；改一個位元組再跑 | 第一次 exit 0；扣下的列寫成 stub 並說明；改過後非 0 | 真的 Python 與 `cryptography` | 單元 | ／／ |
| C31 | 依當時範圍交付（#244、#251） | 中途改範圍，`redlog-cli export bundle --scope-basis at-event` 與 `current` 各一次 | 兩份的交付列數不同；manifest 寫出範圍版本 | 安裝版的 `redlog-cli` | 單元 | ／／ |
| C32 | 擷取缺口一律交付（#298） | 檔案監看開著時刪掉被看的資料夾；匯出 | 時間軸有缺口列；匯出預覽列出缺口；不能取消勾選 | 真的檔案系統 | e2e（`capture-gap-*`） | ／／ |
| C33 | AI 原始副本的核准（#271、#296） | 整個專案的證據包 ▸ AI transcripts 區選一個 session，看預覽，按「Approve」 | 主視窗跳出原生確認，預設「取消」；確認後包裡有遮蔽過的副本，驗證器通過；扣下任何一列時不能選 | 原生對話框 | e2e（`export-ai-transcripts`；原生對話框以測試替身代替）→ 原生對話框本身 **無 CI** | ／／ |
| C34 | 單一 AI session 匯出 Markdown（#317） | AI 對話 ▸「Export as Markdown」 | 走同一個匯出預覽；檔案只含畫面上的讀法 | — | e2e（`session-markdown-export`） | ／／ |
| C35 | `sanitize` 已移除（#241） | `redlog-cli sanitize` | 說沒有這個指令 | 安裝版 CLI | 單元 | ／／ |

### 4.8 CLI 與 skill

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C36 | 唯讀查詢（#310） | `redlog-cli query 'password'`、`target <id>`、`http`、`loot` | 一列一筆；最後一行是 `end:` 或 `more: <下一頁的指令>`；長值截斷並給讀完的指令 | 安裝版 CLI | 單元（`cli-readonly-queries`） | ／／ |

### 4.9 解除安裝

| # | 項目 | 步驟 | 預期結果 | 實際走的 | CI | 結果 |
|---|---|---|---|---|---|---|
| C37 | 解除安裝 | 先「還原」，再照 README 移除 app | hook、捷徑、`redlog://` 移除；專案資料保留；cause bridge 若開過，hook 仍在 `~/.claude/settings.json`（已知，README 有寫） | 真的解除安裝 | 安裝 smoke（Win、Linux）；macOS **無 CI** | ／／ |

## 沒有 CI 會發現的項目

0.1、0.3、0.4、0.5、M1、M2、M5、W1、W2、**W3**、**W8**、W9、L2、L4、C21、C24、C28、C33 的原生對話框，以及 0.2 與 C37 的 macOS。其中 W3 與 W8 是 rc.2 錄到 0 B 輸出的同一條路徑（#94），修正（#105）之後還沒有人在安裝版上確認過。

## 不在這份清單

重構、測試、CI 與文件的合併；證據籃（#322）只有儲存層，介面要等 UI v2（C3.4），所以這一版沒有可操作的入口；UI v2 還沒合併；已砍除與暫緩的項目見[總待辦 §三](../2026-12-24/MASTER-BACKLOG.md)。
