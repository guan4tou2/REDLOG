# Verification: 保存內容索引以有界切片追趕，搜尋頁說明進度

狀態為 Implemented，不是 Verified：issue #881 的驗收要在原本的 Windows 11 機器、以原專案副本重量，本機做不到（見「未執行」）。

## RED

先寫測試，再實作。兩輪都由實作者（Codex，`gpt-6.2-sol`）在實作前執行並回報，訊息如下。

- `test/http-body-index-catch-up.test.ts`（第一輪）：9 項中 8 項失敗，`TypeError: idx.startHttpBodyIndexCatchUp is not a function`；「沒有驅動時一次搜尋做完」通過，因為那是既有行為。
- `test/http-body-index-lifecycle.test.ts`：種子 1–3 全部失敗，`TypeError: idx._syncSlice is not a function`。
- 審查修正（第二輪）：`httpBodyIndexProgress` 在第一片之前回 40（應為 0）、走完後多一筆新列時回 1（應為 0）；`latestSnapshots` 的計畫是 `SEARCH events USING INDEX idx_events_type (agent_type=? AND rowid<?)`；收緊豁免後，走訪盡頭的清理被檢出為 `SCAN body_event_refs`。4 項失敗。
- `test/search-coverage-behind.test.tsx`：8 項中 7 項失敗（兩個語系與 Activity 都沒有進度列、hook 不輪詢）；既有 coverage 列的 snapshot 通過。
- `test/api-stalled-loop-delivery.test.ts` 是特徵化測試（記錄今天的行為，沒有對應的修正），不適用 RED。

## GREEN

2026-11-30，macOS（darwin），Node 24.12.0，sandbox 外執行，`--maxWorkers=2`，一次一個 vitest。

- `npm run typecheck`、`npm run verify:specs`、`npm run verify:architecture`（481 個來源檔、333 個模組狀態宣告、136 個 project-legacy）、`npm run verify:i18n` 通過。
- 一次執行 177 個檔（body 索引與搜尋的 27 個、掃描整棵樹的測試、`test/kinds/`、`test/extensions/`、`test/alert/`、`test/db/`、所有渲染 `SearchPanel`／`ActivityResults` 的檔）：171 個通過、5 個跳過、1 個失敗；2,025 項通過、140 項既有的 `it.fails`、29 項跳過、9 項失敗。
  - 跳過：本機沒有 `out/main/index.js` 與 renderer 建置產物（`built-main`、`built-renderer`）、沒有 `pwsh`。
  - 失敗的 9 項都在 `test/shared-filter-views.test.tsx` 的 HTTP History 案例，`TypeError: Cannot read properties of null (reading 'useReducer')`：這個 worktree 位於主 checkout 之下，`@tanstack/react-virtual` 解析到 `../../../node_modules/react`，與 worktree 自己的 `react-dom` 是兩份 React。上一個 commit（尚無任何 renderer 變更）同樣失敗；本分支沒有動 `HttpHistoryPanel` 或它匯入的檔。由 CI 判定。
- `REDLOG_LIFECYCLE_SEED=4-12`：9 個種子通過（實作者執行；我重跑的是預設的 1–3）。
- 完整的 `npm test` 未在本機執行；e2e 與 app 未在本機啟動。三個平台的單元測試與 e2e 由 CI 執行。

### 工作量（`PRINT_WORK=1 test/query-work-counts.test.ts`）

欄位：`[語句, 回傳列, UDF, JSON.parse, lstat, open, 掃描型語句]`。只有冷的文字搜尋變動，1 萬列與 10 萬列的差值相同；其餘每一組（暖搜尋、只算 coverage、只有條件、跨 exchange 的兩個字、count、Activity 兩頁）逐位元不變。

| | 之前 | 之後 |
|---|---|---|
| 1 萬列 | 1042, 479, 0, 231, 1003, 200, 18 | 1050, 482, 0, 231, 1003, 200, 20 |
| 10 萬列 | 10042, 4408, 0, 2103, 10003, 2000, 18 | 10050, 4411, 0, 2103, 10003, 2000, 20 |

- 語句 +8：零水位的寫入、`walk` 列的寫入與刪除（3），歸零後重算 `sourceState` 的兩層計數與 logged 尾列的 id（3），該片範圍清理的選取與刪除（2）。盡頭清理的兩句取代原本全表清理的兩句。
- 回傳列 +3：重算 `sourceState` 的三列。
- 掃描型語句 +2：重算的兩個計數（對內容列部分索引的 SCAN，與既有的 `sourceState` 相同）。
- `JSON.parse`、lstat、open 不變：每個來源列與每個檔案仍只讀一次。

### 本機時間（不是 gate）

負載約 4.5–5，臨時腳本量測，未留在 repo：

| 情況 | 結果 |
|---|---|
| 一個 10 MiB 純文字本體，一次連結 | 0.24 s |
| 一個 10 MiB 全含 `\uXXXX` 的本體，一次連結 | 0.42–0.46 s |
| 2,000 個 37 KB 本體（74 MB），一次走完（改動前） | 2.1 s |
| 3,183 個 36.7 KB 本體（117 MB，三分之一含跳脫），切片重建 | 67 片、合計 4.6 s、最長 89 ms、p95 83 ms、中位數 68 ms |

## Operational Verification

Risk surface: capture（主行程的回應性；沒有改任何擷取來源）

Sections of RELEASE-SMOKE-TEST.md run, and the result: 未執行。依本 repo 的工作規則，本機不啟動 app、不跑 e2e。

### FR-020：主行程被佔住期間送來的事件

從程式碼：

| 送出者 | 逾時 | 失敗時 | 結果 |
|---|---|---|---|
| bash／zsh hook（`hooks/shell-common.sh:686-690`、`:842-906`） | `--connect-timeout 1 --max-time` 1 或 2 秒，同步，會擋住提示字元 | 有 active identity 時寫入 `~/.redlog/pending` | 開專案與每 30 秒重放（`src/main/index.ts:994-998`）。交接目錄滿 5,000 個檔或沒有 identity 時遺失 |
| PowerShell hook（`hooks/shell-hook.ps1:147-151`） | 2 秒 | 同上 | 同上 |
| mitmproxy addon（`hooks/mitmproxy-addon.py:548-557`、`:200-213`） | 5 秒，4 個 worker、64 個名額，不重送 | 只寫一筆不含內容的 `capture_gap`（`delivery-unconfirmed`） | addon 不保留內容 |
| 串流輸出 relay（`hooks/redlog-relay.py`） | 1 秒 | 記憶體內重試，上限 64 | 超過即丟棄並計數 |
| 行程內來源（內建終端機、AI tailer、截圖） | 無 | 無 | 延後，不遺失 |

程式碼沒說的一點由 `test/api-stalled-loop-delivery.test.ts` 釘住（darwin）：用戶端在迴圈被佔住期間寫完整個請求並關閉連線，迴圈恢復後伺服器**仍會處理它**。因此：

- shell 指令事件不遺失，但會寫入兩次：遲到的原請求一次，交接目錄重放一次（已超出 2 秒的去重窗口，`src/core/db/event-write.ts:582`）。`src/core/spool-replay.ts:710-713` 已寫明修法是 Spec 071 Phase 5 的 `event_id`。
- mitmproxy 的請求若小到能留在 socket 緩衝區，會遲到寫入（同時多一筆 `delivery-unconfirmed` 缺口）；放不下的內容遺失。

本規格讓這個情況不再因索引重建而發生（每片 50 ms，低於任何一個逾時），沒有修改上述任何一條路徑。

## Release Impact

| | |
|---|---|
| User-visible | yes |
| Breaking | no |
| Packaging affected | no |
| CHANGELOG updated | yes |
| Upgrade note required | no |
| Packaged smoke required | no |

## 未執行

- **issue #881 的驗收**（版本 6、143 MB 的索引升級時主行程單次無回應不超過 1 秒）：要在原本的 Windows 11 機器以原專案副本重量。本機沒有那份專案，也不啟動 app。
- e2e、packaged build、Windows 與 Linux 上的任何本機執行。
- Clarify、Checklist、Analyze、Converge 四個 gate：未以 Spec Kit 的指令執行，故不標 Verified。

## Gates

| Gate | Result | Date |
|------|--------|------|
| Clarify | not run | 2026-11-30 |
| Checklist | not run | 2026-11-30 |
| Analyze | not run | 2026-11-30 |
| Converge | not run | 2026-11-30 |
