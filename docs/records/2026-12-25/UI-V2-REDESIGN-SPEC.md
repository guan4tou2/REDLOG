# RedLog UI v2 Redesign Spec (3-Core-Pillar Unconstrained Layout)

> **狀態**：record（UI v2 設計藍圖；實作時須同步更新 `docs/UIUX-STANDARD.md`、`DESIGN.md` 與對應版面 E2E 測試）  
> **日期**：2026-12-25  
> **設計核心**：打破早期 9 頁側邊欄框架，圍繞三大核心紀錄項目——**指令（Shell）**、**瀏覽器（HTTP & 截圖）**、**AI（Agent 對話與工具執行）**，收斂為「**1 條頂部狀態列 ＋ 3 個任務視圖 ＋ 1 個通用右側 Inspector**」，做到資訊零過載、100% 保留所有既有功能。

---

## 1. 三大核心紀錄項目（First-Class Citizens）

整個介面的篩選、狀態燈與卡片階層都直接圍繞滲透測試最重要的三類紀錄：
1. **指令（Shell）**：外部終端機 Hook（`<10ms`）、`$TMUX_PANE`、容器錄製、內建終端機抽屜、指令＋真實輸出。
2. **瀏覽器（Browser / HTTP & 截圖）**：隔離瀏覽器、Burp/Caido Upstream 流量、手動與剪貼簿截圖（與前後請求自然相鄰）。
3. **AI（Agent）**：完整記錄 **使用者輸入（User Prompt）**、**思考過程（Thinking，預設折疊）**、**工具呼叫輸入與回傳輸出（Tool Call & Result，長輸出走 `EventContentReader` 有界展開）**、**AI 輸出回覆（Assistant Response）**、巢狀 Subagent，以及 `Verified` vs `AI Reported Only` 來源徽章。

> **重要保留邊界**：既有的 **`OverlayApp`（浮動 HUD）維持原設計不動，不重新設計**。其餘次要項目（DNS、本機程序、PCAP 等 Tier 3）預設靜音不進入主敘事流，僅在明確切換「完整取證」或對應目標頁中顯示。

---

## 2. 資訊架構（極簡雙層列：44px 主列 ＋ 34px 語境列 ＋ 全寬細線列表 ＋ 共用右側 Inspector）

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [專案 ▾]  Feed | Targets | Timeline   [ 🔍 搜尋 / ⌘K ]  ● 3核心 ▾ ⏸ 標記 匯出 ⚙ │
├────────────────────────────────────────────────────────────────────────────┤
│ 全部  指令  瀏覽器  AI  已釘選(2) · 複製MD          標準 | 僅指令 | 完整取證  │
├──────────────────────────────────────────┬─────────────────────────────────┤
│ 14:12:08  指令  $ nmap -sV 10.10.10.5    │ 右側 Inspector（預設收起；       │
│ ──────────────────────────────────────── │ 寬度 <960px 自動改為覆蓋滑出）   │
│ 14:14:22  AI    Claude · 檢查 /admin/... │ · EventContentReader / .cast    │
│ ──────────────────────────────────────── │ · AI 4段（輸入/思考/工具/回覆）  │
│ 14:14:24  瀏覽器 POST /v2/admin/export   │ · 查看前後脈絡（ActivityAround）│
└──────────────────────────────────────────┴─────────────────────────────────┘
```

---

## 3. 去「AI 介面感」與防資訊過載設計鐵律

1. **全寬細線列表（禁止 Box-in-Box 卡片湯）**：
   - 拿掉圓角浮動卡片與多層巢狀盒子，改為貼齊 `#121214` 畫布的 **1px 細線分隔全寬行**，選取時左側 2px 紅線標示；一次多看 2 倍資料。
   - **禁止徽章湯（Badge Soup）**：正常狀態一律用安靜的灰色等寬文字（`exit 0 · 2.4s · tmux:%2`）；**顏色只留給例外**（`exit 1` 琥珀、`Out of Scope` 紅、`Verified` 單一低調小綠勾文字）。
   - **銳利圓角與極簡文案**：收斂至 `4px / 6px` 圓角，移除底部懸浮 SaaS 膠囊（改為語境列內嵌操作），移除囉嗦解釋副標（2–6 字工具標籤，進階說明收進 `?` 或折疊）。
2. **預設極簡行（1–2 行精華）＋ 噪音靜音**：
   - 同網域靜態資源爆量自動折疊單行；瀏覽器背景雜訊（`#38`）、DNS/Process 與 AI `Thinking` 預設不進主流。
   - 右側 Inspector 預設收起；**視窗寬度 `< 960px`（半屏並排使用）時自動改為覆蓋式滑出（Overlay Drawer）**，絕不擠壓主清單。
3. **6 項桌面實戰高頻操作**：
   - **多選批次操作（`Shift+Click` / `Cmd+Click`）**：語境列切換為批次條（`已選 N 筆：釘選 / 標記不交付 / 複製 Markdown`）。
   - **右鍵選單（Context Menu）**：任意列按右鍵直接 `複製 Markdown` / `複製指令・.req・cURL` / `查看前後脈絡` / `釘選` / `標記不納入交付`。
   - **查看前後脈絡（`ActivityAround.tsx`）與前後事件快速切換**：從 Inspector 標題列直接點 **`‹` / `›`**（顯示 `N/M`）或按 **`↑`/`↓`（`k`/`j`）** 無縫切換目前列表的上一筆／下一筆事件（同步捲動列表高亮）；按 **`查看前後脈絡`** 則清篩選並定位該事件前後 2 分鐘完整上下文。
   - **即時流捲動鎖定（Tail Lock）**：向上回看歷史時鎖住捲軸不被新事件拉走，僅於頂部顯示安靜的 `↑ N 筆新事件`。
   - **全域 `⌘V` / `Ctrl+V` 貼圖 Undo**：非輸入框貼圖後提供 5 秒安靜 `Undo` 防止誤貼私人截圖。
   - **5 區均衡設定 Sheet（`⌘,` + 頂部搜尋列）**：`1. 專案與範圍` / `2. 網路與遮蔽` / `3. 擷取與終端機` / `4. 插件與 AI` / `5. 本機、HUD 與關於`。

---

## 4. 插件安全擴充模型（Schema 設定頁 ＋ 4 個受控 UI 擴充槽）

嚴守 Spec 027（零進程內任意 JS，插件不得修改頂部列、主視圖骨架、Scope/Pause 狀態或直寫 DB），透過 `plugin.json` 提供 4 個宣告式擴充槽，統一由 RedLog Core 以 `DESIGN.md` 元件渲染：
1. **設定表單槽（`contributes.settings`）**：宣告 JSON Schema（`string`/`path`/`boolean`/`enum`/`string[]`），自動於 `設定 → 3. 插件與規則 → 該插件「設定 ▾」` 渲染表單。
2. **Feed 卡片摘要槽（`contributes.eventTypes`）**：宣告自訂事件的標籤與 1–2 行精簡摘要欄位。
3. **右側 Inspector 區塊槽（`contributes.inspector`）**：於共用右側 Inspector 新增唯讀結構化區塊（表格／鍵值對，如 Nmap 純事實表）。
4. **複製／匯出格式槽（`contributes.copyFormats`）**：於 Inspector 或匯出頁提供純模板文字格式化選項。

---

## 5. 舊功能 100% 保留對照表（確認無一遺漏）

| 原有 9 頁 / 功能 | 新架構中的位置 | 體驗改善 |
|---|---|---|
| `DashboardView` + `CaptureHealth` | 頂部 **`[● 錄製中 ▾]` Popover** | 隨時一眼看 3 大核心來源綠燈／異常／Pause，不再需要切離閱讀頁 |
| `FirstRunView`（Day-0） | 空專案的 **`Feed` 中央 3 張環境偵測卡** | 偵測 Shell / Burp / Claude，收到第一筆事件無縫轉成 Feed |
| `RecordingWorkspace` + `SearchPanel` + `TranscriptView` | **`Feed` 主視圖**（含統一 Omnibar 與 `指令`/`瀏覽器`/`AI` 篩選晶片） | 搜尋、篩選、人類指令與 AI 對話合而為一，消除重複入口 |
| `ScreenshotsView` | 內嵌於 **`Feed`**（可切 `瀏覽器` 或 `截圖` 篩選）與 **`Targets → Facts`** | 截圖直接待在對應指令與 HTTP 旁邊，寫報告不用兩邊對時間 |
| `HttpHistoryPanel` | **`Targets → HTTP`** 表格 ＋ **`Feed`（`瀏覽器` 篩選）** | 按主機查流量更直覺，點選直接開共用右側 Inspector 與複製 `.req` |
| `TargetView` + 掃描檔（Nmap/ffuf/nuclei） | **`Targets` Master-Detail 雙欄**（3 子分頁：`Activity` / `HTTP` / `Facts & Loot`） | 專注單一目標查證與寫報告（移除藍隊 De-confliction 獨立分頁） |
| `Timeline` + Cast Replay | **`Timeline` 視圖**（4 Band 全貌、誠實缺口、Minimap、共用右側 Inspector） | 專注時間全貌與缺口查核，不再被迫扛日常閱讀 |
| `TerminalView`（內建終端機） | 底部可收合 **Terminal Drawer**（由頂部錄製氣泡或快捷鍵叫出） | 需要時隨時拉起，平時不佔側邊欄位置 |
| `ExportMenu` | 頂部 **`[匯出]` Sheet**（僅 2 分頁：`1. 寫報告 Markdown` / `2. 完整紀錄包 Bundle & HAR`） | **過濾集中在匯出端**：統一控管「僅匯出 In-Scope（依鏈上 Scope 版本）」、「排除私人指令與私人瀏覽流量（Spec 077）」、「排除手動不交付標記」、「自訂遮蔽詞」與 `#14` 兩段式 AI Sidecar 核准 |
| `Settings` | 頂部 **`[⚙]` (`⌘,`) Sheet**（僅 4 區：此專案 / 擷取與多終端機 / 插件與規則 / 本機、HUD 與關於） | ① **授權測試範圍（Engagement Scope）**放「此專案」（IP/CIDR/區間/萬用網域/埠/批次貼上/Burp JSON；錄製只標記不丟棄，過濾在匯出端）＋出口 IP/VPN 監控＋自訂遮蔽詞＋容量/Body 上限保護；<br>② **插件與規則**支援安裝、Schema 展開設定與安全移除（保留既有證據）；<br>③ **浮動 HUD 顯示範圍與偏好**獨立放「本機、HUD 與關於」，加操作員身分/公鑰指紋、本機 API Port/Token、Host Changes 與安全診斷 |
| `ProjectPicker`、`CommandPalette` (`⌘K`)、快速標記 (`m`)、拖放附加覆蓋層 | 全部保留（專案選擇器新增 **「匯入紀錄包檢視（唯讀）」**，自動驗證雜湊鏈並讓他人無風險查閱匯出包；既有 `OverlayApp` HUD 維持原設計不動） | 含唯讀封存與來源中斷缺口橫幅、Inspector 內 `system:delivery_mark` 不交付開關 |

---

## 6. 既有元件零流失承接契約（原 118 元件 / 10 設定子頁 100% 覆蓋）

UI v2 只重組外殼資訊架構（9 頁側邊欄 → 1 頂部列 + 3 主視圖 + 共用右側 Inspector + 4 區設定 Sheet）與閱讀體驗，**以下經實作與測試驗證之既有元件必須原件承接、不得簡化或刪減其欄位**：

1. **`ExportMenu.tsx` 審核引擎**（放 `匯出 → 2. 完整紀錄包 / HAR`）：保留未分類項目逐筆決議（`export.questions`：交付 / 扣下 / 永遠套用至專案或本機 / 拆分）、逐檔附件審查（`unredactable` 與 `crossTarget` 警示）、擷取缺口揭露（`queue-full` / `proxy-stopped` / `ai-paused`）、操作員 PII 清洗（`scrubOperator`）、預設匯出目錄、`#14` 原始 AI Sidecar 兩段式核准與集中式過濾。
2. **`settings/HudPage.tsx`**（放 `設定 → 4. 本機、HUD 與關於`）：完整保留既有 7 項真實 HUD 控制（自動顯示、顯示標記鈕、外洩 IP 閃爍、縮放滑桿、醒目 IP、滑鼠穿透透明模式＋透明度滑桿、macOS Dock 顯示），獨立於授權測試範圍，且 `OverlayApp` 維持原設計不動。
3. **`settings/NetworkPage.tsx`**（放 `設定 → 1. 此專案`）：完整保留 VPN 網卡清單（含自訂 regex）、安全 IP 白名單 & 外洩 IP 黑名單、離線／氣隙模式（`offline`）、IP 偵測模式、輪詢間隔、確認次數、自訂 IP Provider 與顯示 Wi-Fi 名稱（進階輪詢預設收折）。
4. **`settings/ScopePage.tsx`**（放 `設定 → 1. 此專案`）：完整保留即時 Scope 規則測試器（`scopeTest`）、外部 `scope.txt` 檔案監聽（`scopeFile`）、授權目標、排除目標與獨立個人網域清單（`personalDomains`）。
5. **`settings/HooksPanel.tsx` ＋ `WslPanel.tsx` ＋ `UnattributedSpoolRow.tsx`**（放 `設定 → 2. 擷取與多終端機`）：完整保留多終端機／多 Shell 接入、限定指定終端機 App 下拉（`terminalApp`）、殘留舊版 Hook 清除（`hookRetiredRemove`）、Windows WSL2 整合面板與未歸屬 Spool 佇列清理。
6. **`settings/BrowserPage.tsx`**（放 `設定 → 2. 擷取與多終端機`）：完整保留隔離瀏覽器、Burp/Caido Upstream、CA 信任與進階折疊之 CDP 埠口／10 秒連線測試（`cdpPort` / `testConnection`）。
7. **`settings/AgentsPanel.tsx`**（放 `設定 → 3. 插件與規則`）：完整保留多組授權工作目錄（`paths`＋資料夾選擇器）、自訂來源根目錄（`sourceRoot`）、已偵測 Sessions 清單與 `emitThinking`。
8. **`settings/CaptureControlPage.tsx`**（放 `設定 → 3. 擷取與終端機` 進階來源折疊區）：完整保留檔案監視器（路徑＋忽略）、程序監控（忽略）、連線監控、截圖 JPEG 品質（1–100），**並重新加回選配「定期截圖」（預設關閉；支援 `intervalSec` 與 `diffThreshold` 防重複、遵守 Pause 與 `retention.screenshots` 上限；標記為 `trigger: 'periodic'`，預設永不納入標準匯出，僅手動釘選／明確勾選才交付）**。
9. **`settings/RetentionPage.tsx` ＋ `StorageUsageGroup.tsx` ＋ `DeliveryRulesGroup.tsx` ＋ `LootRulesGroup.tsx`**（放 `設定 → 1. 此專案` 與 `3. 插件與規則`）：完整保留 `httpBodies` / `casts` / `screenshots` 三種輪替上限、`logged` 天數、儲存明細與大 sidecar 清理、自訂遮蔽與 `PluginSampleTester`。
10. **`settings/GeneralPage.tsx` ＋ `AboutPage.tsx` ＋ `LocalFootprintGroup.tsx`**（放 `設定 → 4. 本機、HUD 與關於`）：完整保留語言、時區、縮放密度與重設、Profile 匯入匯出、完整更新生命週期、`redlog-cli` 路徑複製、開啟除錯日誌資料夾（`debug.reveal`）與 `Host Changes` 一鍵還原。
11. **其餘關鍵元件與真實按鈕精準落點**：
    - **`Targets` 左欄**：第一列固定為 **`全部目標（全局檢視）`**（`全部目標 → HTTP` 承接全局 `HttpHistoryPanel`；`全部目標 → Facts & Loot` 承接全局 `EvidencePage` / `ScreenshotsView` / `LootPanel`）；每個目標保留 **`設為目前活躍目標 (targetContext.set)`** 與 Out-of-Scope 列上直接 **`加入 Scope (scope.addTarget)`** 按鈕。
    - **`HttpDetail` / 右側 Inspector**：完整保留三顆複製鈕——**`複製 Markdown`**、**`複製 Raw HTTP (.req)`**、**`複製 cURL (http.copyCurl)`**；Marker 保留 **修訂歷史（`marker.amendments`）** 顯示。
    - **`Screenshots`**：保留 **`立即截圖 (screenshots.captureNow)`** 按鈕（放頂部錄製氣泡與 `Targets → Facts & Loot`）與剪貼簿 `Cmd/Ctrl+V` 貼圖。
    - **`StatusBar` 轉移**：頂部 `[● 錄製中 ▾]` Popover 保留 **一鍵開關浮動 HUD（`overlay.toggle()`）** 按鈕。
    - **`SearchPanel` / `Feed` Omnibar**：保留 **搜尋索引尚未補齊警示（`search-index-status` / `search-partial-warning`）**、`CastResults` 與 `ContentAnchorView`。
    - **`TimelineToolbar`**：保留 `CausalGraph` 泳道/因果圖切換、時間區間快捷（最近 1 小時 / 全部 / 自訂區間）、縮放百分比與重設、**累計暫停總時長（`timeline-paused-total`）** 與說明彈窗。
    - **底部 `Terminal Drawer`**：原件承接 `TerminalView.tsx`（含多分頁 `⌘T`、選 Shell 開分頁、終端機內搜尋 Prev/Next、關閉分頁 Undo）。
    - **`EvidenceVerify.tsx`** 放 `設定 → 此專案` 與 `匯出`；`ScopeBurstBar.tsx` / `BackgroundHostsNotice.tsx` / `ScreenRecordingNotice.tsx` 作為條件式提示條保留；`searchSettings` 雙語搜尋列保留於設定 Sheet 頂部。

---

## 7. 分 3 張乾淨 PR 漸進遷移（不重寫底層元件）

1. **PR 1（外殼與規格更新）**：更新 `docs/UIUX-STANDARD.md`、`DESIGN.md` 與頂部 1 條列 + 3 視圖外殼（`Feed` / `Targets` / `Timeline`）＋共用右側 Inspector 框架＋頂部 `[● 錄製中 ▾]` Popover 與底部 `Terminal Drawer`。
2. **PR 2（`Feed` 融合與 Day-0）**：將 `TranscriptView`、Shell/HTTP/Screenshot 卡片、爆量折疊、三大核心篩選晶片（`全部`/`指令`/`瀏覽器`/`AI`）、空專案 3 卡環境偵測與底部浮動證據籃（Pinned Basket）整合進 `Feed`。
3. **PR 3（`Targets` 整合與測試同步）**：將 `全部目標（全局檢視）`、`HttpHistoryPanel` 與 `Facts & Loot`（含截圖庫與戰利品）整合進 `Targets` Master-Detail 雙欄，收斂 `Settings`（4 區＋搜尋列）／`Export`（2 分頁）Sheet，並同步更新受舊版面契約影響的 `e2e/` 與 `test/page-width.test.ts`。
