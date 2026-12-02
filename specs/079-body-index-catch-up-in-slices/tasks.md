# Tasks: 保存內容索引以有界切片追趕

**Input**：[spec.md](spec.md)、[plan.md](plan.md)

**規則**

- 行為任務先寫 RED，再實作；紅的原因記在 commit 訊息。
- push 前依序跑：`npm run typecheck && npm run verify:specs && npm run verify:architecture && npm run verify:i18n`，再跑碰到的測試檔與掃描整棵樹的測試。一次一個 vitest、`--maxWorkers=2`。本機不跑 e2e、不啟動 app。
- `INDEX_VERSION` 不動。

## Phase 1 文件

- [x] T001 `spec.md`、`plan.md`、`tasks.md`；`specs/README.md` 加一列；Spec 074 加指標。

## Phase 2 索引（US1）

- [x] T010 RED：`test/http-body-index-catch-up.test.ts` 的切片、等價、中途 ingest、中途 prune、關閉重開、frozen reader 六組（plan「測試」）。
- [x] T011 `src/core/http-body-index.ts`：零水位與 `walk`；`sync(projectDir, {stop, recheck})` 依 plan「演算法」；逐片的範圍修剪與盡頭的孤兒修剪；移除 `walkAll`。
- [x] T012 `startHttpBodyIndexCatchUp`、`closeHttpBodyIndex` 卸下驅動；搜尋呼叫內的預算與喚醒。
- [x] T013 `test/http-body-index-lifecycle.test.ts` 加入「推進一片」的操作。

## Phase 3 落後時的讀取與畫面（US2）

- [x] T020 RED：落後時的搜尋與 coverage（plan「測試」第二組）；`test/search-coverage-behind.test.tsx`。
- [x] T021 `readPlan` 的 `behind`、`BodySearchCoverage.behind`、`revision`、來源狀態；`httpBodyIndexProgress`。
- [x] T022 `events:bodyIndexStatus`、preload、`env.d.ts`；`useBodyIndexCatchUp`；`SearchCoverage`、`SearchPanel`、`ActivityList`；兩個語系的 `activity.coverage.behind`。
- [x] T023 `src/main/index.ts` 在開專案時啟動追趕；`test/query-import-boundary.test.ts` 的 `READ_SYMBOLS` 與 `BASELINE`。

## Phase 4 查證與文件

- [x] T030 `test/api-stalled-loop-delivery.test.ts`（FR-020）；結果與 hook、addon 的程式碼出處寫入 `verification.md`。
- [x] T031 `PRINT_WORK=1` 重量 `test/query-work-counts.test.ts`，變動逐項說明。
- [x] T032 `docs/CURRENT-STATUS.md` 搜尋索引列（spec「改寫的既有敘述」）與重量的估計值；`http-body-index.ts` 的水位註解。
- [x] T033 `verification.md`：RED、GREEN、Gates；Windows 上的 35.7 秒重量記 NOT RUN 與原因。

## 實作時與計畫不同之處

- `httpBodyIndexProgress` 只在「同步因預算停下」期間回報落後的列數，其餘時候為 0（plan 原寫「讀水位加計數」）。原寫法在走訪結束後只要再進來一筆帶本體的事件就不為 0，輪詢的畫面永遠等不到追上；持續擷取時這是常態。
- 每片開頭的 `latestSnapshots` 兩個分支都指定 `idx_<table>_agent_subtype_ts`。原本 chained 層走 `idx_events_type`，每片讀過該層每一筆 `agent` 列。
- 模組層級的 `index`、`indexDir` 與新增的狀態併成一個 `indexState` 物件（`scripts/module-state-allowlist.json` 的 project-legacy 137 → 136）；這是少一個宣告，不是少了狀態。
- T013 的切片操作用測試接縫 `_syncSlice(projectDir, rows)`。
- `test/fixtures/stop-project-order.golden.json` 的開啟順序各多一行 `startHttpBodyIndexCatchUp`。
- FR-020 的測試只釘住正常關閉（FIN）；reset 在 darwin 上同樣被寫入，但那是核心的行為，不斷言。

## 審查後的修正（2026-11-30，PR #897 第二輪）

- [x] T040 每片開頭不再排序整個尾端：取列改為「索引取一批 rowid，再依主鍵讀列」；中途停下時的 `n` 用本片取出的列數，不再另做一次索引計數。4.8 萬列內容列時第一列 157–182 ms → 3.8 ms。
- [x] T041 `GET /api/events/search` 的回應在追趕期間帶 `behind`；`docs/api-reference.md` 同步。
- [x] T042 四條拿掉後測試仍綠的路徑各補一個測試（走訪盡頭的清理、`recheck` 觸發的從頭走、同步丟錯時清除 `behind`、逐片的範圍清理），每個都以拿掉該行確認會紅。
- [x] T043 `test/http-body-index-differential.test.ts`：隨機交錯的 ingest、transcript 快照、刪列（含 rowid 重用與中段）、prune、關閉重開、切片、搜尋與 frozen reader，每次同步後對照模型，最後對照全新不設預算的建置。
- [x] T044 spec「已知限制」補上審查指出的三個設計後果。
