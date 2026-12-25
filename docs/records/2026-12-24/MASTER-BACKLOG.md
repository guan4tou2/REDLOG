# REDLOG Master Execution Backlog

> **狀態**：record（全專案需求與架構待辦總清單；不取代 `docs/WORK-PLAN.md`、`docs/ARCHITECTURE.md`、`docs/UIUX-STANDARD.md` 單一權威規範）  
> **日期**：2026-12-24  
> **執行策略**：由 Claude Code（`t16h`，可使用 Opus subagents 平行推進獨立 worktree）依 Tier 0 → Tier 4 順序逐項以小步、CI 全綠的 PR 實作並合併。  
> **跨平台原則**：所有無法在 macOS 上原生編譯或驗證的項目（Windows 11 / WSL / PowerShell / Linux X11 & Wayland），一律補記於 `#163` 或對應的 `status:needs-native-test` Issue，絕不靜默跳過。

---

## Tier 0：收尾與清債（立即完成）

- [ ] **T0.1** 完成 `#179` Phase 1 收尾：合併 `#202`、`#203`，抽離 `Timeline.tsx` 剩餘 live buffer 與大段 JSX（目標 < 500 行），收斂重複查詢 Hook 至統一 `LiveQueryClient`。
- [ ] **T0.2** 關閉已全部落地完成的 Issue：`#132`（`#167`）、`#154`（`#155`+`#164`）、`#175`（`#181`/`#185`/`#186`/`#193`）。
- [ ] **T0.3** 處理開放 PR `#183`（rebase 合併或若已過時則關閉），並透過 worktree PR 將 `docs/records/2026-12-24/MASTER-BACKLOG.md` 納入版控。
- [ ] **T0.4** 清理本地已合併的舊 worktrees（`/Users/guantou/Desktop/REDLOG/main/.claude/worktrees/*` 與 `/Users/guantou/Desktop/REDLOG/ui-design-polish`），並安全將 `/Users/guantou/Desktop/REDLOG/main` 同步至最新 `origin/main`（不在 `main` 直接 commit）。
- [ ] **T0.5 文件統一與過時／廢棄項目清理（嚴守 `docs/README.md` 放置規則與連結完整性）**：
  - **更新 `docs/ARCHITECTURE.md`**（停在 2026-11）：反映 `#197`（`main/index.ts` 已無 inline IPC）、`#167`（單一 Bridge Contract）、`#198–#227`（`Timeline` 狀態抽離）、`#243–#253`（Tunnel 區間取代 Pivot）、`#244–#251`（鏈上 Scope 版本）、`#255–#267`（封存/備份/Worker 完整性檢查）與 `#262`/`#264`（Burp/Caido 整合）。
  - **更新 `docs/CURRENT-STATUS.md` 與 `docs/WORK-PLAN.md`**（停在 2026-12-13）：同步已合併之 `#141–#269+` 狀態，將已完成之專案備份/還原、斷電檢查、唯讀封存、`077 T055` 舊清洗退場、`077 Phase 10` Scope 版本、Day-0 `#175`、工具整合 `#176` 移出「待做」清單，消除與實作的落差。
  - **歸檔過時設計檔（`git mv` 至 `docs/archive/` 並於檔頭補 `superseded-by` 與修正所有相對連結）**：
    - `docs/design/UIUX-STITCH-DESIGN.md`（2026-11-06 Draft）→ `docs/archive/`（`superseded-by: ../UIUX-STANDARD.md`）
    - `docs/design/UIUX-FORENSIC-EDITORIAL.md`（舊 Spec 062 前矩陣）→ `docs/archive/`（`superseded-by: ../UIUX-STANDARD.md`）
    - 核對 `docs/design/DESIGN-PRINCIPLES.md`（清掉已被取代的 §1 重複段落，與 `DESIGN-core-and-capture.md` 對齊）與 `docs/design/DESIGN-project-runtime.md`（移除過時 §4 快照）。
  - **統一工程與設計規範**：同步 `docs/UIUX-STANDARD.md`、`DESIGN.md`（確認 `test/design-md.test.ts` 全綠）、`docs/README.md`、`docs/records/README.md`；保留 `docs/RELEASE-v*.md`（CI release body 依賴）與 `docs/records/` 歷史快照不破壞。
  - **全面翻新 `README.md`、`docs/USER-GUIDE.md` 與 `docs/plugin-development.md`**：
    - `README.md` 與 `docs/USER-GUIDE.md` 補齊 `#175` Day-0、`#176`（Burp/Caido、tmux、容器錄製、AD Loot、Nmap/ffuf/nuclei）、`#255–#267`（封存/備份/斷電檢查）與 `#14`/`#15`（AI Transcript 與兩段式側錄匯出）。
    - `docs/plugin-development.md`（停在 2026-12-10）配合 `#177` 補齊 4 類滲透插件 manifest 範例、AI 3 類插件（宣告式 JSONL Profile / Hook-MCP-OTLP Bridge / 官方獨立更新 Adapter）與 Trust Diff Gate 升級契約。
  - **同步整理 GitHub Wiki（`REDLOG.wiki.git`，目前停在 2026-12-09 共 17 頁）**：以 `docs/` 為唯一真實來源，更新 `Home`、`FAQ`、`Agent-Integration`、`Plugin-Development`、`Deconfliction`、`SSH-and-Replay`、`VPS-Deployment`、`Hook-Privacy` 等頁面並移除過時敘述，其餘深層規格導回 repo `docs/`，並在 `docs/RELEASE_CHECKLIST.md` 加上 Wiki 同步核對項避免再次分叉。

---

## Tier 1：P0 / P1 效能止血與誠實擷取（最高優先）

- [ ] **T1.1 `#25`（P1）Shell Hook 熱路徑降至 <10ms**：
  - `preexec` / `precmd` 熱路徑改為零重型依賴之純本機非阻塞 spool 寫檔；App 未啟動時靜態檢測 pid/socket 檔秒跳過，消除每指令 173–229ms 延遲。
- [ ] **T1.2 `#109`（P1）未隔離瀏覽器設定檔誠實狀態**：
  - 不允許在無法實際擷取的設定檔上回報「啟動成功」；明確偵測、提示隔離設定檔或回報無法擷取原因。
- [ ] **T1.3 `#37` HUD 錄製指示燈閒置零 CPU/GPU 消耗**：
  - 移除或改寫造成閒置持續吃 GPU/CPU 的 CSS 無限動畫（尊重 `prefers-reduced-motion` 與視窗隱藏狀態）。
- [ ] **T1.4 `#19`（P0）& `#23` 主執行緒去阻塞（Read / Export Worker Pool）**：
  - 將大型專案開啟索引、5MB loot scan、70k HAR/Bundle 匯出與 Activity live catch-up 移入獨立 `worker_threads` 唯讀 SQLite 連線，避免卡死 Electron Main。
- [ ] **T1.5 `#4`（P0）來源缺口、容量與重送誠實契約**：
  - 統一來源異常停止、容量超限、漏記區間的記錄與 UI 呈現，不沉默吞掉缺口，也不在恢復後抹除歷史缺口。
- [ ] **T1.6 `#38` HTTP 預設背景雜訊過濾**：
  - 改善「隱藏非工作流量」預設規則，涵蓋常見瀏覽器背景雜訊（telemetry / OCSP / 靜態更新檢查），避免 70% 背景洗版。
- [ ] **T1.7 跨平台缺陷程式面修補 + 原生驗收登錄（`#36`, `#39`, `#97`, `#101`, `#102`, `#196`）**：
  - 在程式碼層面修補可跨平台重現/單測的邏輯（如 Windows DNS 失敗不當成「無 DNS」洗版 `#39`、WSL NAT 狀態文案 `#101`、HTTP 說明 `#97`、flaky test `#196`），並將所有需 Windows/WSL 原生驗證項逐條登錄至 `#163` / `#111`。

---

## Tier 2：AI Agent 體驗、交付完整性與資料保護三件套

- [ ] **T2.1 `#14` AI Sidecar 隱私邊界與兩段式匯出**：
  - 鎖定 raw sidecar 為本機查證庫（維持逐字原文、ACL 保護、預設永不隨 Bundle/HAR 匯出）；實作「兩段式原始側錄匯出審核（遮蔽預覽 + 明確核准）」。
- [ ] **T2.2 `#15` AI 零侵入關聯與 `TranscriptView.tsx` 全面升級**：
  - Observer-Only 非阻塞注入 `REDLOG_CAUSE_ID`（預設不攔截 Agent、0 額外 Token）。
  - `TranscriptView.tsx`：獨立預設折疊的 `thinking` 灰階區塊、工具輸入依類型格式化（Bash 顯示 `$ <cmd>`、讀寫檔顯示路徑、長輸出走 `EventContentReader`）、回合折疊與 Subagent 樹、`👤 Operator` / `🤖 Verified` / `🤖 Reported Only` 三態徽章、寫報告快速閱讀模式切換（標準 / 只看指令與輸出 / 完整取證）。
- [ ] **T2.3 資料保護三件套（對齊 `docs/WORK-PLAN.md` P0.1 / P0.2 / P1.2 & `Spec 073`）**：
  - **完整專案備份與異地還原**：包含 `timeline.db` + 附件 + 設定，還原至新位置前驗證雜湊完整性與磁碟空間，不覆蓋現有專案。
  - **異常中斷完整性檢查與修復（`073 FR-033`）**：開啟專案時偵測斷電/強殺殘留損壞並提供安全修復流程。
  - **唯讀封存 / 取消封存（`073 US6, FR-031–032`）**：已關閉專案可標記封存，封存後底層強制拒絕一切寫入、設定變更與自動清理（非僅隱藏按鈕）。
- [ ] **T2.4 交付與 Scope 演進（對齊 `Spec 077`）**：
  - 完成 `077 Phase 3/4`（Bundle v5 + TS/Python 雙驗證器向量一致）與 `T055`（舊手動遮蔽遷入新機制）。
  - 完成 `077 Phase 10`（Scope 版本歷史：還原事件發生當下的授權狀態，並在交付 manifest 標明採用版本）。

---

## Tier 3：Phase 2 平台化、滲透工具整合與插件生態

- [ ] **T3.1 `#179` Phase 2 核心結構重構**：
  - 引入 **`ProjectSession` DI 容器**（原子切換 + `dispose()`），逐步清空 `scripts/module-state-allowlist.json`。
  - 建立統一 **`CaptureAdapter` + `CaptureSupervisor`** 介面與狀態機（`detect` / `setupPlan` / `start` / `pause` / `verify` / `health` / `stop`）。
  - 收斂 `src/core/` 154 檔為 **6 個 Bounded Contexts**（`capture/`、`storage/`、`content/`、`delivery/`、`plugins/`、`policy/`），將散落的 `export-*`/`bundle-*` 統一收進 `delivery/`。
- [ ] **T3.2 `#176` 滲透工程師工具與作戰環境整合**：
  - `$TMUX_PANE` 歸屬與可選 `tmux` status-right 錄製提示。
  - `ssh -R 6660` 跳板機與 Exegol / Docker 容器轉送範本與連線健康檢查。
  - Burp / Caido Upstream Proxy → RedLog 串接拓撲與一鍵檢測。
  - AD / NTLM / Kerberos / BloodHound 戰利品與遮蔽規則；Nmap XML / ffuf JSON / nuclei JSONL **純事實摘要**；Active Tunnel（`chisel`/`ligolo`/`sshuttle`/`ssh -D`）存活區間標記。
  - **本機唯讀 MCP Server（預設關閉 Opt-in）**：限縮 3–4 個精簡 schema（~300–400 tokens：`query_events`、`get_target_summary`、`get_http_flow`、`list_loot_redacted`），強制摘要優先、分頁與截斷 `content_ref`。
- [ ] **T3.3 `#177` & `#17` 宣告式插件生態、智慧引導與安全更新**：
  - **滲透插件 4 分層**：Core Packs（`pentest-tools-pack`）、Domain Packs（`ad-loot-pack`、`scan-artifact-parsers`）、Bridge & Relay（`burp-caido-bridge`、`remote-container-relay`）、Privileged Tailers（`claude-code`、`codex`、`c2-tailers`）。
  - **AI Agent 3 類插件模式**：通用 Hook/MCP 橋接插件（🟡）、**本機 OTLP/HTTP Receiver 插件（`ai-otel-bridge`，`/v1/traces`，接 Claude Code 原生 OTel 與其他 OTel Agent，預設關閉不佔額外設定頁）**、宣告式 JSONL Transcript Profile 插件（🟢 純 JSON 無 JS）、官方獨立更新 Adapter 插件（🔴）。
  - **三階段智慧引導 + 按需微教學**：環境雷達唯讀自動偵測 → Diff 預覽安全自動設置（登記 `Host Changes`）→ 3 步真實事件綠燈互動教學 Checklist + 情境式按需微教學（首次 `tmux` / `ssh` / `8080` 衝突）。
  - **截取項目 3 層設定矩陣**：在 UI 收斂 17 個 Lane 為 Tier 1 核心必開 / Tier 2 情境按需 / Tier 3 進階高雜訊。
  - **官方插件安全更新（Trust Diff Gate）**：SHA-256 + `redlogApi` 校驗、離線安靜跳過、一鍵 Rollback；涉及 `terminalProfiles`/`capture`/`tailers` 變更必須顯示權限 Diff 並重新要求 Trust 確認。
- [ ] **T3.4 零膨脹交付增強（不新增頂層頁面與設定頁，直接掛在既有匯出與 `TranscriptView` 入口）**：
  - **一鍵 De-confliction 藍隊對帳匯出**：在既有 ExportMenu / FilterBar 支援依「目標 IP/網域 + 時間區間」輸出乾淨去敏對帳表（UTC 時間、來源 IP、操作員、指令/工具、URL；支援 CSV / Ghostwriter Activity Log JSON）。
  - **AI Session 乾淨匯出**：在 `TranscriptView` 支援一鍵將單一 AI Session 匯出為乾淨 Markdown 或獨立可讀 HTML（沿用目前閱讀模式：標準對話不含 Thinking / 只看指令與輸出）。這是 AI 原始側錄離開本機，必須走 T2.1 的遮蔽預覽 + 明確核准流程（2026-12-25 裁定），不另開捷徑。
- [ ] **T3.5 前端唯讀滲透體驗與互動拋光（零設定負擔、不新增頂層導覽列）**：
  - **反白文字即時解碼氣泡**：在 `HttpDetail` 與 `EventContentReader` 反白 `Base64` / `URL-encoded` / `JWT` / `Hex` 時顯示輕量唯讀解碼預覽（絕不修改原始證據）。
  - **兩筆 HTTP Flow 並排 Diff**：在 `HttpHistoryPanel` 選取兩筆請求（如 User A vs User B 驗 IDOR）並排檢視 Request/Response 差異，支援複製為 Markdown 片段。
  - **輕量階段標籤（選填）**：手動打 Marker 或標記證據時提供極簡可選標籤（`Recon` / `Initial` / `PrivEsc` / `Lateral` / `Cleanup`），不做 AI 猜測。
  - **跨視圖導覽歷史（`⌘[` / `⌘]`）**：在 `TranscriptView`、`Timeline`、`HttpHistoryPanel`、`TargetView` 間跳轉支援返回／前進焦點堆疊。
  - **證據釘選籃（Pinned Basket）+ 全視圖鍵盤一致化 + 統一虛擬化**：任意視圖可釘選關鍵證據並一鍵按時序複製 Markdown 敘事；統一 `j`/`k`/`Enter`/`c`/`m`/`/`/`Esc` 鍵盤導覽；確保 `Timeline`/`TranscriptView`/`HttpHistoryPanel` 全面虛擬化與 250–500ms 高速事件微批次刷新，並強化漸進揭露空狀態。

---

## Tier 4：Phase 3 長期架構演進（`#179` Phase 3，保持向後相容遷移）

- [ ] **T4.1 單一事件表 + 獨立雜湊帳本 + FTS5 投影**：
  - 將 `events` + `events_logged` 合併為單一 `events(tier)` + `chain_ledger`，加入 SQLite FTS5、增量衍生投影表與 `PRAGMA user_version` 順序 Migration Runner（含舊專案無痛遷移與回滾保護）。
- [ ] **T4.2 獨立 Headless Daemon（`redlogd`）**：
  - 將擷取、SQLite 與 Local API 抽離 Electron Main 成為獨立 `redlogd`，Electron GUI / CLI / MCP 透過統一 Typed RPC 連線，實現 GUI 重開不掉資料並原生支援無頭 Kali / VPS / Exegol。

---

## 跨平台原生驗收清單（無法在 macOS 上完成者）

- 集中追蹤於 **`#1`、`#12`、`#22`、`#28`、`#111`、`#163`、`#196`**。
- 每個 Tier 合併完成後，需將所有涉及 Windows 11、WSL、PowerShell、Linux（X11 & Wayland）安裝包與原生權限的驗證項目同步更新到 `#163`，供發版前實機驗收。
