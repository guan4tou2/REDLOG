# System Design Review & Consolidation Blueprint

> **狀態**：record（單日架構檢視與整合藍圖；不取代 `docs/ARCHITECTURE.md` 與 `docs/UIUX-STANDARD.md` 單一權威規範）  
> **日期**：2026-12-23  
> **依據**：以 `main` 實際程式碼盤點（約 99.6k 行 TS/TSX、`src/core/` 154 檔、`plugins/`、`optional-plugins/`、`src/core/kinds/registry.ts`、`docs/CURRENT-STATUS.md`）  
> **關聯 Issue**：`#14`, `#15`, `#17`, `#19`, `#22`, `#23`, `#25`, `#132`, `#135`, `#153`, `#154`, `#163`, `#175`, `#176`, `#177`, `#179`

---

## 1. 現況診斷

### 保留不變的核心強項
1. **證據模型與定位**：不可變原件 + 雜湊鏈 + 交付端遮蔽（`sanitized_events` / `system:delivery_mark`）；核心價值聚焦 **Knowability（找回證據並交付寫報告）**，刻意不做漏洞判讀與自動生成報告。
2. **安全邊界**：Spec 027 移除進程內任意第三方 JS 執行，改採宣告式插件 + 明確 Trust 授權，維持本機優先與離線可用。
3. **工程守衛**：`verify:architecture`、`verify:specs`、`verify:i18n`、設計規則與打包資源驗證均已建置。

### 4 個結構性瓶頸（實測數據）
1. **橫向擴張、縱向未收斂**：
   - `src/core/` 根目錄扁平堆了 **154 個檔案**（光是 `export-*` / `bundle-*` / `delivery/` 就散落約 40 檔，`content` / `body` / `cast` 散落 9+ 檔）。
   - `src/main/index.ts` 達 **2,200 行**（含 50+ 條 inline `ipcMain.handle`）。
   - `src/renderer/src/components/Timeline.tsx` 達 **3,195 行、143 個 React Hooks**（已造成 3 次只在 esbuild 打包後才出現的 TDZ 崩潰）。
   - `src/renderer/src/env.d.ts`（748 行）與 `src/preload/index.ts`（27.7 KB）手動鏡像維護。
2. **狀態與程序耦合過緊**：
   - Electron Main 同時承擔 UI 視窗、同步 SQLite（`better-sqlite3`）、HTTP API Server（1,199 行）、Proxy 與 AI Tailer（1,605 行），直接導致 `#19` / `#23` 主執行緒阻塞，且關視窗會中斷擷取、無法原生跑在無頭 Kali / VPS / Exegol。
   - 模組層級可變單例散落（需靠 `scripts/module-state-allowlist.json` 防呆）。
   - `events`（chained）與 `events_logged`（30 天過期）雙表迫使所有查詢、聚合與匯出手動合併（`event-queries.ts` 1,420 行）。
3. **擷取來源與插件入口分散**：
   - `hooks-manager.ts`（1,456 行）、`tailer-host.ts`（1,605 行）、`terminal-manager.ts`（926 行）、`managed-http-proxy.ts`、`capture-health.ts`（876 行）各自維護生命週期與健康檢查。
   - 底層 4 Band / 17 Lane 與多處獨立設定頁直接攤給使用者，造成 Day-0 摩擦與認知負擔。
4. **實機驗收落後於功能產出**：
   - `docs/CURRENT-STATUS.md` 記錄 `v0.20.0-rc.1`～`rc.3` 大量改動僅經單元測試，尚未完成 macOS / Windows / Linux 真機與安裝版走查。

---

## 2. 系統架構重構路線（`#179`，採 Strangler Fig 漸進演進）

### Phase 1（v0.20–v0.21，低風險最高報酬）
1. **拆離 `Timeline.tsx` 狀態至純 TS External Store**：
   - 使用 `useSyncExternalStore` / 輕量純 TS store 接管 viewport、selection、folding、live buffer。
   - `Timeline.tsx` 收斂為純視圖與虛擬清單（目標 < 500 行），結構性消除 hook 順序 TDZ 風險，並補純 TS 單元測試。
2. **單一來源 Typed RPC + 瘦身 `src/main/index.ts`（整合 `#132`）**：
   - 將 `src/main/index.ts` 剩餘 50+ 條 inline IPC 收斂至 `src/main/ipc/*`。
   - 建立單一來源 Typed RPC contract，由 preload 自動推導 renderer 型別、刪除手寫 `env.d.ts`。
   - 將 `expectProjectId` 過時攔截、錯誤碼標準化與取消訊號下沉為 RPC Middleware。
3. **收斂重複前端查詢 Hook**：
   - 將 `useLivePagedQuery`、`useTimelinePages`、`useTimelineLive`、`useRevalidateOnFocus` 收斂為統一 `LiveQueryClient`（切換專案自動清空快取與退訂）。

### Phase 2（v0.22–v0.25，結構邊界與平台化）
1. **引入 `ProjectSession` DI 容器**：
   - 單一專案實例封裝 `db`、`ingest`、`queries`、`capture`、`delivery`，以「建新實例 → 原子切換 → `old.dispose()`」取代散落全域單例，逐步清空 `module-state-allowlist.json`。
2. **統一 `CaptureAdapter` + `CaptureSupervisor` 介面**：
   ```ts
   interface CaptureAdapter {
     id: string
     detect(): Promise<DetectResult>            // 供環境雷達
     setupPlan?(): Promise<HostChangeDiff[]>    // 供安全自動設置 Diff 預覽
     start(sink: IngestSink): Promise<void>
     pause(): Promise<void>
     verify?(nonce: string): Promise<boolean>   // 供自我重載 Nonce 驗收
     health(): SourceHealth
     stop(): Promise<void>
   }
   ```
   - 所有來源（Shell Hook、PTY、HTTP Proxy、AI Tailer、SSH/Docker Relay、插件腳本）共用同一狀態機（`unconfigured → ready → running → degraded → paused → stopped`）。
3. **`src/core/` 領域目錄收斂（6 個 Bounded Contexts）**：
   - 逐步整理為 `capture/`、`storage/`、`content/`、`delivery/`、`plugins/`、`policy/`，特別是將散落的 `export-*` / `bundle-*` 統一收進 `delivery/`，對外只留 `planExport()`、`executeExport()`、`verifyBundle()`。

### Phase 3（v1.0 / v2.0 演進）
1. **單一事件表 + 獨立雜湊帳本 + FTS5**：
   - `events(tier: 'chained' | 'logged')` + `chain_ledger(event_id, seq, prev_hash, hash, sig)` + 增量投影表（`proj_activities`、`proj_targets`、`proj_http_summary`、`events_fts`）+ `PRAGMA user_version` 順序 Migration Runner。
2. **獨立 Headless Daemon（`redlogd`）**：
   - 將擷取、SQLite 與 Local API 移出 Electron Main；GUI / CLI / MCP 透過統一 Typed RPC 連線，實現 GUI 重開不掉資料並原生支援無頭 Kali / VPS / Exegol。

---

## 3. 插件生態規劃（`#17`, `#176`, `#177`）

### 3.1 滲透插件 4 分層（對齊既有 `plugins/` 與 `optional-plugins/`）
| 分層 | 權限等級 | 現有對應 | 規劃補齊 | 啟用策略 |
|---|---|---|---|---|
| **1. Core Packs** | 🟢 純宣告式（無執行權） | `starter-pack`、`builtin-tools` | 擴充 `pentest-tools-pack`（`impacket`/`nxc`/`evil-winrm`/`rlwrap`/`chisel`/`ligolo`/`sshuttle`） | 預設啟用 |
| **2. Domain Packs** | 🟢 純宣告式 | `pack-windows-output` | 新增 `ad-loot-pack`（NTLMv2/Kerberoast/DCSync/BloodHound）、`scan-artifact-parsers`（Nmap XML/ffuf/nuclei 純事實摘要） | 依環境雷達或專案類型建議 |
| **3. Bridge & Relay** | 🟡 宣告式 + 腳本（需 Diff & Trust） | `pack-host-monitors`、`pcap-capture` | 新增 `burp-caido-bridge`（Scope JSON 匯入 + Upstream 串接）、`remote-container-relay`（`ssh -R 6660` / Exegol / Docker） | 偵測到對應工具時推薦 |
| **4. Privileged Tailers** | 🔴 專案明確 Opt-in | `optional-plugins/claude-code`、`codex`、`c2-tailers` | 官方簽署、獨立更新 | 預設關閉，手動授權 |

### 3.2 AI Agent 3 類插件模式
Core（`tailer-host` / `Ingest` / `TranscriptView`）只維護一套正規化事件與隱私邊界，各家 Agent 透過 3 類插件接入：
1. **通用協定橋接插件（🟡）**：`ai-hook-bridge`（Observer-Only 非阻塞注入 `REDLOG_CAUSE_ID`）與 `ai-mcp-bridge`，覆蓋 Cursor、Windsurf、Claude Desktop 等所有支援 Hook/MCP 的 Agent。
2. **宣告式 Transcript Profile 插件（🟢 純 JSON，無 JS）**：透過 manifest `sourcePath` + JSONPath 欄位對應（`role`/`content`/`thinking`/`tool_name`/`parent_id`），免寫程式即可支援 Gemini CLI、Aider、Cline/Roo 等。
3. **官方特化 Adapter 插件（🔴 官方簽署）**：保留給格式複雜的主流 Agent（`claude-code`、`codex`），支援獨立發版更新，CLI 改 log 格式時免重打包主程式。

### 3.3 官方插件安全更新（Trust Diff Gate）
- 不開無管控開放市集；採官方簽署 manifest index（離線模式安靜跳過不報錯）。
- 下載前驗證 **SHA-256** 與 **`redlogApi` 相容版本**，更新前保留上一版快照供一鍵 Rollback。
- **Trust Diff Gate**：純宣告式規則變更可一鍵更新；若涉及 `terminalProfiles`、非手動 `capture` 腳本或 🔴 `tailers` 變更，必須標示權限差異並重新要求 Trust 確認。

---

## 4. AI Agent 紀錄設計、零侵入原則與 UI/UX（`#14`, `#15`, `#176`）

### 4.1 零侵入與零額外 Token 防線
- **被動側錄（預設層）**：0 Token、0 延遲、0 侵入。
- **主動 Hook（`PreToolUse` / `PostToolUse`）**：預設純 **Observer-Only 非阻塞**（<10ms 輕量環境變數 `REDLOG_CAUSE_ID` 注入，避免重蹈 `#25` 延遲問題，且**預設絕不阻擋 Agent 執行**以免浪費重試 Token）。Scope 越界預設只在 RedLog HUD 警示；硬阻擋護欄為明確 Opt-in。
- **本機唯讀 MCP Server（`#176`）**：**預設關閉（Opt-in）**；啟用時限縮 3–4 個精簡 schema（~300–400 tokens：`query_events`、`get_target_summary`、`get_http_flow`、`list_loot_redacted`），回應強制摘要優先 + 分頁截斷 + `content_ref`，絕不主動注入對話。

### 4.2 隱私與交付邊界（`#14` 決策）
- 專案目錄綁定：必須「本機安裝 + 專案啟用 + `cwd` 白名單」三者成立才擷取。
- **`emitThinking` 與 Sidecar 決策（採選項 1）**：raw sidecar 維持逐字原文保存（不破壞雜湊鏈完整性），但嚴格定位為**本機查證庫（ACL 保護、預設永不隨 Bundle/HAR 匯出）**；僅在操作員完成「兩段式原始側錄匯出審核（遮蔽預覽 + 明確核准）」時才交付。

### 4.3 `TranscriptView.tsx` AI 閱讀體驗升級（`#15`）
針對現況 `TranscriptView.tsx:260-340` 的斷層進行改善：
1. **`thinking` 獨立折疊**：從 `agent-turn` 拆出，改為預設折疊的灰階次要條目（顯示字數/耗時，按需展開）。
2. **工具輸入語意格式化**：Shell/Bash 顯示 `$ <command>` + cwd + exit code（JSON 參數折疊）；Read/Edit/Write 顯示動作與路徑；長輸出沿用 `EventContentReader` 有界展開。
3. **回合分組與 Subagent 樹**：同一回合按「Prompt →（折疊 Thinking）→ 工具呼叫與輸出 → Subagent 折疊分支 → AI 總結」呈現。
4. **三態來源徽章**：明確區分 `👤 Operator`、`🤖 AI Executed (Verified)`（透過 `REDLOG_CAUSE_ID` 關聯到獨立 Shell/HTTP 事件，可跳轉）與 `🤖 AI Reported Only`（無獨立觀測證據）。
5. **快速閱讀模式切換**：「標準對話（預設隱藏 Thinking）」/「只看指令與輸出（寫報告模式）」/「完整取證」。

---

## 5. 截取項目 3 層設定矩陣（對應 `src/core/kinds/registry.ts` 4 Band / 17 Lane）

在 UI 設定面收斂為 3 層，不把 17 個技術 Lane 直接攤給使用者：

| 層級 | 截取項目 | 對應 Lane | 保留層級 | 預設 |
|---|---|---|---|---|
| **Tier 1 核心必開** | 終端機指令與輸出（含 `$TMUX_PANE`）、HTTP/HTTPS 流量（過濾 loopback/背景噪音 `#38`）、手動截圖與剪貼簿貼圖、操作員標記與清理紀錄 | `shell`, `http_navigation`, `screenshot`, `marker`, `cleanup` | `chained`（HTTP 為 `logged`，標記時上鏈） | **ON** |
| **Tier 2 情境按需** | 掃描與工具產物純事實摘要、通道/跳板存活區間、憑證/戰利品訊號（交付預設自動 Redact）、AI 輔助對話（結構化事件） | `scanner`, `file_transfer`, `pivot`, `loot`, `credential_use`, `agent` | `chained` / `derived` | 按需一鍵開關 |
| **Tier 3 進階 / 高雜訊** | DNS 查詢與瀏覽器 Console（`#39`）、本機程序監控（`pack-host-monitors`）、PCAP 封包側錄與 C2 Check-in | `dns`, `browser`, `process`, `c2_checkin` | `logged`（30 天自動清理） / 附件 | **OFF** |

**跨層共通防線**：Scope 優先防誤錄、統一 `CaptureAdapter` Pause 語意（區分主動暫停 vs 異常缺口）、證據原件與交付遮罩分離。

---

## 6. Day-0 智慧引導與按需微教學（`#135`, `#175`, `#177`）

### Day-0 流程（目標：90 秒內看到第一筆真實證據）
1. **極簡建專案（15 秒）**：僅填專案名稱 + 選填 Burp/Caido Scope JSON 匯入或貼上目標清單。
2. **環境雷達自動偵測（5 秒，純唯讀）**：偵測 OS 權限（macOS Screen Recording）、Shell、`tmux`、Port `8080/8081`（Burp/Caido 衝突偵測）、Docker/Exegol、常用滲透 CLI、AI Agent 目錄 → 分為「已就緒 / 一鍵可設 / 選配」三組卡片。
3. **安全自動設置（30 秒）**：顯示精準本機變更 Diff 預覽 → 登記至集中式 `Host Changes`（支援一鍵完整還原 / 乾淨卸載）→ 提供**自我重載 + Nonce 單行驗證指令**（不必重開終端機即可回傳綠燈）。
4. **3 步互動式教學 Checklist**：由真實事件自動打勾（① 跑一條指令 → ② 抓一筆流量或匯入 Scope → ③ 標記證據複製 Markdown），隨時可跳過或重開。

### 情境式按需微教學（Just-in-Time）
- 首次進入 `tmux` → 提示加入狀態列錄製指示。
- 首次 `ssh` / `docker exec` → 提示遠端不自動回傳，一鍵複製 `ssh -R 6660` Relay 指令。
- 開啟 HTTP 擷取且 `8080` 被佔用 → 自動引導「Burp/Caido Upstream → RedLog」拓撲。

---

## 7. 執行順序與跨平台門檻

1. **立即收尾**：清完現有開放 PR（`#164–#173`）→ 關閉已落地 Issue → 切 `v0.20.0-rc.4` 並跑完 3 平台真機煙霧驗收（`#22`, `#111`, `#163`）。
2. **第一批實作**：`#175`（Day-0 摩擦）→ `#179` Phase 1（`Timeline.tsx` 狀態抽離 + `#132` Typed RPC + `main/index.ts` IPC 收斂 + `LiveQueryClient`）→ `#14` / `#15`（AI 隱私邊界 + 零侵入關聯 + `TranscriptView` UI/UX）。
3. **第二批實作**：`#179` Phase 2（`ProjectSession` DI + `CaptureAdapter` / `CaptureSupervisor` + `src/core/delivery/` 收斂）→ `#176`（滲透工具與環境整合 + 選配唯讀 MCP）→ `#177`（插件 4 分層 + AI 3 類插件 + 環境雷達 + 3 層截取矩陣 + Trust Diff Gate 更新）。
4. **第三批評估（v1.0 / v2.0）**：`#179` Phase 3（單事件表 + `chain_ledger` + FTS5；`redlogd` Headless Daemon）。
5. **跨平台原則**：所有無法在 macOS 原生實作或驗證的項目（Windows ACL / PowerShell / WSL / Linux Wayland 等），一律明確記錄到 `#163` 或開立 `status:needs-native-test` Issue，不得靜默跳過。
