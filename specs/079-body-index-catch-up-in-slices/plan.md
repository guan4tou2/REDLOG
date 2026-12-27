# Implementation Plan: 保存內容索引以有界切片追趕

**Branch**: `fix/881-body-index-catch-up` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

## Summary

`sync` 今天在一個交易內走完它要走的全部列。改為一個切片一個交易。`sync(projectDir, { budget })` 取得首列時才呼叫 `budget()` 建立停止函式，處理完一列後檢查是否停止，停下時把走到的位置寫成水位。完整走訪不再是另一條路徑，而是「水位歸零後的增量推進」。主行程在開專案後以 `setImmediate` 連續呼叫它直到追上；搜尋在呼叫內只推進一個預算，其餘以 `behind` 報告。

## 兩個方案

(a) 重建期間由 worker 執行緒走訪並寫共用索引；(b) 主行程仍是唯一寫入者，走訪切成讓出事件迴圈的片。

| 面向 | (a) worker 寫 | (b) 主行程切片（採用） |
|---|---|---|
| 單一寫入者契約 | 改寫：重建期間寫入者是 worker 的連線。模組今天以「來源連線是否唯讀」判定寫入者（`readOnlySource()`），worker 的來源連線是唯讀的，要另加角色。Spec 074 FR-092 的掃描也要為它開例外 | 不變 |
| 重建中進來的搜尋 | 主行程要有一個「不 sync、不把尾端讀進 TEMP、其餘報 pending」的模式；(b) 同樣需要。若 worker 用一個長交易，主行程在整個重建期間看到的是空索引 | 同左的模式（FR-010、FR-011）。每片 commit，背書的前綴逐片變長 |
| ingest 連結與 prune | 主行程的寫入會撞上 worker 的寫鎖，在主執行緒等到 1 秒的 busy timeout 再失敗。要嘛 worker 也切片並讓主行程搶鎖，要嘛主行程在重建期間略過連結、把 prune 排隊到交接之後。兩者都是新協定 | 同一個執行緒、同一個連線，各自一個交易，落在片與片之間；沒有鎖競爭 |
| 中途當掉或結束 | `worker.terminate()`；長交易回滾後從零重來，切片則從水位接續 | 已 commit 的片留著，從水位接續 |
| 匯出 worker 的唯讀視圖 | 不變（它本來就處理「視圖超前水位」） | 不變 |
| `test/query-work-counts.test.ts` | 主行程的冷搜尋不再走訪，數字大降；但該測試不計 worker 的工作，等於量不到 | 沒有排程器時 `sync` 一次做完，數字應不變；變動處逐項說明 |
| 單次停頓的上限 | 與本體大小無關 | 一個參照（spec「已知限制」） |
| 新增的常駐結構 | worker 入口、打包、訊息協定、交接旗標、專案生命週期 | 一個驅動函式（形狀同 `spool-replay.ts` 的 `drainInSlices`） |
| 與 Spec 074 的關係 | 074 plan D2 要 `heavy` 永遠是唯一寫入者、主行程以 `derived-op` 送寫入。「只在重建時由 worker 寫」是第三種安排，074 落地時整個拆掉 | 074 FR-035／plan D6（切片、游標與交易同進、重建＝從游標 0 推進）在 body 索引上先落地；074 把同一個函式搬到 `heavy` |

**為何不是 (a)**：它的優點只有一個（停頓與本體大小無關），代價是改寫誰寫共用索引、加一套會被 074 拆掉的交接協定，而且搜尋端該做的事一件也沒少。(b) 的缺點（下限是一個參照）在 issue 的資料形狀下不咬人：3,183 個本體平均 37 KB。

**否決的其他做法**

- *worker 建一個旁邊的新檔，完成後由主行程換上*：字面上不違反單一寫入者，但 Windows 上換掉一個別的連線開著的檔會 `EBUSY`（匯出 worker 持有它），重建期間什麼都搜不到，中斷後只能從零重來。
- *在參照中途讓出*（把 `linkEvent` 改成 generator，每 1 MiB 讓出一次）：要把「狀態為 failed、文件數為 0 的佔位列加上尚未計數的文件」commit 出去，並讓 `body-source` 的檔案描述元跨越事件迴圈。這個模組的每一輪審查都在這類中間狀態上找到錯；074 把寫入者移走之後這段機制也用不到。
- *以列數或位元組數為預算*：每個檔案的固定成本在不同機器上差一個數量級（本機約 1 ms，issue 的機器推估約 10 ms），固定的數字不是太大就是太小。預算用時間；測試注入時鐘。

## 演算法

### 水位與「走訪進行中」

`body_index_meta` 的 `mark` 形狀不變：每層 `{n, max, idAtMax}` 與 `latest`。新增一列 `walk`（存在即表示從零的走訪尚未走到盡頭）。零水位是每層 `{n:0, max:0, idAtMax:null}`；既有的完整性檢查對它成立（`rowid<=0` 的列數為 0、`idAt(0)` 為 null）。

讀取端不需要改就能處理低於來源的水位：`vouchedFor` 在視圖不落後時回傳水位的 `max`，共用索引的查詢本來就以 `r.row<=upTo` 過濾，ingest 連結的列（`row` 為 NULL）不會被比對。

### `sync(projectDir, options?) → boolean`（true：已追上）

一個 `IMMEDIATE` 交易內：

1. 目錄簽章改變 → 清除所有驗證，水位視為沒有（今天的行為）。
2. 讀水位與 `walk`，算 `sourceState`。
3. 需要從頭走（FR-001 的條件）→ 水位歸零、寫入 `walk`、重算 `sourceState`。否則照今天：丟掉被取代的 transcript 前綴。
4. 清空 `body_seen`。依層的順序，對每一層連結 `(水位.max, 來源.max]` 的列；每連結一列，若 `walk` 存在就記下它的 `(event, slot)`；取得首列時才呼叫 `options.budget?.()` 建立停止函式，整個呼叫共用；沒有取到列時不建立。每處理完一列就檢查，停止函式回傳真時離開。離開迭代器時一定要結束它（`for…of` 的 `break`）：來源連線是可寫連線，活著的迭代器會擋住寫入。
5. 每一層走到的位置成為新水位：走完該層 → `sourceState` 的 `{n, max, idAtMax}`；中途停下 → `max` 是最後取出的內容列、`idAtMax` 是它的 id、`n` 是舊 `n` 加上本片取出的內容列數。之後的層保留原值。

   取列的方式（審查後改寫）：先從內容列部分索引取一批 rowid（有預算時 4,096 個，沒有時全部），再依主鍵逐列讀取。該索引以 `id` 為鍵，直接要求它依 rowid 回傳整列，會讓 SQLite 在第一列之前把水位之上每一列連同 `data` 排序一次；每片一次就是平方成本。「不是最新的 transcript 前綴不連結」這條規則因此不能當篩選條件（每一列內容列都要回來才能計數），改為同一句 SQL 的一個欄位。
6. `walk` 存在時，對本片走過的每一層範圍刪除 `tier=層 AND row 在範圍內` 且不在 `body_seen` 的參照（先依 rowid 刪文件）。
7. 兩層都到盡頭：
   - `walk` 存在 → 刪除 `tier IS NULL OR row IS NULL OR row > 該層 max` 的參照與文件，移除 `walk`。不做 `recheck`（每一列剛連結過）。
   - `walk` 不存在且呼叫端要求 `recheck`（搜尋要求，背景驅動不要求）→ `recheck()`；回傳 false 就回到第 3 步從頭走（同一個交易內，至多一次）。
8. 寫水位（值沒變就不寫，今天的規則）。回傳是否兩層都到盡頭。

錯誤處理不變：`IndexRolledBack`、`indexUnavailable`、鎖等待 1 秒。

**為何等價於今天的走訪**：今天走完後留下的參照恰好是「被看到的」。切片後，一個過時的參照若有列位置，它的位置落在某一片的範圍內（第 6 步刪除）或超出來源（第 7 步刪除）；若沒有列位置，第 7 步刪除。事件還在但位置變了的參照，在走到它真正的位置時由 `linkEvent` 以 `(event_id, slot)` 找到並更新位置；若舊位置所在的片先走過，它在那一片被刪、之後重新連結。走訪途中 ingest 連結的新列一定在水位之上，最後一片在同一個交易內走到當時的盡頭。

### 驅動

```ts
export interface BodyIndexCatchUp {
  isCurrent: () => boolean
  schedule?: (run: () => void) => void   // 預設 setImmediate
  now?: () => number                      // 預設 performance.now
  sliceMs?: number                        // 背景一片，預設 30（2026-12-26 前為 50）
  inlineMs?: number                       // 搜尋呼叫內，預設 100
  onError?: (error: unknown) => void
}
export function startHttpBodyIndexCatchUp(projectDir: string, options: BodyIndexCatchUp): void
```

- 掛上後在 `schedule` 的下一輪執行第一片；一片沒追上就再排一片；追上、`isCurrent()` 為假、索引換了目錄或被關閉就停。同一時間至多一條鏈在跑（`drainInSlices` 的 `running` 旗標）。
- 片內丟出的錯：`indexUnavailable` 的靜默停下（下一次搜尋會再啟動），其餘交給 `onError` 後停下。背景片不得讓主行程當掉。
- `searchHttpBodyTermIds` 在有驅動時以 `inlineMs` 為預算呼叫 `sync`（要求 `recheck`）；沒追上就喚醒驅動。沒有驅動時 `budget` 為 undefined。
- `closeHttpBodyIndex` 卸下驅動。

### 落後時的讀取

模組記下「最近一次 `sync` 因預算停下」（`behind`）；`sync` 追上、丟錯或索引關閉時清除。`readPlan` 在寫入者且 `behind` 時不列舉水位之上的列，改為回報 `behind = 邊界內水位之上的內容列數`（每層一次索引計數）。其餘（邊界內最新但共用索引不持有的 transcript 前綴）照舊。

`bodySearchCoverage`：`plan.behind > 0` 時設 `coverage.behind = {rows, total}`，把它併入總 `revision` 的雜湊，並把狀態為 `covered` 的保存內容來源改為 `partial`（有已索引的）或 `pending`。

`httpBodyIndexProgress(projectDir?) → {rows, total}`：`total` 是內容列總數；`rows` 只在 `behind` 為真時是水位之上的內容列數，其餘時候為 0（走訪結束後才進來的列不算，否則持續擷取時永遠不歸零）。每層一次索引計數；不寫入、不開啟索引、不呼叫 `sync`。

### 主行程與畫面

- `src/main/index.ts`：在啟動 `backfillCastIndex` 的同一處呼叫 `startHttpBodyIndexCatchUp(projectDir, { isCurrent: () => projectRuntime.isCurrent(opening), onError: e => noteDbError('http-body-index', e) })`。`test/query-import-boundary.test.ts` 的 `READ_SYMBOLS` 與 `BASELINE` 各加一項（主行程多一條索引寫入邊，074 T045 要收走；`backfillCastIndex` 是同樣的先例）。
- `src/main/ipc/events.ts`：`events:bodyIndexStatus` → `httpBodyIndexProgress()`；沒有開著的專案回 `{rows:0,total:0}`。preload 與 `env.d.ts` 各加一個方法。
- `src/renderer/src/lib/bodyIndexCatchUp.ts`：`useBodyIndexCatchUp(coverage, onCaughtUp)`：`coverage.behind` 存在時每秒讀一次狀態，回傳最新的 `{rows,total}`；讀到 `rows===0` 時呼叫一次 `onCaughtUp` 並停止。模組層級的 hook，不在元件內宣告元件。
- `SearchCoverage`（`ActivityResults.tsx`）多一個 `behind` 屬性並顯示一行；`SearchPanel`（events 模式，`onCaughtUp` 重跑目前的查詢）與 `ActivityList`（`read.retry()`）各接上 hook。
- 文案（兩個語系，鍵 `activity.coverage.behind`）：
  - zh-TW：「保存內容索引建立中，已完成 {{done}}／{{total}} 筆。目前搜尋得到事件本身的文字與已完成的保存內容。」
  - en：「Indexing saved content: {{done}} of {{total}} done. Search covers event text and the saved content indexed so far.」

## 測試

| 檔 | 釘住什麼 |
|---|---|
| `test/http-body-index-catch-up.test.ts`（新） | 植入舊版本索引（`user_version` 6 與垃圾表）與 N 個保存本體；注入 `schedule`（佇列）與 `now`（每次呼叫加 1）使一片恰為 K 列。斷言：切片數、每片讀的來源列數 ≤ K、片與片之間 `schedule` 各被呼叫一次、水位單調前進；完成後與一次走完的索引逐列相同（SC-001、SC-002） |
| 同上 | 兩片之後搜尋：前段的字命中、後段的字不命中；`coverage.behind` 的數字；`_extraEvents()===0`；該次呼叫讀的來源列數 ≤ 預算（SC-003） |
| 同上 | 片與片之間 `ingest` 一筆 shell 指令與一筆帶保存本體的 scanner 回應：兩筆都在 `timeline.db`；完成後後者可被搜尋到 |
| 同上 | 片與片之間 `pruneHttpBodyIndex`；關閉索引再開後接續（重開後讀的來源列數不超過剩餘列數加已驗證參照的重走）；以唯讀的 frozen reader 在索引只建一半時搜尋，答案完整 |
| `test/http-body-index-lifecycle.test.ts` | 多一種操作：以 1–3 列為預算推進一片。既有的三個不變條件不變 |
| `test/api-stalled-loop-delivery.test.ts`（新，FR-020） | 真的 API server；worker 執行緒送出一個完整的 `POST /api/events` 後關閉連線，主執行緒以 `Atomics.wait` 佔住事件迴圈直到 worker 回報已關閉；放開後斷言該請求是否被 ingest。不依賴牆鐘 |
| `test/search-coverage-behind.test.tsx`（新） | `SearchCoverage` 顯示進度；hook 以假計時器輪詢、追上時呼叫一次 `onCaughtUp`、卸載後不再讀 |
| `test/query-work-counts.test.ts` | `PRINT_WORK=1` 重量；變動的數字在 commit 訊息與 verification.md 逐項說明 |

本機不跑 e2e。`e2e/http-body-search.spec.ts` 釘住的文字（`Saved AI source.*Pending source indexes`、`workspace.coverageBoundary`）不受影響：追上後 `behind` 不存在。

## 風險

- **e2e 在慢的 runner 上看到落後的結果**：搜尋呼叫內有 100 ms 的同步預算，小資料集在其中完成；即使超過，畫面在追上時自動重讀。
- **`events_logged` rowid 重用落在走訪途中**：水位完整性檢查在每一片開頭重做，不符就從零重走。
- **走訪途中反覆 prune**：每次都歸零；已連結的參照每個一次 lstat，不重讀本體。進度數字會倒退。
