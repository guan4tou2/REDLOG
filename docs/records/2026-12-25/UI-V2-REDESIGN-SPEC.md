# RedLog UI v2 Redesign Spec (3-Core-Pillar Unconstrained Layout)

> **狀態**：record（UI v2 設計藍圖；實作時須同步更新 `docs/UIUX-STANDARD.md`、`DESIGN.md` 與對應版面 E2E 測試）  
> **日期**：2026-12-25  
> **設計核心**：打破早期 9 頁側邊欄框架，圍繞三大核心紀錄項目——**指令（Shell）**、**瀏覽器（HTTP & 截圖）**、**AI（Agent 對話與工具執行）**，收斂為「**1 條頂部狀態列 ＋ 3 個任務視圖 ＋ 1 個通用右側 Inspector**」，做到資訊零過載、100% 保留所有既有功能。

---

## 1. 三大核心紀錄項目（First-Class Citizens）

整個介面的篩選、狀態燈與卡片階層都直接圍繞滲透測試最重要的三類紀錄：
1. **指令（Shell）**：外部終端機 Hook（`<10ms`）、`$TMUX_PANE`、容器錄製、內建終端機抽屜、指令＋真實輸出。
2. **瀏覽器（Browser / HTTP & 截圖）**：隔離瀏覽器、Burp/Caido Upstream 流量、手動與剪貼簿截圖（與前後請求自然相鄰）。
3. **AI（Agent）**：Claude Code / Codex 對話回合、預設折疊的 Thinking、格式化工具呼叫、巢狀 Subagent、`Verified` vs `AI Reported Only` 來源徽章。

> 其餘次要項目（DNS、本機程序、PCAP 等 Tier 3）預設靜音不進入主敘事流，僅在明確切換「完整取證」或對應目標頁中顯示。

---

## 2. 資訊架構（1 頂部列 ＋ 3 主視圖 ＋ 1 通用右側 Inspector）

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [專案名稱 ▾]  [● 錄製中 · 3核心 ▾] [⏸]    [ 🔍 搜尋 / 篩選 / ⌘K ]   [匯出] [⚙] │
├────────────────────────────────────────────────────────────────────────────┤
│  Feed（主敘事流）  │  Targets（按目標查）  │  Timeline（時間軸全貌）          │
├──────────────────────────────────────────┬─────────────────────────────────┤
│  [全部] [指令] [瀏覽器] [AI]   [★ 已釘選]  │  通用右側 Inspector（預設收起）   │
│                                          │  · 點選任意事件滑出，不丟捲動位置 │
│  高密度單/雙行摘要卡片流（爆量自動折疊）    │  · EventContentReader / Raw HTTP│
│  · 空專案時顯示 3 張環境偵測接入卡         │  · 關聯事件（AI ↔ Shell ↔ HTTP） │
│  · 收到第一筆事件即自動轉為即時 Feed       │  · 複製 Markdown / .req / 釘選   │
├──────────────────────────────────────────┴─────────────────────────────────┤
│  [ ★ 已釘選 N 筆證據 · 預覽並複製 Markdown · 匯出 ]  (有釘選才顯示)           │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. 防資訊過載 4 條鐵律（為什麼不會太擠、不會太亂）

1. **預設極簡卡片（1–2 行精華）**：
   - Shell：`$ <cmd>` ＋ exit code ＋ `$TMUX_PANE`（輸出預設收起或只露 2 行）。
   - Browser / HTTP：`METHOD /path → status` ＋ host（靜態資源與同網域爆量自動折疊成 `example.com · 42 requests · 展開`）。
   - AI：`Prompt 首行` ＋ `執行 N 個工具（Verified）` ＋ `回覆摘要`（**Thinking 永遠預設折疊**）。
   - 截圖：精緻小縮圖直接嵌在時間點旁，點擊才在右側放大。
2. **右側 Inspector 預設收起**：未選取項目時主內容享 100% 寬度，選取時滑出檢視完整輸出、Raw HTTP、關聯因果與操作，按 `Esc` 立刻收回。
3. **背景噪音預設靜音**：瀏覽器背景流量（`#38`）、DNS、Process 監控與 AI Thinking 預設不進 `Feed` 主流。
4. **漸進揭露（Progressive Disclosure）**：擷取開關、內建終端機、匯出、設定全部是輕量 Popover / Drawer / Sheet，不佔用頂層導覽列。

---

## 4. 舊功能 100% 保留對照表（確認無一遺漏）

| 原有 9 頁 / 功能 | 新架構中的位置 | 體驗改善 |
|---|---|---|
| `DashboardView` + `CaptureHealth` | 頂部 **`[● 錄製中 ▾]` Popover** | 隨時一眼看 3 大核心來源綠燈／異常／Pause，不再需要切離閱讀頁 |
| `FirstRunView`（Day-0） | 空專案的 **`Feed` 中央 3 張環境偵測卡** | 偵測 Shell / Burp / Claude，收到第一筆事件無縫轉成 Feed |
| `RecordingWorkspace` + `SearchPanel` + `TranscriptView` | **`Feed` 主視圖**（含統一 Omnibar 與 `指令`/`瀏覽器`/`AI` 篩選晶片） | 搜尋、篩選、人類指令與 AI 對話合而為一，消除重複入口 |
| `ScreenshotsView` | 內嵌於 **`Feed`**（可切 `瀏覽器` 或 `截圖` 篩選）與 **`Targets → Facts`** | 截圖直接待在對應指令與 HTTP 旁邊，寫報告不用兩邊對時間 |
| `HttpHistoryPanel` | **`Targets → HTTP`** 表格 ＋ **`Feed`（`瀏覽器` 篩選）** | 按主機查流量更直覺，點選直接開共用右側 Inspector 與複製 `.req` |
| `TargetView` + 掃描檔（Nmap/ffuf/nuclei）+ De-confliction | **`Targets` Master-Detail 雙欄**（`Activity` / `HTTP` / `Facts & Loot` / `De-confliction`） | 寫單一主機報告與藍隊對帳一站完成 |
| `Timeline` + Cast Replay | **`Timeline` 視圖**（4 Band 全貌、誠實缺口、Minimap、共用右側 Inspector） | 專注時間全貌與缺口查核，不再被迫扛日常閱讀 |
| `TerminalView`（內建終端機） | 底部可收合 **Terminal Drawer**（由頂部錄製氣泡或快捷鍵叫出） | 需要時隨時拉起，平時不佔側邊欄位置 |
| `ExportMenu` | 頂部 **`[匯出]` Sheet**（Markdown/已釘選、De-confliction、簽署 Bundle/HAR） | 3 種交付情境清楚分流 |
| `Settings` | 頂部 **`[⚙]` (`⌘,`) Sheet**（僅 3 區：此專案 / 擷取與插件 / 本機與外觀） | 含 Scope、備份、封存、`Host Changes` 一鍵還原，告別長捲動迷宮 |
| `ProjectPicker`、`CommandPalette` (`⌘K`)、`OverlayApp` (HUD) | 全部保留（專案切換掛在左上 `[專案名稱 ▾]`） | 零學習成本 |

---

## 5. 分 3 張乾淨 PR 漸進遷移（不重寫底層元件）

1. **PR 1（外殼與規格更新）**：更新 `docs/UIUX-STANDARD.md`、`DESIGN.md` 與頂部 1 條列 + 3 視圖外殼（`Feed` / `Targets` / `Timeline`）＋共用右側 Inspector 框架＋頂部 `[● 錄製中 ▾]` Popover 與底部 `Terminal Drawer`。
2. **PR 2（`Feed` 融合與 Day-0）**：將 `TranscriptView`、Shell/HTTP/Screenshot 卡片、爆量折疊、三大核心篩選晶片（`全部`/`指令`/`瀏覽器`/`AI`）、空專案 3 卡環境偵測與底部浮動證據籃（Pinned Basket）整合進 `Feed`。
3. **PR 3（`Targets` 整合與測試同步）**：將 `HttpHistoryPanel`、`Facts & Loot` 與 `De-confliction` 整合進 `Targets` Master-Detail 雙欄，收斂 `Settings` / `Export` Sheet，並同步更新受舊版面契約影響的 `e2e/` 與 `test/page-width.test.ts`。
