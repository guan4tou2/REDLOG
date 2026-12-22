# Verification: 專案選擇畫面 — 搜尋與範圍狀態徽章

**狀態**：Implemented。T001–T026 已完成。尚缺本分支完整驗證與工作流程紀錄，未列 Verified。

## 2026-12-15 Windows 原生版面

- T021 使用 Windows 11 build 26340、Electron 45.7.0、獨立暫存設定目錄。以 `visual/vite.config.mjs` 搭配相對資源路徑建置，隱藏的原生 BrowserWindow 以 `loadFile` 載入 `view=picker` 合成資料，未載入應用程式的 preload 或實際專案。
- 繁中與英文各跑 800 × 620、390 × 620，兩種尺寸各測介面比例 1 和 1.4，8 組均通過。字型載入後確認三個徽章依序為 set、unknown、unset，且寬高大於零、未超出列或水平裁切。搜尋 Summer 後只剩 unknown，仍在列內且搜尋框保有焦點。
- 同次 Windows 與 Ubuntu 24.04（WSL）各 31 項 Chromium 預覽測試通過。這些檢查不涵蓋安裝、原生視窗裝飾、完整應用程式啟動或 [#12](https://github.com/guan4tou2/REDLOG/issues/12) 人工驗收。

## 2026-12-15 Windows 搜尋反應時間

同一台 Windows 的隱藏 Electron 獨立預覽，繁中、390 × 620、比例 1.4，200 筆合成資料。交替輸入 `200` 與清空，暖機 5 輪後記錄 30 輪。從程式送出輸入到 MutationObserver 讀到預期筆數及非零列高，搜尋中位數 2.6 ms、P95 3.5 ms，清除中位數 4.85 ms、P95 6.6 ms。每次更新後焦點均在搜尋框。兩次使用動畫幀的嘗試逾時，未計入。此數據僅涵蓋 DOM 更新和版面讀取，未量測螢幕實際繪製、磁碟讀取或安裝版效能。

## 2026-12-15 規格與介面複核

- T025 的[徽章測試](../../test/project-scope-badge.test.tsx)共 11 項通過。缺少原因時仍顯示未知，額外診斷中的本機路徑未出現在畫面或提示。含此檔在內的 13 個獨立介面測試檔共 128 項通過。
- T026 在 Windows 以合成資料執行 `npm run test:visual -- --grep "picker ·"`，Chromium 16 項通過，包含 200 筆清單、捲動、視窗縮放與重新命名。`tsc -p visual/tsconfig.json` 通過。T021 的 Windows 原生結果見上方紀錄。

## 2026-12-15 儲存位置鍵盤重試

- T024 路徑切換：原本換成另一個路徑時仍展開，先前的複製結果也會留在畫面上。修正後，同一路徑重繪維持原狀，換路徑才收合並清除回饋。焦點在收合區內才回到摘要，區外焦點維持原位。另以延遲失敗驗證舊回應不影響新路徑。

- RED：在獨立預覽延遲剪貼簿回應，使用 Enter 複製。第一次失敗後，按鈕失去焦點，`toBeFocused()` 失敗。
- GREEN：共用的 `LocalPath` 在等待期間保留焦點並拒絕重複操作。390 × 500 下第一次失敗後可直接按 Enter 重試，成功後焦點仍留在按鈕。
- [元件測試](../../test/local-path.test.tsx) 另驗證重複按下只寫入一次、回應不搶走已移開的焦點，以及收合後的延遲失敗不覆蓋新結果。此次以獨立 Vitest 設定執行 12 個介面測試檔，共 100 項通過。
- Windows 11 與 Ubuntu 24.04（WSL）使用 Chromium 160.0.8195.19，各自執行 `npm run test:visual`，均通過 30 項，包含五張各平台基準圖。測試使用合成資料及模擬剪貼簿，未啟動原生 Electron。

## 2026-12-15 複核

- [main 的 CI（cae64fb）](https://github.com/guan4tou2/REDLOG/actions/runs/49093984252) 在 Windows、macOS、Ubuntu 通過型別、規格、架構、i18n、建置、Vitest 及跳過項目核對。Linux 的三組 Electron e2e 均通過。這次 CI 涵蓋主分支，未包含下列新增測試。
- Windows 11（26340）、Chrome 158.0.8127.108，獨立預覽使用合成資料。執行 `visual/controls.spec.ts` 中名稱包含 `picker ·` 的案例，16 項全數通過。重跑時使用 `npm run test:visual -- --grep "picker ·"`，此次另以本機設定指定 Chrome 通道。
- 新增的繁中、英文案例在 390 × 620、140% 下檢查三種徽章的左右邊界。原預覽把所有專案標成未設定，兩個案例都在第一個徽章失敗。改用三種狀態後，篩選到 Summer 仍顯示未知，焦點留在搜尋框。未修改產品程式碼。
- 依當時 Windows CI 設定執行 `npm run test:visual -- --ignore-snapshots`，Playwright Chromium 30 項通過，含選擇器 16 項。視覺測試型別檢查通過。當時僅有 macOS 固定截圖基準，後續已補 Windows 與 Linux。另以 `npm run visual:compare -- origin/main` 在相同環境與合成資料下比對 6 個畫面，各有 0 個像素不同。
- 此階段待核對的 Windows 原生版面已於上方 T021 補測。

## 2026-11-05 S3 紀錄

## 成品

- `ProjectPicker` 在列表右側顯示範圍徽章,資料來自 `project:scopeSummaries`(S2)。徽章元件 `ScopeBadge` 在模組層級,不在 `ProjectPicker` 內宣告。
- 三態:`set` →「N 個目標」(中性;1 個為「1 個目標」);`unset` →「未設定範圍」(琥珀提示色、非紅、非 `role="alert"`、不含「警告」);`unknown` →「範圍未知」(中性,`title` 說明「無法讀取,不代表是空的」)。
- 查詢**不延後清單**:範圍查詢在清單回應(成功或失敗)之後才啟動,清單先 render 且可開啟(FR-018)。結果到達前徽章**留白**,不顯示「未設定」。
- 整體查詢失敗 → 每列「範圍未知」;答案缺某 id 或條目形狀不對 → 該列「範圍未知」(不是「未設定」)(FR-013)。
- 世代:`useReadState` 的依賴為清單的 phase,清單每次重讀都是新一輪,舊輪晚回來的結果被丟棄(FR-017)。徽章以 `p.id` 取值,不以列位置或篩選後索引;答案裡已不存在的 id 不顯示。
- `project:list` 回傳形狀、`ProjectMeta` 欄位未動(FR-016)。i18n 單數與複數分兩個 key(目前沒有 plural 機制);zh-TW 的單數寫成不帶佔位字元的「1 個目標」,避免 `ui-copy` 的重複字串規則。

## RED

- `test/project-scope-badge.test.tsx` 先寫,實作前 9／10 失敗(唯一過的是「待決時留白且仍可開啟」,本來就成立)。
- 實作後只剩一例失敗,原因是測試自己:它在答案到達前就取徽章;改成 `waitFor`。
- 文案守門測試各抓到一次:`i18n-terminology`(zh-TW 引用了不存在的設定頁名稱,「設定 ▸ 範圍」,改成不引用頁名)、`ui-copy`(zh 單複數同句)、`i18n-keys`(單數 key 兩語系佔位字元不一致)。皆為本批文案問題,已修。

## GREEN

- Gates:`typecheck`、`verify:specs`、`verify:architecture`、`verify:i18n` 全綠。
- 新單元:`project-scope-badge`(10)——留白、三態文案、提示非警報、整體失敗、單列缺漏、畸形條目、篩選後徽章跟著專案、改名後徽章保留、不存在的 id 忽略、舊世代晚到結果丟棄。
- 回歸單元:`project-picker-*`、`plugin-*`、`ui-copy`、`i18n-*`、`settings-search` 全綠;`npm run gen:settings-search` 已跑(索引無變動)。
- Electron e2e(macOS arm64 原生,sandbox 外):`project-picker-search-scope`(新)、`project-startup`、`project-flow`、`project-rename`、`project-open-rollback` — 10 passed。新 spec:六個專案顯示搜尋框;三目標→「3 targets」;只用範圍檔宣告→「2 targets」;損毀 `config.yaml`→「Scope unknown」;無設定→「Scope not set」;顯示徽章前後各專案 `lastOpened` 不變;篩選到單一專案按 Enter 開啟的是該專案。

## 刻意不做

- 建立專案時填寫範圍(#297 的邊界)、`listProjects` 遞迴掃描效能量測、「開啟本機專案」入口。
- 徽章不可點擊、不提供從選擇畫面改範圍(範圍仍只由 Settings ▸ Scope 持有)。

## 2026-11-05 當時的限制

- Windows 原生布局。
- 完整 `npm test`:本機 pretest 在 sandbox 內會中止,改以 `npx vitest run` 跑。結果 5446 passed / 128 failed(21 檔);其中 20 檔是本機環境本來就紅的 pty／shell 檔,另 1 檔 `record-terminal-adapter-selection` 在完整 suite 下失敗、單獨跑 12／12 通過,符合 CLAUDE.md 記載的「換檔案、單獨綠」flake。CI 是準據。
