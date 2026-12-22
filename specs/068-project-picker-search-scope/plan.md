# Implementation Plan: 專案選擇畫面 — 搜尋與範圍狀態徽章

依 spec.md(D1–D4 已決議);S1 搜尋(US1)→ S2 範圍摘要查詢(US2 資料層)→ S3 徽章與整合(US2 畫面)。每任務 tests→實作。不改建立流程、不改 `project:list` 形狀。

## Technical Context

- **比對函式**:現有的空白分詞 AND 比對是 `pluginViewModel.ts` 的 `matchesQuery`,只有插件頁用。搜尋要用同一個語意,所以抽成共用模組(`lib/textQuery.ts`),兩處改引用,不複製第三份;`verify:architecture` 會擋住殘留的重複匯出。
- **搜尋元件狀態**：查詢只保存在 `ProjectPicker` 內。篩選前至少有一筆專案才顯示搜尋框。搜尋框放在清單外，篩選結果變成零筆仍保留焦點（D1′）。
- **長清單**：先在完整清單比對名稱。符合項目超過 50 筆時用 `useVirtualizer`，保留第一列、選取列、編輯列與有焦點的列。以 `aria-setsize` 與 `aria-posinset` 表示完整結果的筆數與位置。
- **Enter 與輸入法**：搜尋框沿用 `isComposing` 保護（含 keyCode 229）。有非空白查詢且名稱按鈕完整可見才呼叫 `handleOpen`，部分捲出視野則只捲回。忽略 keydown 的 `repeat`。
- **返回位置**：視窗以記憶體保存最近開啟的 id、捲動值與估計列高。長清單在量測後校正，焦點已移開就不介入。
- **範圍摘要(資料層)**:新增 `core` 的純函式 `readProjectScope(projectDir)`,回傳 `set | unset | unknown`,**不經過 `loadConfig`**:
  1. `config.yaml` 不存在 → `unset`;存在但讀取／YAML 解析失敗 → `unknown`。
  2. 取 `scope.targets`;若有 `scope.scopeFile`,用 `readScopeFile`(它會回報 `unreadable`／`invalid`)——失敗 → 整體 `unknown`,不回報部分數量。
  3. 合併去重(與 `snapshotScope` 同一語意)後計數;0 → `unset`。
  `snapshotScope` 本身吞掉範圍檔錯誤,所以不直接呼叫它;去重規則抽成共用的小函式讓兩者共用,避免「範圍」有兩種意思。
- **IPC**:新 handler `project:scopeSummaries`(唯讀):對 `listProjects()` 的每個專案各自 try/catch 呼叫 `readProjectScope`,回傳以專案 id 為鍵的結果;單一專案例外只影響該 id。不更新 `lastOpened`、不開資料庫(FR-012)。preload 與 `env.d.ts` 加型別。
- **渲染端查詢世代**：清單載入後，`useReadState` 依清單讀取狀態重新查詢並忽略過期回應。摘要以 `Record<string, ProjectScopeSummary>` 傳回，列以 `p.id` 取值（FR-017）。等待時留白，整體查詢失敗時每列顯示「範圍未知」。缺少或無效的項目只影響對應列。未知狀態不需要傳送原始診斷。
- **徽章元件**:模組層級的小元件(不在 `ProjectPicker` 內宣告,見 CLAUDE.md React 規則)。三態文案走 i18n;`unset` 用提示色而非警報色,沿用 `scopeIssue` 的語氣。
- **i18n**：`project.search`（可及名稱）、`project.searchPlaceholder`、`project.noResultsFor`、`project.clearSearch`、`project.scope.one`、`project.scope.many`、`project.scope.unset`、`project.scope.unknown`。兩語系共用 `role="status"` 顯示數量，篩選時顯示符合數／總數。
- **同名專案**：依完整清單判定重名，名稱下方與可及名稱均保留資料夾識別碼。完整路徑由共用的 `LocalPath` 收合顯示。

## Constitution Check

- 沒有寫入:範圍摘要只讀,不碰 `lastOpened`、不開專案資料庫。
- 「讀取失敗不是空」:範圍讀不到是 `unknown`,不是 `unset`;整體失敗是每列「範圍未知」。
- 範圍仍只由 Settings ▸ Scope 持有;選擇畫面只顯示。
- 鍵盤開啟、建立欄位焦點、載入／空／失敗狀態不退化。

## S1 — 搜尋(US1)

- 抽出 `lib/textQuery.ts`(`matchesQuery`),插件頁改引用,既有插件測試維持綠。
- `ProjectPicker` 依 D1′、D3′ 顯示搜尋框與符合數，區分初次使用與無符合項目。保留輸入法保護與焦點，將改名和刪除收進同一個操作選單。

## S2 — 範圍摘要查詢(US2 資料層)

- `readProjectScope` 純函式與單元測試:不存在／空／有 targets／只有範圍檔／範圍檔壞掉／config 損毀／兩個範圍檔其一壞掉。
- `project:scopeSummaries` IPC、preload、型別;單一專案失敗隔離;唯讀斷言(`lastOpened` 與檔案不變)。

## S3 — 徽章與整合(US2 畫面)

- 世代／id 對應、留白、整體失敗、單列失敗;徽章元件與 i18n。
- e2e:6 個專案顯示搜尋框;損毀 `config.yaml` 的專案顯示「範圍未知」;只用範圍檔的專案顯示數量;篩選後開啟的是正確專案。
- 回歸:專案清單相關 e2e 與鍵盤開啟、`project-list-status` 三態。

## Verification / Dependencies

- macOS arm64 原生 Electron e2e。Windows 路徑與檔案鎖由單元測試涵蓋，專案列與徽章另以 Windows 原生 Electron 視窗檢查。
- 不依賴 067 C 批次;與 #571(啟動與 UI 規劃)可能同動 `ProjectPicker.tsx`,開工前先看該 PR 是否已觸碰同一區塊。
