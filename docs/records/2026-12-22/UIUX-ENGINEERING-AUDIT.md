# UI/UX、工程、安裝引導與滲透實戰盤點紀錄（2026-12-22）

> **性質**：單日唯讀程式碼稽核與深度分析快照（非另一份規範或 roadmap）。  
> **核對基準**：`main@a3f17e92`（靜態程式碼、腳本與現有 GitHub Issues 盤點，未執行三平台實機安裝驗收）。  
> **單一真相來源**：產品原則見 [`docs/design/DESIGN-PRINCIPLES.md`](../../design/DESIGN-PRINCIPLES.md)、產品定位見 [`docs/PRODUCT-POSITIONING.md`](../../PRODUCT-POSITIONING.md)、介面標準見 [`docs/UIUX-STANDARD.md`](../../UIUX-STANDARD.md)、開發紀律見 [`CLAUDE.md`](../../../CLAUDE.md) 與 [`AGENTS.md`](../../../AGENTS.md)、工作順序見 [`docs/WORK-PLAN.md`](../../WORK-PLAN.md)。

---

## 1. 深層結構分析（第一性原理視角）

1. **產品定位已轉向「事後找得到（Knowability）」，但儀表板仍長得像稽核系統**：`DashboardView.tsx:290-335` 正常態首屏突出 `chained`、`localOnly`、`lastAnchor` 等稽核指標，而非操作員日常最關心的「指令有沒有真的錄到輸出、目前活躍目標、最近標記」。
2. **資訊架構與篩選心智模型重疊**：頂部 `FilterBar` 跨頁生效並影響匯出，但 `RecordingWorkspace`、`TimelineToolbar`（`/` 高亮）、`LootPanel`、`ScreenshotsView` 又各自保有輸入框，操作員不易直覺分辨哪些條件只影響畫面定位、哪些影響資料集與匯出。
3. **「取證 → 寫報告」交接鏈最後半步尚未串通**：`TranscriptView` 已具備 `blockToMarkdown`（`lib/transcriptSnippet.ts`），但 Timeline、HTTP History、Screenshots 尚未統一接入剪貼簿交接；`HttpDetail.tsx` 也缺少完整 Raw HTTP Request（Head + Body）複製。
4. **合成測試高度精密，但實機回饋迴圈嚴重滯後**：`CURRENT-STATUS.md` 顯示 rc.2 一上真實 Windows 11 即暴露 9 張實機單（含 P1 #94「PowerShell/WSL 輸出 0B」）；最該優先收斂的是實機擷取與效能底盤（#94、#19、#25、#1、#12）。
5. **防禦性狀態機散落於各前端元件**：`FirstRunView.tsx`（430 行）、`HttpHistoryPanel.tsx`（747 行）、`Timeline.tsx`（3,195 行）各自重複撰寫 `live` flag、generation counter、batch debounce 與 focus 重查；根本解方是落地 Spec 074（`core/read-contract.ts`）統一資料讀取層，而非訂定任意檔案行數上限。

---

## 2. 設計規範、`CLAUDE.md` 與 `AGENTS.md` 修改評估（[#137](https://github.com/guan4tou2/REDLOG/issues/137)）

**結論：不需要重寫，也不應另建第二份標準文件；僅需針對以下具體落差做精準修訂：**

| 文件 | 是否需要修改 | 具體建議修改內容 |
|---|---|---|
| [`docs/UIUX-STANDARD.md`](../../UIUX-STANDARD.md) | **需要（清理 + 裁定後增補）** | 1. 清理過時的 2026-09-07 稽核附註（`TerminalView` `⌘+/⌘-` 已實作；`Settings.tsx:1842` / `ProjectPicker.tsx:348` `✕` 已不存在；`SettingsPage` 現為 12 頁非 9 頁）。<br>2. 待 [#136](https://github.com/guan4tou2/REDLOG/issues/136) 裁定後，於附錄決策表（UX-005+）補入「儀表板去稽核化」與「`FilterBar` vs 頁內 `Find` 邊界」。 |
| [`AGENTS.md`](../../../AGENTS.md) | **小幅補強** | 於「Which document is authoritative」補一條防誤報規則：引用 `UIUX-STANDARD.md` 內部的舊日期稽核備註前，必須先核對當前程式碼，不得直接當成未修缺陷立案。 |
| [`CLAUDE.md`](../../../CLAUDE.md) | **小幅補強** | 1. 補記「合成資料／模擬橋接測試通過不等於真實作業系統 Shell / PTY / Proxy 驗證通過」。<br>2. 待 [#129](https://github.com/guan4tou2/REDLOG/issues/129) 收斂 `scripts/audit-ui.mjs` 後，同步列入 `Before you push` 說明。 |
| [`DESIGN.md`](../../../DESIGN.md) | **目前不需** | 依 `AGENTS.md`，它只是 `UIUX-STANDARD.md` 的摘要；待後者有 token 或原則異動後再同步。 |

---

## 3. 安裝設置摩擦、使用摩擦與引導改善分析（[#135](https://github.com/guan4tou2/REDLOG/issues/135)）

核對 `FirstRunView.tsx`、`CapturePreparation.tsx`、`RecordTerminalFlow.tsx`、`HttpCaptureStep.tsx` 後，現有首次引導在防呆與安全驗證上已很嚴謹，但存在四處主要上手摩擦：

1. **HTTP 首次設定的「系統 CA 信任」預設順序反置**：`HttpCaptureStep.tsx` 目前預設引導使用者改動主力機的 OS Root Store（`sudo security` / `certutil`），反把不污染系統憑證庫的「隔離擷取瀏覽器（使用 `trustSpki`）」放成次要選項。對重視本機衛生的滲透師，應優先引導零殘留的隔離瀏覽器。
2. **P3（AI Agent 操作員）在首屏找不到入口**：Claude Code / Codex 擷取目前被藏在 `FirstRunView` 最下方收合的 10 來源展開區；應提供輕量情境選擇（本機終端機 / Web 代理 / AI 代理），同時遵守 `UIUX-STANDARD.md` §26 不堆疊說明文案。
3. **離線／Air-gapped 內網環境缺乏無痛降級出口**：`CapturePreparation.tsx` 缺少 `mitmdump` / `uv` 時預設連網安裝或跳外部下載頁；無對外網路環境應提供明確的「先僅啟用終端機錄製，稍後再設 HTTP」低摩擦出口。
4. **跨視窗驗證切換與特殊環境邊界提示不足**：
   - `FirstRunView` 展開內建終端機時會 `scrollIntoView`，使上方驗證進度卡片滑出視野。
   - 系統安裝包未簽章（macOS Gatekeeper / Windows SmartScreen，見 #1、#96）構成啟動前第一道阻力。
   - 缺乏對「遠端 SSH 跳板機作戰（單一 PTY session 不拆分遠端個別指令）」與「`tmux` 多工器」的一行涵蓋邊界提醒。

---

## 4. 滲透工程師遺漏的使用情景與工具盤點（[#134](https://github.com/guan4tou2/REDLOG/issues/134)）

### 4.1 `hooks/command-class.json` 工具與 Wrapper 實況缺漏

目前 `hooks/command-class.json` 僅列有 `native` 12 個、`pty` 3 個（`socat`、`ssh`、`pwncat-cs`）、`wrappers` 4 個（`sudo`、`env`、`proxychains`、`proxychains4`）。實戰上缺少以下關鍵項目：

| 類別 | 目前缺漏的高頻工具 / 指令 | 滲透實戰影響 |
|---|---|---|
| **高頻 Wrappers** | `rlwrap`、`sshpass`、`torsocks`、`graftcp`、`doas`、`timeout`、`watch`、`nohup`、`stdbuf`、`unbuffer` | **`rlwrap nc -lvnp 4444` 會被當成 `relayed` 錄製，直接打壞 Reverse Shell 的 `Ctrl-Z / stty raw -echo / fg` 升級！** |
| **終端機多工器** | `tmux`、`screen`、`zellij` | 90% 滲透師在 `tmux` 內開多 pane 工作；外層啟動未列 `native` 會被 relay，且內部 pane 缺乏 session/pane 歸屬脈絡 |
| **互動式滲透與協定殼** | `netcat`、`msfconsole`、`evil-winrm`、`penelope`、`sliver-client`、`smbclient`、`ftp`、`sftp`、`telnet`、`mysql`、`psql`、`redis-cli`、`mongosh`、`sqlite3`、`docker exec -it`、`kubectl exec -it` | 雖部分已列入 #8 驗收矩陣，但尚未進入 `command-class.json` 實際分類政策 |
| **全螢幕 TUI / 分頁** | `htop`、`top`、`btop`、`man`、`fzf`、`lazygit`、`k9s` | 進入 `relayed` 會錄下大量 ANSI 重繪雜訊 |

### 4.2 尚未充分涵蓋的滲透實戰情景

1. **長時間背景常駐工具與 `Ctrl-C` 正常終止**：`responder`、`chisel`、`ligolo-ng`、`ntlmrelayx`、`mitm6`、`impacket-smbserver`、`python3 -m http.server` 等常以 `Ctrl-C`（exit 130）手動結束，不應一律被 UI 例外報告標示成失敗指令；且長跑指令若等到結束才可見輸出，演練當下無法即查。
2. **遠端 Attack Box / SSH 跳板機作戰**：本機 macOS 透過 `ssh kali` 進遠端主機打全場時，所有遠端操作被壓縮成單一巨型 PTY session，需在引導中明確告知邊界。
3. **離線／受限內網環境（Air-gapped）**：無法連網下載依賴或執行線上 OTS 錨定時的預設降級與引導。
4. **工具結構化輸出檔配對**：`nmap -oA`、`ffuf -o`、`nuclei -o`、`bloodhound-python` 等原生輸出檔比截斷 stdout 更具報告價值（已由既有 [#5](https://github.com/guan4tou2/REDLOG/issues/5) 追蹤，本輪不重複開單）。

---

## 5. 前端元件稽核與工程基礎盤點摘要

- **`node scripts/audit-ui.mjs --lines`（15 處 / 11 檔）**：9 處手寫 `<button>`（`LootPanel.tsx` ×4、`CreateProjectModal.tsx`、`HttpHistoryPanel.tsx`、`StatusBar.tsx`、`TranscriptView.tsx`、`TimelineLanesHeader.tsx`）、1 處手寫標題（`ActivityReader.tsx:63`）、5 處容器列 `bare-button`（多屬合法特例）。加上 `Timeline.tsx:2486` 與 `HttpDetail.tsx:81` 殘留 Unicode 箭頭及 `FilterBar.tsx:27` `max-h-[60%]` 高度過高（[#129](https://github.com/guan4tou2/REDLOG/issues/129)）。
- **`env.d.ts` 自動推導自 `preload`**：748 行手動鏡像風險（[#132](https://github.com/guan4tou2/REDLOG/issues/132)）；其餘架構項沿用既有追蹤（`Timeline.tsx` 拆分 → #33 D29、`project-legacy` 134 處 → Spec 073、`read-contract.ts` → Spec 074）。

---

## 6. 本輪盤點建立與收斂之 GitHub Issues 總表（#128–#138）

| Issue | 狀態 / 標籤 | 主旨 |
|---|---|---|
| [#128](https://github.com/guan4tou2/REDLOG/issues/128) | Open · `area:export` `priority:P1` | 將既有 Copy-as-Markdown 證據片段延伸至 Timeline、HTTP History 與截圖 |
| [#129](https://github.com/guan4tou2/REDLOG/issues/129) | Open · `area:uiux` `priority:P2` | 收斂 `audit-ui.mjs` 15 處手寫控制項、2 處殘留箭頭與 `FilterBar` 展開高度 |
| [#130](https://github.com/guan4tou2/REDLOG/issues/130) | Closed · `invalid` | 誤報關閉：`TerminalView` `⌘=/⌘-/⌘0` 快捷鍵已於程式碼與 `shortcuts.ts` 實作 |
| [#131](https://github.com/guan4tou2/REDLOG/issues/131) | Open · `area:capture` `type:decision` | 評估 `managed-http-proxy` 上游代理串接（配合 #3）與 `HttpDetail` 一鍵複製 Raw Request (`.req`) |
| [#132](https://github.com/guan4tou2/REDLOG/issues/132) | Open · `area:dx` `priority:P2` | 將 `renderer/src/env.d.ts` 改為從 `preload` 自動推導型別 |
| [#133](https://github.com/guan4tou2/REDLOG/issues/133) | Open · `status:deferred` | 評估多操作員／多機 Evidence Bundle 合併檢視（依 P1 定位暫緩） |
| [#134](https://github.com/guan4tou2/REDLOG/issues/134) | Open · `area:capture` `priority:P1` `type:bug` | 補齊 `hooks/command-class.json` 高頻滲透 wrapper 與互動工具（`rlwrap`、`tmux`/`screen`、`sshpass`、`evil-winrm`、`msfconsole` 等） |
| [#135](https://github.com/guan4tou2/REDLOG/issues/135) | Open · `area:uiux` `priority:P2` | 降低首次安裝與設置摩擦（隔離瀏覽器優先、AI 來源首屏入口、離線/跳板機引導） |
| [#136](https://github.com/guan4tou2/REDLOG/issues/136) | Open · `area:uiux` `type:decision` | 對齊 Knowability 定位：儀表板去稽核化與 `FilterBar`／頁內 `Find` 邊界收斂 |
| [#137](https://github.com/guan4tou2/REDLOG/issues/137) | Open · `documentation` `area:dx` | 清理 `UIUX-STANDARD.md` 過時稽核註記並補強 `CLAUDE.md`／`AGENTS.md` 驗證與引用紀律 |
| [#138](https://github.com/guan4tou2/REDLOG/issues/138) | Open · `area:uiux` `type:decision` | 介面、設定與擷取架構簡化整合提案（S1–S5，對齊 §26 減法約束） |
| [#153](https://github.com/guan4tou2/REDLOG/issues/153) | Open · `area:uiux` `priority:P1` `type:bug` | 修正 Toast 被彈窗遮蔽（z-40）、xterm/dagre 首屏懶載入失效、⌘K 篩選競態、`HttpDetail` 巢狀按鈕與背景 `setInterval` 空轉 |
| [#154](https://github.com/guan4tou2/REDLOG/issues/154) | Open · `area:uiux` `priority:P2` `enhancement` | 收斂視覺設計系統漂移：語意狀態色、標題字級、三階圓角、單一 Hover/Focus 與密度變數 |

---

## 7. 擷取項目類型、設置架構與操作引導深度剖析（對應 #135）

核對 `src/core/capture-packs.ts`、`CaptureControlPage.tsx`、`ExternalCaptureGroup.tsx`、`AgentsPanel.tsx`、`BrowserPage.tsx`、`HooksPanel.tsx` 與 `CaptureHealth.tsx` 後，目前全系統共存在 **9 類擷取來源**，分散在 **4 種作用域**（`local` / `project` / `perProject` / `mixed`）與 **5 種控制範式** 中：

| 擷取類型 | 作用域 | 控制範式與設置位置 | 核心使用與認知摩擦 |
|---|---|---|---|
| **外部 Shell（Bash / Zsh / PowerShell）** | 本機 `local` | 改寫 Profile Hook + 重開分頁驗證 Nonce（`FirstRunView`、`HooksPanel`） | 規則模式（`auto`/`manual`）與工具分類在設定頁唯讀（#40），PowerShell 又無對應 CLI；`hooks/command-class.json` 缺 `rlwrap`/`tmux` 等高頻工具（#134）。 |
| **WSL 發行版** | 本機 / 跨環境 | 逐發行版接入（`FirstRunView`、`WslPanel`） | 設定頁出現重複入口（#40）；NAT 與停錄判斷問題（#36、#101）。 |
| **內建終端機（PTY + `.cast`）** | 專案自動 | 打開即錄，50 MB 上限（`TerminalView`） | Windows PowerShell/WSL 輸出 0B（#94）；與外部 Hook 雙軌維護成本高。 |
| **瀏覽器與 HTTP(S)（mitmproxy + CDP）** | 專案 `project` | 手動啟代理 + 隔離瀏覽器（`trustSpki`）或系統瀏覽器+OS CA + 外部 Chrome CDP（`BrowserPage`） | 單頁混雜三套機制；首次引導預設推改動 OS Root Store，把零污染隔離瀏覽器放後面；缺少 Upstream Proxy 串接（#131）。 |
| **AI 代理（Claude Code / Codex）** | 本機安裝 + 逐專案授權 `perProject` | 三段門檻：裝外掛 → 專案啟用 → 授權 `workPaths`（`AgentsPanel` ↔ `PluginsPanel`） | 安裝在 `AgentsPanel`，更新/停用/移除跳去 `PluginsPanel`；首屏 `FirstRunView` 無入口。 |
| **主機監控套件（`hostMonitors`）** | 三層（外掛 → 專案 Pack → 成員） | `pack-host-monitors` + `packs.hostMonitors` + `packMembers.*`（`CaptureControlPage`） | 三層開關過深；將高價值的 `fileWatcher` 與高噪音的 `processMonitor`（500ms）/ `connectionMonitor`（2s）綁在同一套件。 |
| **Windows 輸出套件（`windowsOutput`）** | 同上三層 | `pack-windows-output` + `packs.windowsOutput` | 將 PowerShell 輸出包裝成「外掛套件」，不符合使用者在「指令與終端」尋找的心智模型。 |
| **外部手動來源（pcap / C2 tailers）** | 本機 `local` | 無開關，外部手動執行 `sudo`/CLI + 15s 心跳偵測（`ExternalCaptureGroup`） | 與專案級 Pack 開關、截圖設定擠在同一個 `CaptureControlPage`，混雜三種範式與兩種作用域。 |
| **截圖（熱鍵 `⌘⇧2` / 隨指令 / 週期）** | 專案 `project` | 熱鍵即拍 + 選用差異/隨指令觸發（標題列 + `CaptureControlPage` 最底） | 高頻報告素材卻藏在「其他擷取來源」最底部。 |

### 參考標竿專案的可落地改善模式（HTTP Toolkit / Proxyman / Caido / Atuin / tmux-logging / RedEye / SysReptor）

1. **HTTP Toolkit / Proxyman（零污染一鍵啟動 + 情境修復）**：首次引導應以「啟動預配置隔離瀏覽器（免裝 OS CA）」作為首選零摩擦路徑；需要手動權限（macOS Screen Recording、自訂瀏覽器 CA）時提供互動式檢查表與單鍵修復/撤銷。
2. **任務導向（Task-oriented）重組擷取類型**：隱藏「bundled plugin / pack / member」的內部實作邊界，依工作面收斂為「核心工作面（終端機 + Web 隔離瀏覽器 + 截圖）」→「AI 協作面（單頁閉環）」→「進階環境觀測（檔案監控獨立於高噪音輪詢；pcap/C2 明確標示為本機手動來源）」。
3. **Caido（HTTPQL 預設集 + Scope 匯入）**：於 `FilterBar` / `HttpHistoryPanel` 提供可快速切換的過濾預設（排除靜態檔、僅看 4xx/5xx、僅看有輸出指令）；支援匯入 Burp / Caido Scope JSON。
4. **Atuin + `tmux-logging`（終端機一級體驗）**：Hook 擷取 `$TMUX_PANE` 取代 `zsh <PID>`；驗證與 Atuin Hook 共存；於 `redlog-cli.js` 補齊 `redlog mark` / `redlog search` 免切視窗操作。
5. **RedEye + SysReptor / Obsidian（事後覆盤與剪貼簿交接）**：提升既有 `CausalGraph` 可發現性、修正 `SessionReplayPlayer` 字型（對齊 `JetBrains Mono` 13px）與節點跳轉，並全視圖貫通 Copy-as-Markdown 證據片段（#128）。

---

## 8. 過時內容清理清單（對應 #137）

- **應歸檔至 `docs/archive/`**：`docs/design-project-sync.md`（停在 `2026-09-09`，內含多項已刪除 IPC 與已完成清單）。
- **需修正過時段落**：`docs/UIUX-STANDARD.md`（2026-09-07 舊註記）、`docs/PRODUCT-POSITIONING.md`（仍寫 `18 timeline lanes, 8-tab / 34-group Settings`）、`docs/USER-GUIDE.md`（大部分停在 `v0.18.0`）、`docs/ARCHITECTURE.md`（責任敘述停在 `2026-10-30`）。
- **需標註 `Superseded` 收斂**：`specs/` 27 份 Draft 中已被 `062` / `064` 吸收的早期規格（`048`、`049`、`051`、`054`、`057`、`058`、`059`、`060`）。
- **工作區清理**：`main/prototypes/` 5 個未追蹤原型目錄、`scripts/architecture-allowlist.json` 長期停用的 `operators.ts` / `raw-store.ts` 預留函式，以及上層已合併的舊 worktree。
