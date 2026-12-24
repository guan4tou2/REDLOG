# Verification: 交付邊界與內容生命週期

狀態為 Draft。這個檔在 2026-12-03 開 Phase 0 時建立，先記三個 gate 的結果；RED、GREEN 隨每一個切片的 PR 補上。擁有者在同一天說「開始 Phase 1」。

## RED

Phase 1 的突變以人工方式執行：把錯誤加進正式碼，執行對應的測試，記下失敗的斷言，移除錯誤。CI 的突變步驟是 T056（Phase 4）。

### 切片一：T006–T008（[#996](https://github.com/guan4tou2/REDLOG/pull/996)，提交 `d3e3ca42`）

兩個測試檔守的是今天已經成立的不變量，第一次執行就通過，所以它們的 RED 是突變。寫手（perch）執行 M1–M8。協調者另外寫四個（C1–C4），自己執行。每個突變之後正式碼還原；全部結束時 `git diff --stat -- src` 只剩這個切片本來就要刪的一行（`src/core/api-server.ts | 1 -`）。

| 編號 | 突變 | 失敗的斷言 | 執行者 |
|---|---|---|---|
| M1 | `ingest.ts` import `snapshotScope` | `a capture-path file now reads the scope policy`：`src/core/ingest.ts binds snapshotScope from src/core/config.ts` | 寫手 |
| M2a | 從 `BASELINE` 刪掉 `ingest.ts` 的 `scopeSignalFor` 一項 | 同一句：`src/core/ingest.ts binds scopeSignalFor from src/core/alert/scope-signal.ts` | 寫手 |
| M2b | `BASELINE` 加一項程式沒有的綁定 | `stale baseline: delete this entry from BASELINE`：`src/core/spool-drain.ts binds classifyScope from src/core/scope-evaluator.ts` | 寫手 |
| M3 | `ingest()` 在 `insertEvent` 之前：目標不在白名單就 return | 當時的 11 個案例有 8 個失敗；API 入口 `expected 200 to be 201` | 寫手 |
| M4 | 重算的交易裡 `UPDATE events SET data`（測試資料庫移除 trigger） | `a stored row was rewritten or removed by the scope change`：`events:<id>: data rewritten` | 寫手 |
| M5 | `spool-drain.ts` 以 `import * as` 匯入 `config.ts` | `src/core/spool-drain.ts binds * from src/core/config.ts` | 寫手 |
| M6 | `spool-replay.ts` 經 `alert` 的 barrel 匯入 `scopeSignalFor` | `src/core/spool-replay.ts binds scopeSignalFor from src/core/alert/index.ts` | 寫手 |
| M7 | `event-write.ts` 動態 `import('../scope-evaluator')` | `src/core/db/event-write.ts binds * from src/core/scope-evaluator.ts` | 寫手 |
| M8 | `spool-drain.ts` 具名匯入 `src/core/delivery/probe.ts`（暫時建立的檔） | `src/core/spool-drain.ts binds probe from src/core/delivery/probe.ts` | 寫手 |
| C1 | `ingest()` 開頭：目標不在白名單的列多一個欄位 | 三個入口各一案失敗：`api shell.command_end differs in relation not-in-allow-list`（`spool`、`in-process` 相同）。棘輪維持綠：這個突變沒有匯入任何範圍名稱，只有行為那一半看得到它 | 協調者 |
| C2 | `ingest()` 開頭：截短被排除目標的輸出 | 三個入口各一案失敗：`… shell.command_end differs in relation excluded` | 協調者 |
| C3 | `ingest.ts` 動態匯入 `./scope-evaluator` | `src/core/ingest.ts binds * from src/core/scope-evaluator.ts` | 協調者 |
| C4 | 重算的交易裡改寫 `events_logged` 的一列（沒有移除任何 trigger） | `events_logged:<id>: data rewritten` | 協調者 |

這一輪量到的四件事：

1. **M5–M8 是審查之後才有的。** 棘輪的第一版看不到命名空間匯入、預設匯入、動態 `import()`、`require`，也看不到經 barrel 轉出口的名稱。第一輪修正之後，具名匯入 `src/core/delivery/**` 反而漏掉（那個模組還不存在，名稱表裡沒有它的名稱）。兩輪都由協調者讀差異找到，各補一個突變。
2. **C2 第一次是綠的，原因在突變，不在測試。** 第一次放在 `enrich` 之後；那時大型輸出已經離開列、進了 sidecar，截短沒有作用。移到 `ingest()` 開頭才失敗。突變跑出綠燈時，先確認突變到得了它要改的值。
3. **三個入口都不呼叫 `ingestEvent()`**（寫手發現；簡報把 M3 放在那裡是錯的）。它們呼叫 `ingest()`。放在 `ingestEvent()` 的缺陷到不了落盤的列。
4. **`events_logged` 沒有 append-only trigger。** `events` 有 `no_delete_events` 與 `no_update_events_hash`；C4 對 `events_logged` 的 UPDATE 直接成功。對這一層，`scope-change-append-only.test.ts` 是 I2 唯一的防線。

### 切片二：T001 的基準，T021 的 API 與 CLI 兩半（[#999](https://github.com/guan4tou2/REDLOG/pull/999)，提交 `ee9f7c6c`）

`test/delivery/single-exit.test.ts` 記的是今天的現況：哪些檔直接讀證據儲存，每個 API 路由與每個 CLI 子命令是哪一種出口。它第一次執行就通過，所以 RED 是突變。寫手（perch）執行 M1–M13。協調者另外寫三個（C1–C3），自己執行。每個突變之後還原；全部結束時 `git status` 在 `src/` 與 `cli/` 沒有差異。

| 編號 | 突變 | 失敗的斷言 | 執行者 |
|---|---|---|---|
| M1 | 新檔經 barrel 綁定 `queryEvents` | `classify it … (caught by bind queryEvents from src/core/db/events.ts)` | 寫手 |
| M2 | 新檔 `import * as q` 自 `db/event-queries` | `classify it … (caught by unnamed import of …)` | 寫手 |
| M3 | 新檔只有 `FROM events` 的 SQL，沒有匯入任何讀取函式 | `classify it … (caught by SQL over events/events_logged; bind getDB …)` | 寫手 |
| M4 | 掏空 `evidence-chain.ts`，讓它的表項過期 | `stale: delete it — it no longer reads an evidence store` | 寫手 |
| M5 | 新路由 `GET /api/events/dump`，不在表上 | `unlisted route — add it to ROUTES with a label` | 寫手 |
| M6 | 新的 `deliver` 路由，不在 `NOT_YET_THROUGH_DELIVER` | `a deliver route that does not call deliver() … Read primitives its block references directly: queryEvents` | 寫手 |
| M7 | 新的 CLI 子命令 `dump`，不在表上 | `unlisted subcommand — add it to CLI_LABELS with a label` | 寫手 |
| M8 | `status` 改標 `deliver` | `labelled deliver but calls no deliver route (calls: GET /api/status)` | 寫手 |
| M9 | 一個 `exit` 改標 `operator`（審查之前，基準是 14） | `13 exits (baseline 14)` | 寫手 |
| M10 | 路由的判斷換一種寫法：`if (route.startsWith('/api/events/dump') && req.method === 'GET') {` | `line 872 tests the route or the method in a spelling this extraction cannot read: …` | 寫手 |
| M11 | 新增 `src/core/db/zz-probe.ts`，一個匯出函式 | `src/core/db/zz-probe.ts: a module under src/core/db/ that this test has not placed — add it to READ_MODULES, HANDLE_MODULES or NOT_EVIDENCE_STORES` | 寫手 |
| M12 | 一個 `exit` 改標 `operator`（審查之後，基準是 12） | `11 exits (baseline 12)` | 寫手 |
| M13 | 從 `NOT_YET_THROUGH_DELIVER` 拿掉 `GET /api/scope` | `GET /api/scope: a deliver route that does not call deliver() … (none — the read is one call deeper)` | 寫手 |
| C1 | 新增 `src/core/zz-probe.ts`，綁定 `getReadonlyDB` | `src/core/zz-probe.ts: classify it — add an entry to READERS with a role and a one-line why (caught by bind getReadonlyDB from src/core/db/index.ts)` | 協調者 |
| C2 | 路由的判斷用正規表示式：`if (/^\/api\/zz/.exec(route) && req.method === 'GET') {` | `line 535 tests the route or the method in a spelling this extraction cannot read: …` | 協調者 |
| C3 | `chain` 子命令經 `requestRaw` 呼叫 `GET /api/events` | `chain: labelled no-event-content:… but calls a deliver route: GET /api/events` | 協調者 |

C1–C3 一次套上，一次執行：18 個測試裡 3 個失敗、15 個通過，三個失敗各對一個突變。

這一輪量到的四件事：

1. **四個標籤是讀 handler 之後改的，不是讀名稱。** `POST /api/loot/scan` 會寫入：`LootDetector.scan()` 在有比對結果與操作者身分時記一列，標成 `capture`。`GET /api/scope` 的回應帶 `violations`，每一列有目標與指令文字的前 200 個字元，對象是範圍判定不是 `in_scope` 的列，標成 `deliver`（讀程式碼得到的，沒有呼叫這個路由）。`src/core/evidence-content.ts` 是 `operator`，`src/core/http-body-index.ts` 是 `maintenance`。`EXIT_BASELINE` 因此從 14 改成 12。
2. **M10、M11、C3 守的三個洞是審查找到的。** 第一版裡，路由換一種寫法就從表上消失；`src/core/db/` 多一個模組沒有人會問；CLI 經 `requestRaw(` 的呼叫沒有被追。三個都改成失敗，各有一個突變。
3. **協調者的簡報要了一個 `it.todo`，那會讓 CI 失敗。** Vitest 5.1.0 的 JUnit 報告把 todo 算進 `skipped`，skip-baseline gate 會在三個 OS 都擋下這個檔。審查時移除，沒有進到 CI；缺口改記在檔頭。
4. **第四個標籤 `capture` 是協調者加的。** FR-113 的原文只有三個。修訂 S20 記了這一點，以及 `/api/scope` 等擁有者的那個問題。

### 切片 2b：T021 的 IPC 那一半（[#1001](https://github.com/guan4tou2/REDLOG/pull/1001)，提交 `4d81eeb1`）

同一個測試檔多了第三部分：`src/` 底下 166 個 `ipcMain.handle` 頻道，每一個讀過 handler 之後標上 `deliver`（2）、`capture`（6）、`operator`（36）或 `no-event-content`（122）。它也是第一次執行就通過，RED 是突變。寫手執行 M1–M7，協調者執行 C1–C7。每個突變之後還原；全部結束時 `git status` 在 `src/` 與 `cli/` 沒有差異。

| 編號 | 突變 | 失敗的斷言 | 執行者 |
|---|---|---|---|
| M1 | 在既有的檔尾加一個新 handler | `unlisted IPC channel — add it to CHANNELS with a label (deliver, operator, capture, or no-event-content:<reason>)` | 寫手 |
| M2 | `clipboard:readText` 改名成 `clipboard:readTextLegacy` | 新名稱 `unlisted IPC channel — …`，舊名稱 `stale: delete it — no handler answers this channel any more` | 寫手 |
| M3 | 頻道名稱改成常數 `ipcMain.handle(CLIPBOARD_READ, …)` | 收集階段就丟出：`src/main/ipc/clipboard.ts:21: ipcMain.handle with a channel that is not a string literal. …` | 寫手 |
| M4 | `data:executeExportPlan` 改標 `operator` | `data:executeExportPlan: delete it from NOT_YET_THROUGH_DELIVER_IPC — it is no longer a deliver channel`，以及 `IPC_DELIVER_BASELINE` 那一案 | 寫手 |
| M5 | 從 `IPC_READS_WITHOUT_CONTENT` 拿掉 `loot:getCount` | `loot:getCount (src/main/ipc/events.ts:45): labelled no-event-content:… but its block names getLootCount. Label it operator or deliver, or add it to IPC_READS_WITHOUT_CONTENT …` | 寫手 |
| M6 | 在 `events:count` 的 handler 裡加 `+ queryEvents({}).length` | 第一次通過。改成「說明要點名 handler 提到的每一個讀取函式」之後：`events:count: its IPC_READS_WITHOUT_CONTENT entry does not name queryEvents, which its block reads. …` | 寫手 |
| M7 | `src/main/tray.ts` 多一行 `mainWindow?.webContents.send('zz:probe', 1)` | `a push to a window was added, moved or removed. Read which window receives it and what it carries (a plugin or extension host must never be a receiver), then update SEND_SITES` | 寫手 |
| C1 | 新 handler 放在 `src/main` 以外的 `src/core/zz-ipc-probe.ts` | `zz:probe: unlisted IPC channel — add it to CHANNELS with a label (…)` | 協調者 |
| C2 | `events:query` 改標 `no-event-content` | `events:query (src/main/ipc/events.ts:50): labelled no-event-content:… but its block names queryEvents. Label it operator or deliver, or add it to IPC_READS_WITHOUT_CONTENT …` | 協調者 |
| C3 | 表上多一個不存在的頻道 `zz:ghost` | `zz:ghost: stale: delete it — no handler answers this channel any more` | 協調者 |
| C4 | `GET /api/events` 改標 `no-event-content` | 三個斷言：`GET /api/events: delete it from NOT_YET_THROUGH_DELIVER — it is no longer a deliver route`；`GET /api/events: labelled no-event-content:… but its block names queryEvents. …`；`events: labelled deliver but calls no deliver route (calls: GET /api/events)` | 協調者 |
| C5 | 頻道名稱改用雙引號 | 收集階段丟出：`src/main/ipc/events.ts:183: ipcMain.handle with a channel that is not a string literal. …` | 協調者 |
| C6 | 例外說明裡把 `countEvents` 寫成 `countEventsX` | `events:count: its IPC_READS_WITHOUT_CONTENT entry does not name countEvents, which its block reads. …`（用字邊界比對；子字串比對會放過） | 協調者 |
| C7 | 在 `src/core/zz-ipc-probe.ts` 把 `clipboard:readText` 再註冊一次 | `clipboard:readText: registered at src/core/zz-ipc-probe.ts:4 and again at src/main/ipc/clipboard.ts:21` | 協調者 |

這一輪量到的五件事：

1. **三個標籤要往 handler 下面再讀一層才對。** `scope:getLastRecompute` 把最新一列 `system:scope_recomputed` 的整個 `data` 展開回傳，裡面有新標記與解除標記的目標名稱。`terminal:list` 回傳每個窗格正在執行的指令文字。`events:setNote` 回傳它存下的註記。三個都從 `no-event-content` 改成 `operator`。找到的方法：另一個讀者（沒有看過寫手標籤的 Sonnet 子代理）列出每個 handler 回傳什麼，協調者比對兩份，再打開不一致的那幾行。
2. **寫手的第一版留了一份「危險名稱」清單。** 清單以外的讀取函式會通過。改成反過來：標成 `no-event-content` 或 `capture` 的頻道與路由，只要 handler 提到任何讀取函式，就要在例外表寫下它讀什麼、回應為什麼沒有內容（12 個頻道、2 個路由）。
3. **M6 的洞是寫手自己的突變找到的。** 一個已經有例外說明的 handler 再多讀一樣東西，原本不會失敗。
4. **檔頭有一句不是真的。** 第二輪寫「24 個 `webContents.send`」；實際是 7 個，其餘是 preload 的 `ipcRenderer.send`（17）與 `ipcMain.on/once`（15）。更正之後加了 `SEND_SITES`：每個檔的數目固定，多一個就失敗，直到有人讀過它送到哪個視窗。
5. **從 main 推到視窗的訊息不在表上，而且它們帶著事件內容。** `events:new-batch` 推新的列，`terminal:data:<id>` 推終端機輸出。7 個送出點都送到主視窗或 overlay 視窗；整個 `src/` 只建兩個 `BrowserWindow`，沒有 BrowserView、WebContentsView 或 webview（讀程式碼得到的）。

### 切片 3a：T012（[#1000](https://github.com/guan4tou2/REDLOG/pull/1000)，提交 `1a3446e1`）

`src/core/delivery/target.ts` 是新模組，還沒有呼叫者。寫手在同一輪交出實作與測試；協調者沒有看到「測試先失敗」的那一次執行，所以這裡的 RED 也以突變為準。寫手執行 M1–M6，協調者執行 C1、C2。每個突變之後還原。

| 編號 | 突變 | 失敗的案例 | 執行者 |
|---|---|---|---|
| M1 | `no-scope` 回傳 `in-scope` | 5 個：四種 via 在沒有設定範圍的專案各一格，加上只有排除清單的那一格（`expected { relation: 'in-scope', … } to deeply equal { relation: 'unconfirmed', … }`） | 寫手 |
| M2 | 沒有 via 時退回 `targetId`，依據記成 `explicit` | 4 個：沒有 `_ingest` 而列上有目標、不存在的 via 值、`determinedTarget` 對它們回 null、來源列不被理解 | 寫手 |
| M3 | 跳過衍生列那一步 | 5 個，包含真實列的那一案（pipeline 衍生的 companion 取來源列的答案） | 寫手 |
| M4 | 來源列再往上追一層 | 1 個：`a derived row whose source is itself derived takes that source own fields, with no second hop` | 寫手 |
| M5 | `excluded` 對應成 `in-scope` | 5 個：四種 via 在排除清單上各一格，加上只有排除清單的那一格 | 寫手 |
| M6 | 真實列的測試檔：第一案的範圍從主機本身改成另一個位址 | 1 個：`ssh to an in-scope host: start and end are in scope, by the extractor` | 寫手 |
| C1 | 拿掉「producer 是 `derived`」的檢查，只要有 `_causes` 就取來源列 | `a row that is not derived but has _causes is not a derivation, and sourceOf is never asked` | 協調者 |
| C2 | via 是 `none` 而列上有目標時，把目標當成判定出來的 | `via none with a target on the row: the via decides, and it says none` | 協調者 |

C1、C2 一次套上，一次執行：2 個失敗、41 個通過、3 個預期失敗。

這一輪量到的四件事：

1. **協調者在 S19 寫的推論是錯的。** 那則註記說互動工作階段的輸出列會以 `command` 承接指令的目標。寫手讓真的 `ingest()` 跑過錄製器送出的形狀：`session_start` 帶指令文字，得到 `extracted`；`session_output` 與 `session_end` 不帶指令也不帶目標，存下來是 `target_via: none`、`target_id` 是 NULL。協調者讀 `hooks/redlog-session.py` 確認這兩種事件的內容。`tasks.md` 的 T012 更正了；在 T061 改 `ingest()` 之前，這些列屬於「沒有判定出目標」。
2. **在這一輪跑過的形狀裡，`command` 這個 via 只出現在一種列上：** 背景工作晚到的 `command_output`。
3. **`ssh -J me@jump.mine admin@10.0.0.9` 被歸到跳板 `jump.mine`。** 抽取器取第一個 `@`。這也是 T061 的。
4. **三個案例是 `it.fails`，不是略過：** T060 的一案（FR-101 規則 6：只有位址的列對上只有名稱的範圍），T061 的兩案（工作階段輸出、`ssh -J`）。協調者的簡報原本把 T060 那一案寫成另一條規則，寫手換成規則 6，審查時改了標題與註解。`it.fails` 在報告裡算通過，功能做好時會轉成失敗，提醒把它翻過來。

### 切片 3b：T011 的前半（[#1003](https://github.com/guan4tou2/REDLOG/pull/1003)，提交 `fb55b81b`）

`operationKey`（`src/core/activity-projection.ts`）與 `src/core/delivery/selectors.ts` 是新的，還沒有呼叫者。寫手在同一輪交出實作與測試，所以 RED 以突變為準。寫手第一輪執行 M1–M9，審查之後執行 R1–R5；協調者第一輪執行 16 個，審查之後 4 個。每個突變之後還原。

| 編號 | 突變 | 失敗的案例 | 執行者 |
|---|---|---|---|
| M1 | 指令的鍵改回 `activityKey` 的 `command` 那一支 | 5 個，含 `gives command_start, command_end and command_output of one command_id one key` 與三個底線案例（`do-not-export.ts` 今天扣得下的） | 寫手 |
| M2 | `ws_message` 從 HTTP 那一組拿掉 | 3 個，含 `gives every row of one flow one key` | 寫手 |
| M3 | 工具呼叫的鍵不含 AI 工作階段 | 4 個，含 `keeps the same tool_use_id in another AI session out of the operation` | 寫手 |
| M4 | 時間界的 `to` 不含端點 | `covers a row exactly at to` | 寫手 |
| M5 | 時間區間型選擇器只排除標記，涵蓋 `system:*` | 3 個：`terminal`、`producer`、`host` 各一案 | 寫手 |
| M6 | `parseSelector` 接受不認識的鍵 | 2 個：`refuses a key the shape does not list` 與它在 `command_id` 上的那一案 | 寫手 |
| M7 | `host` 在時間界內回 `does-not-cover` | `answers cannot-tell for a row inside the bounds` | 寫手 |
| M8 | `parseMark` 接受 `v: 2` | 2 個：`refuses a version it does not know, and still says which rows it was about` 與 `reports the selector when the envelope is not understood but the selector is` | 寫手 |
| M9 | `command_id` 選擇器只比對欄位，不問那一列是不是指令的列 | 2 個：`does not cover a non-shell row that carries the same command_id`、`does not cover a command_boundary row of the same command` | 寫手 |
| C2 | 帶 `command_id` 的 shell 列一律算那一筆指令，不看 subtype | 2 個：`makes a command_boundary row an operation of its own, as it is today`、`does not cover a command_boundary row of the same command` | 協調者 |
| C3 | `flow_ids` 選擇器不涵蓋標記與 `system:*` | `covers a marker that carries the flow id` | 協調者 |
| C4 | 時間界的 `from` 不含端點 | `covers a row exactly at from` | 協調者 |
| C5 | `ai_session` 接受 `to: null` | `refuses an ai_session whose to is null` | 協調者 |
| C6 | `ids` 回傳呼叫者給的那個陣列 | `returns a fresh object, not the one it was given` | 協調者 |
| C8 | 註記的版本讀不懂時連選擇器也丟掉 | 2 個：M8 的那兩案 | 協調者 |
| C10 | HTTP 往返的鍵拿掉 `source` | 6 個：`activityKey is unchanged by this slice` 的六種 HTTP 列 | 協調者 |
| C12 | `producer` 選擇器讀 `data.producer`，不讀 `_ingest.producer` | `covers a row whose ingest stamp names that producer, inside the bounds` | 協調者 |
| C11 | `host` 對標記與 `system:*` 也回「無法判斷」 | `host answers does-not-cover rather than cannot-tell` | 協調者 |
| C15 | `terminal` 接受缺少 `to` | `refuses a terminal with no to` | 協調者 |
| C16 | 加鹽雜湊接受大寫 | `refuses a hash in upper case` | 協調者 |
| C18 | 訊息列也沿用 `activityKey` 的鍵 | `gives two messages of one transcript different keys` | 協調者 |
| C9a | `producer` 選擇器不看時間界 | **沒有案例失敗** | 協調者 |
| C9b | `ai_session` 選擇器不看時間界 | **沒有案例失敗** | 協調者 |
| C19 | 指令的鍵把 `command_id` 轉成小寫 | **沒有案例失敗** | 協調者 |
| C7 | `isPlainObject` 把陣列也當成物件 | 沒有案例失敗。協調者判為等價：陣列沒有 `t` 欄位，過不了任何一個形狀的檢查 | 協調者 |
| R1–R3 | `producer`、`ai_session`、`host` 各自不看時間界（審查之後） | 各 2 個：`<型別>: a row one millisecond before from answers does-not-cover` 與 `… after to …`；`host` 另加 `answers does-not-cover outside the bounds` | 寫手、協調者 |
| R4、R5 | 指令的鍵把 `command_id` 轉小寫、去掉前後空白 | `keeps two command ids that differ only in case apart`、`keeps two command ids that differ only by surrounding whitespace apart` | 寫手、協調者 |

協調者的 16 個分兩批執行。第一批（C2、C3、C4、C5、C6、C8、C10、C12）一次套上：15 個案例失敗、134 個通過。第二批（C7、C9a、C9b、C11、C15、C16、C18、C19）一次套上：4 個失敗、145 個通過，其中 4 個突變沒有對應的失敗。審查之後協調者把三個時間界的突變與「去空白再轉小寫」一次套上：9 個失敗、158 個通過。

這一輪量到的四件事：

1. **協調者的突變找到兩個洞。** 時間界的四個邊界案例全部用 `terminal` 選擇器寫，另外三種時間區間型只測「在界內」，所以 C9a、C9b 沒有被發現；id 的大小寫與空白沒有任何案例，所以 C19 沒有被發現。審查之後補上：四種型別乘四個位置的表，以及 `command_id`、`flow_id`、`tool_use_id` 各自「只差大小寫」「只差空白」的案例。
2. **協調者的簡報錯兩處**，寫手回報、協調者開檔確認。`operationKey` 不能重用 `activityKey` 裡提出來的那個 `shell` 判斷：它還要認得 `activityKey` 配不成對的指令列。`operationKey` 與 `parseSelector` 不需要 allowlist：`selectors.ts` 用到它們。
3. **審查改的四處**：`Mark` 型別少了 `parseMark` 會回傳的 `note`；`activityKey` 裡一句不成立的註解（說 `operationKey` 重用同一個判斷）；`isMarkerOrSystem` 的說明多寫了沒有依據的「與 `role: annotation`」；檔頭少一句「這條規則比條文窄」。
4. **讀寫入端得到的事實，記在 spec 修訂 S21**：`hooks/redlog-relay.py` 寫的 `command_output` 只帶 `command_id`，不帶 `shell` 與 `terminalId`；`src/core/interrupted-commands.ts` 寫的 `command_boundary` 帶 `command_id`，不在指令的四個 subtype 裡；shell hook 的 `capture_stopped`、`capture_resumed` 有 `session_id` 欄位，裝的是終端機的 shell 工作階段，不是 AI 的對話。

### 切片 3c：T011 的後半，T003、T023、T024 的格（[#1004](https://github.com/guan4tou2/REDLOG/pull/1004)，提交 `a2354c57`）

`src/core/delivery/state.ts` 是新檔，`resolveMarks` 與 `deliveryOf` 還沒有呼叫者。RED 同樣以突變為準。寫手第一輪執行 M1–M22，審查之後執行 R1–R8；協調者對第一輪的測試執行 13 個（一次一個，各執行一次兩個測試檔），審查之後重跑沒被殺死的 8 個。

寫手的 M1–M22 各有至少一個案例失敗：

| 編號 | 突變 | 失敗的案例（第一個） |
|---|---|---|
| M1 | 不檢查已清除 | `cleared beats a deliver mark on the same row` |
| M2 | `withhold` 只套到選擇器涵蓋的列 | `marking command_end only withholds the whole command` |
| M3 | 最新一筆是 `clear` 時往回找前一筆 | `a clear on q1 leaves no row excluded` |
| M4 | `deliver` 套到整筆操作 | `then deliver on A: A is delivered, B is its own scope answer` |
| M5 | 「最新」看陣列位置，不看 `order` | `order decides, not the array position` |
| M6 | 讀不懂、但選擇器讀得懂的註記被忽略 | `an unknown mark version whose selector is readable asks about the operations it touches` |
| M7 | 選擇器讀不懂的註記不碰任何操作 | `a mark whose selector is not understood asks about every command, HTTP, tool and message row` |
| M8、M9 | 「無法判斷」當成不涵蓋、當成涵蓋 | `a host selector asks about the operations inside its bounds, whatever its decision`（兩個突變同一案） |
| M10 | 推導列有來源時仍依自己的欄位判 | `a cleared command: the derived row is withheld as cleared` |
| M11 | 沒有來源的推導列適用「`system:*` 一律交付」 | `a scope verdict row whose source is a system:* row is judged by its own target` |
| M12 | 來源列再往上追一層 | `two hops: the outer row takes the middle row's own answer, not the command's` |
| M13 | 範圍外的 `dns` → `withhold` | `an out-of-scope DNS row is asked about` |
| M14 | 「這次包含範圍外」也交付範圍外的 `dns` | `an out-of-scope dns_query stays asked about when this export includes out-of-scope rows` |
| M15 | 「這次包含範圍外」也交付無法確認與沒有目標的列 | `including out-of-scope rows does not answer an unconfirmed row` |
| M16 | 無法確認 → `deliver`／`in-scope` | `no mark and no target: asked about` |
| M17 | 不補上操作的終端機 | `the terminal of an operation: a terminal selector that contains only an output chunk excludes the command` |
| M18 | 沒看過的列 → `none` | `effectOn of a row that was not given to resolveMarks is ask` |
| M19、M21 | 推導列自己的 `deliver` 先於來源的 `withhold`；拿掉來源的 `withhold` 那一步 | `a withheld command takes a derived row that has an earlier deliver mark of its own`（兩個突變同兩案） |
| M20 | 拿掉標記與 `system:*` 的那一格 | `a marker row with an out-of-scope target is delivered` |
| M22 | producer 是 `in-process` 的範圍判定列不算推導列 | `a scope verdict row whose source is a system:* row is judged by its own target` |

協調者的 13 個，對第一輪的測試：

| 編號 | 突變 | 第一輪 | 審查之後 |
|---|---|---|---|
| C5 | 套不上的註記 → `withhold`，不是 `ask` | `effectOn of a row that was not given to resolveMarks is ask` 失敗 | — |
| C17 | 「無法判斷的選擇器」每筆操作計一次，不是每筆註記 | `a host selector asks about the operations inside its bounds, whatever its decision` 失敗 | — |
| C20 | 有來源的推導列不檢查自己已清除 | `the derived row itself cleared: withheld as cleared whatever the command is` 失敗 | — |
| C23 | 選擇器無法判斷的 `clear` 當成 `clear` | C17 的那一案失敗 | — |
| C2 | 選擇器讀不懂的註記不取代已經生效的註記 | **沒有案例失敗** | `a null-selector mark at a later order replaces an understood withhold` |
| C3 | 選擇器讀不懂的註記不論 `order` 一律取代 | **沒有案例失敗** | `a null-selector mark at an earlier order does not replace a later deliver` |
| C6 | 每一列 `dns` 都待確認，範圍內的也是 | **沒有案例失敗** | `an in-scope DNS row is delivered` |
| C9 | 推導列自己的「套不上」那一步拿掉 | **沒有案例失敗** | `a mark of an unknown version naming the derived row asks about it, and leaves the command alone` |
| C11 | 來源是 `system:*` 時照樣承接 | **沒有案例失敗** | `a scope verdict row whose source is a system:* row is judged by its own target` |
| C14 | 補上的終端機取自全部的列，不是同一筆操作 | **沒有案例失敗** | `the terminal filled in is the row's own operation's, not another command's` |
| C21 | 範圍判定列不承接來源的 `withhold` | **沒有案例失敗** | `a scope verdict row whose source command is withheld is withheld with it` |
| C22 | 來源列判定時不理會「這次包含範圍外」 | **沒有案例失敗** | `a derived row of an out-of-scope command is included when this export includes out-of-scope rows` |
| C15 | 操作的終端機取最晚一列，不是最早一列 | **沒有案例失敗** | 沒有補案例：只有同一筆指令的列對終端機說法不一時才有差別，沒有任何寫入端寫出這種列 |

這一輪量到的五件事：

1. **寫手的 22 個突變全部有案例失敗，協調者的 13 個裡 9 個沒有。** 寫手的突變清單來自簡報，測試也照著那份清單寫；簡報沒有列到的分支沒有案例。八個洞在審查補上，`state.ts` 的程式碼一行沒有改（只改註解）。
2. **兩個既有的案例，資料讓突變看不出差別。** 「來源是 `system:*` 的判定列依自己的目標」那一案，手建的摘要列帶了一個範圍外的目標，承接它與不承接它答案相同；真的摘要列沒有目標（`scope-recompute-run.ts` 寫入時不給 `targetId`），改成沒有。「重算寫的判定列承接來源」那一案，來源在範圍內，承接的結果與「`system:*` 一律交付」相同；另加一案，來源被扣下。
3. **情境 7 的資料與標題不符。** 標「另一個 AI 工作階段」的那一列改的是擷取工作階段，`data.session_id` 沒有變。改成兩列各測一件。
4. **寫手自己回報的一次空突變**：M3 第一次的替換前後文字相同，全部通過；重寫之後 8 個案例失敗。
5. **走真的 `ingest()` 的那一案**：`ssh -D 1080 admin@10.0.0.5` 的 `command_start`。測試從 SQLite 讀回來斷言：有一列 `_ingest.producer` 是 `derived`、`_causes[0]` 是指令列的 id；指令被扣下時兩列都是 `operator-excluded`，撤回之後兩列都是 `deliver`／`in-scope`。寫手回報那一列是 `pivot`／`socks_up`；subtype 測試沒有斷言。

審查另改四處註解：`scopeState` 說標記與 `system:*` 一律交付是因為 FR-002，條文沒有這個理由；三處說範圍外的 DNS 待確認是因為「它是證據，不是被操作的對象」，條文把這個理由給的是樞紐主機（R17），不是 DNS。

### 切片 4a：T013 的純核心，T005、T009 的格（[#1006](https://github.com/guan4tou2/REDLOG/pull/1006)，提交 `98100347`）

`src/core/delivery/deliver.ts` 是新檔，`deliver` 還沒有呼叫者。RED 同樣以突變為準。寫手第一輪執行 M1–M19，審查之後執行 R1–R7；協調者對第一輪的測試執行 14 個（一次一個，各執行一次 `deliver.test.ts` 與 `unknown-data.test.ts`），審查之後重跑沒被殺死的 6 個。

寫手的 M1–M19 各有至少一個案例失敗：

| 編號 | 突變 | 失敗的案例（第一個） |
|---|---|---|
| M1 | `ask` 計為 `outOfScope`（FR-093 的第一個突變） | `an unknown version (v: 2) with a readable selector asks about the rows it names` |
| M2 | `ask` 計為 `operatorExcluded`（FR-093 的第二個突變） | 同一案 |
| M3 | `ask` 當成交付的列產出 | 同一案 |
| M4 | 不問 `deliveryOf`，每一列都交付 | 同一案 |
| M5 | `includeOutOfScope` 一律傳 `false` | `included-this-export` |
| M6 | `includeOutOfScope` 一律傳 `true` | `leaves in the order given, and the summary is the last item and appears once` |
| M7 | 被扣下的 logged 列也產生 stub | `a withheld logged row yields no item and is counted under tiers.logged` |
| M8 | 被扣下的 chained 列什麼都不產生 | M1 的那一案（27 個案例失敗） |
| M9 | stub 是 `{ ...row, kind: 'stub', withheld }` | `operator-excluded` |
| M10 | `includedOutOfScope` 計每一列交付的列 | `moves exactly the out-of-scope rows, and nothing else` |
| M11 | 每個計數都記在 `tiers.chained` | M7 的那一案 |
| M12 | `sourceOf` 一律回答 `undefined` | `every withheld reason equals the number of rows the state gives that reason` |
| M13 | 交給 `resolveMarks` 的註記是空的 | M1 的那一案（14 個案例失敗） |
| M14 | 交給 `resolveMarks` 的是要交付的列，不是 `snapshot` | `a terminal mark reaches a command row through an output chunk that is only in snapshot` |
| M15 | `isCleared` 換成 `() => false` | `cleared` |
| M16 | 交付的理由一律 `in-scope` | `answer: an ids deliver mark on an out-of-scope row` |
| M17 | 摘要第一個產出 | M1 的那一案（20 個案例失敗） |
| M18 | `summary.marks` 是一個全 0 的新物件 | M1 的那一案（7 個案例失敗） |
| M19 | `delivered` 只計 chained | `a delivered logged row is yielded and counted under tiers.logged.delivered` |

協調者的 14 個，對第一輪的測試：

| 編號 | 突變 | 第一輪 | 審查之後 |
|---|---|---|---|
| C1 | `ask` 計為 `outOfScope` | `an unknown version (v: 2) with a readable selector asks about the rows it names` 失敗（18 個案例） | — |
| C4 | stub 的 `prevHash` 抄自 `hash` | `operator-excluded` 失敗 | — |
| C6 | 交付的列是淺複製，不是原物件 | `in-scope` 失敗 | — |
| C7 | `sourceOf` 只從要交付的列回答 | `a derived row whose source is only in snapshot takes the source’s withhold` 失敗 | — |
| C13 | 交付的列同時計進扣下 | C1 的那一案失敗 | — |
| C16 | 被扣下的 logged 列在它的理由下計兩次 | `a withheld logged row yields no item and is counted under tiers.logged` 失敗 | — |
| C17 | `includedOutOfScope` 只計 chained 的列 | `moves exactly the out-of-scope rows, and nothing else` 失敗 | — |
| C19 | 沒有列時不產出摘要 | `an empty request yields only a summary of zeros` 失敗 | — |
| C2 | stub 全部留到最後一列之後、摘要之前才產出 | **沒有案例失敗** | `interleaves rows and stubs in the order given` |
| C5 | `includedOutOfScope` 把 `answer` 也算進去 | **沒有案例失敗** | `moves exactly the out-of-scope rows, and nothing else` |
| C8 | 扣下的合計只計 chained 那一層 | **沒有案例失敗** | `every withheld reason equals the number of rows the state gives that reason` |
| C12 | 被扣下的 logged 列讓串流提早結束 | **沒有案例失敗** | `a withheld logged row in the middle of the stream leaves no gap` |
| C15 | `rows` 在產出第一個項目前整批讀進陣列 | **沒有案例失敗** | `reads rows one row at a time, so a writer can stream a selection` |
| C18 | 合計漏掉 `cleared` | **沒有案例失敗** | `every withheld reason equals the number of rows the state gives that reason` |

這一輪量到的五件事：

1. **寫手的 19 個突變全部有案例失敗，協調者的 14 個裡 6 個沒有。** 與切片 3c 同一個形狀：寫手的突變清單來自簡報，簡報沒有列到的分支沒有案例。六個洞在審查補上（五個新案例或新斷言），`deliver.ts` 的程式行沒有改，只改註解。
2. **混合表缺了簡報要的列。** 四種扣下理由裡三種沒有 logged 的列，所以「合計等於兩層相加」那一案是拿一個數字跟它自己加 0 比；表裡也沒有 `answer` 的列，所以 `includedOutOfScope` 把每一列「不是 `in-scope`」的交付都算進去也會通過。審查之後表裡每一種結果兩層各有一列，並斷言 `tiers.chained.withheld` 與 `tiers.logged.withheld` 的四個計數都大於 0。
3. **簡報錯一處，寫手回報，協調者開檔確認。** 簡報要寫手把 `deliver.ts#deliver` 加進 `scripts/architecture-allowlist.json`。`verify:architecture` 以識別字名稱比對引用，`deliver` 在 `TerminalView.tsx`、`EventContentReader.tsx`、`throttledRead.ts` 已經是區域名稱，所以這個沒有呼叫者的匯出不會被回報，加進去的那一項反而被 gate 要求刪掉。allowlist 是 12 → 10，不是簡報寫的 12 → 11。gate 看不到 `deliver` 有沒有呼叫者。
4. **註解多寫了條文沒有的話，四處。** 標頭把 `out-of-scope` 說成操作者做的決定；說 stub「正好」四個鍵（這個串流的 stub 另帶一個 `kind` 標籤）；給 stub 一個條文沒有的目的；測試裡把範圍外的 `dns` 列稱為「FR-021 的第四列」。全部換成協調者給的原文。
5. **FR-093 的兩個突變（T009）**：寫手兩個都執行（M1、M2），協調者只執行第一個（C1）。兩個都由同一案擋下。

### 切片 4b：T013 的過渡遮蔽步驟，plan D33（[#1009](https://github.com/guan4tou2/REDLOG/pull/1009)，提交 `d30673ca` 與 `6b11dbea`；取代 [#1007](https://github.com/guan4tou2/REDLOG/pull/1007) 的 `3919db27`）

`src/core/delivery/transitional-mask.ts` 是新檔；`deliver` 的請求多一個 `replacementsOf`，交付的列與摘要多一個 `redacted`。`deliver` 仍然沒有呼叫者。RED 以突變為準。寫手執行 brief 指定的 M1–M13，審查之後補了 6 個案例；協調者對第一輪的測試執行 10 個（一次一個，各執行一次 `transitional-mask.test.ts`、`deliver.test.ts`、`unknown-data.test.ts`，當時共 69 個案例），審查之後重跑沒有案例失敗的 3 個（75 個案例）。

寫手回報 M1–M13 各有至少一個案例失敗。這張表抄自寫手的報告，協調者沒有重跑這 13 個：

| 編號 | 突變 | 失敗的案例（第一個） |
|---|---|---|
| M1 | `applyReplacements` 一律原樣回傳、`changed: false` | `a replacement is in the yielded row, the input is untouched, and only that row is redacted`（26 個案例） |
| M2 | 替代值直接指派到 `row.data` | `is assigned on a copy of data; the input is untouched` |
| M3 | 被替換欄位的 `*_ref` 不刪 | `replacing request_body deletes request_body_ref and keeps the other pointers` |
| M4 | 只要有替換，就刪掉列上每一個 body 指標 | 同一案 |
| M5 | 替換 `stdout` 時不刪 `output_body`／`output_body_ref` | `replacing stdout also deletes output_body and output_body_ref` |
| M6 | 只要有替換，就刪 `output_body`／`output_body_ref` | `replacing request_body deletes request_body_ref and keeps the other pointers` |
| M7 | 保留 `rowId` | `a row with a rowId leaves without it, its data the same object, and is not changed` |
| M8 | 回傳的列是另一個物件就算 `changed` | 同一案 |
| M9 | `deliver` 的 `redacted` 一律 `false` | `a replacement is in the yielded row, the input is untouched, and only that row is redacted` |
| M10 | `summary.redacted` 計每一筆交付的列 | `a rowId is dropped from the yielded row, and that alone is not redacted` |
| M11 | `replacementsOf` 在 `deliveryOf` 之前、對每一列都問 | `` `replacementsOf` is asked once for each delivered row, and for no other `` |
| M12 | 產出原列，丟掉遮蔽後的列 | `a replacement is in the yielded row, the input is untouched, and only that row is redacted` |
| M13 | 列上沒有的欄位不指派替代值 | `for a field the row does not have is added` |

協調者的 10 個：

| 編號 | 突變 | 第一輪的測試 | 補上之後失敗的案例 |
|---|---|---|---|
| G1 | 只指派第一個替代值 | **沒有案例失敗** | `every replacement is assigned, in the given key order`（4 個案例） |
| G2 | 只有第一個被替換的欄位失去指標 | **沒有案例失敗** | `every replaced field loses its own pointer, and an unreplaced field keeps its, in the given key order`（2 個） |
| G3 | 「是不是輸出欄位」只看第一個被替換的欄位 | **沒有案例失敗** | `an output field that is not the first replacement still takes output_body with it, in the given key order`（1 個） |
| G4 | 指標設成 `undefined`，不刪鍵 | `replacing request_body deletes request_body_ref and keeps the other pointers`（12 個） | — |
| G5 | 沒有變更的列保留 `rowId` | `a rowId is dropped from the yielded row, and that alone is not redacted`（3 個） | — |
| G6 | 有變更的列保留 `rowId` | `drops the rowId of a row it changed`（2 個） | — |
| G8 | 替換 `stderr` 時不刪 `output_body` | `replacing stderr also deletes output_body and output_body_ref`（1 個） | — |
| G9 | `summary.redacted` 把只失去 `rowId` 的列算進去 | `a rowId is dropped from the yielded row, and that alone is not redacted`（1 個） | — |
| G10 | 只失去 `rowId` 的列，項目的 `redacted` 是 `true` | 同一案（1 個） | — |
| G11 | 以固定的 id 問 `replacementsOf` | `a replacement is in the yielded row, the input is untouched, and only that row is redacted`（2 個） | — |

編號 G7 沒有使用。

這一片發現的事：

1. **第一輪的測試沒有任何案例一次替換一列的兩個欄位。** G1、G2、G3 是同一個洞：三處迴圈各只做第一圈，69 個案例全部通過。審查補了一組 `more than one replaced field`：3 個斷言各以兩種鍵順序執行，共 6 個案例。三個突變各有案例失敗。
2. **brief 的一處預期不成立，寫手回報，協調者開檔確認。** brief 要等價案例讓三列都經真正的 `sanitize()`。`sanitize()` 只經 `eventById` 讀上鏈的表（`FROM events`），`sanitized_events` 也只有它一個寫入者（`sanitize.ts:135`）；`scanner:http_response` 在 `LOGGED_TIER`（`event-write.ts:84`）。所以 logged 層的列今天得不到替代值。等價案例直接寫入那一列的 `sanitized_events` 來比較兩個函式，並斷言 `sanitize()` 套用的是 2 列中的 1 列。這一片沒有改變這件事；記在 spec 修訂 S24。
3. **等價的證明方式。** 一個案例以真正的 `ingest()` 存三列（一筆經真正的 `sanitize()` 遮過的指令、一筆 HTTP 回應、一筆沒有遮過的指令），逐列比較 `applyReplacements(row, getSanitizedFields(id)).row` 與 `redactEventForExport(row)`：相等。那個檔案以 `requires('better-sqlite3')` 取得資料庫。
4. 一句測試註解寫錯鍵名，換成協調者給的原文。
5. 讀程式看到、沒有執行的一件事：bundle 自己的替代值交換（`bundle-export.ts` 約 360–368 行）不刪被替換欄位的 `*_ref`，之後從同一份資料收集要複製的 body 指標（約 389–396 行）。若成立，操作者遮過的欄位，原始 body 仍會進 bundle 的 `http-bodies/`。記在 tasks T014 的註記；另提了一項確認工作給擁有者。
6. **秘密掃描標記了測試 fixture，PR 換了一個。** #1007 的「GitGuardian Security Checks」失敗：`deliver.test.ts` 兩行、`transitional-mask.test.ts` 一行有 `curl -u <帳號>:<密碼>` 的形狀。值是編的，位址是私有網段。那三個案例需要的只是一個文字會被替換的指令，不需要憑證，所以把指令換成沒有那個形狀的（5 行原文替換，寫手做，協調者核對 diff 正好 5 行）。這個掃描逐提交讀 PR 的歷史，補一個提交清不掉；沒有改寫歷史、沒有 force-push：以修正後的樹建一個父提交是 `main` 的新提交 `d30673ca`，開 #1009，關閉 #1007（它的提交留在那裡可讀）。brief 沒有寫「fixture 不放憑證形狀的字面值」，這條規則之前已經記過，這次沒有帶進 brief。同一個檔的等價案例還留著兩個秘密形狀的值（AWS 文件的範例金鑰、`Bearer` 加一個重複的單字），它們是那個案例要遮蔽的內容；掃描在 `d30673ca` 上沒有標記它們。
7. **Windows 的那一格擋下一個收尾順序。** #1009 在 `d30673ca` 上的 `unit (windows-latest)` 失敗 1 個案例（其餘 10,077 個通過）：等價案例收尾時 `EBUSY: resource busy or locked, unlink …\http-body-index.db`。那個案例經 `ingest()` 寫入一列 HTTP 回應，因此在專案資料庫旁開了 `http-body-index.db`；`closeDB()` 不關它，Windows 不讓刪除含有開啟中檔案的目錄。macOS 與 ubuntu 可以刪，所以本機與另外兩格都通過。修正是提交 `6b11dbea`（只動測試檔，6 行）：收尾時先呼叫 `closeHttpBodyIndex()`。協調者在 macOS 量過一次，各執行一次那個測試檔：移除目錄之前，vitest worker 沒有這個呼叫時開著 `http-body-index.db`、它的 `-wal` 與 `-shm`，有這個呼叫時一個都沒有。Windows 上刪不刪得掉由 CI 驗證。同一件事 2026-11-15 修過兩次（`dad105ca`、`dc3a53ba`），規則當時記過，這次同樣沒有帶進 brief，審查也沒有查；現在寫進寫手的規則檔。

### 切片 4c：`resolveMarks` 的索引，T011、T013 的成本（[#1008](https://github.com/guan4tou2/REDLOG/pull/1008)，提交 `d0f7b350`）

這一片只改「怎麼算」，不改「算出什麼」。`selectors.ts` 多 `indexRows` 與 `candidateRows`；`resolveMarks` 對 `ids`、`flow_ids`、`command_id` 三種選擇器只問索引找到的列。改之前的函式原樣留在 `test/delivery/helpers/resolve-marks-reference.ts`，協調者把它的函式本體與三個輔助函式和 `98100347` 逐行 diff：相同。`test/delivery/` 既有的預期值沒有一個被改。

寫手回報 N1–N13 的結果。這張表抄自寫手的報告，協調者沒有重跑這 13 個：

| 編號 | 突變 | 結果 |
|---|---|---|
| N1 | `ids` 的候選是全部的列 | 成本案例 `50 ids marks of one id each` 失敗 |
| N2 | `flow_ids` 的候選是全部的列 | 成本案例失敗 |
| N3 | `command_id` 的候選是全部的列 | 成本案例失敗 |
| N4 | `terminal` 的候選只有自己帶 `terminalId` 的列 | `a terminal mark covers the output chunks that carry no terminalId` |
| N5 | `ids` 只取每個 id 的第一列 | `ids: both rows of a repeated row id` |
| N6 | `host` 沒有候選 | `` a `host` selector asks about the operations inside its bounds, whatever its decision `` |
| N7 | `byFlowId` 以 `String(flow_id)` 為鍵 | `leaves a row whose flow_id is not a string out of every byFlowId list` |
| N8 | 問選擇器的是列本身，不是補上終端機的列 | `the terminal filled in is the row's own operation's, not another command's` |
| N9 | 「無法判斷」從整筆註記計，不從碰到的操作計 | `agrees on 300 seeds`（只有這一案） |
| N10 | 比較順序用 `>=`，不用 `>` | **沒有案例失敗；等價**：同一份註記清單裡 `order` 不重複，一筆註記不會和自己比 |
| N11 | 無法解析的選擇器每碰一列計一次 | `selectorsUnresolvable stays at 1` |
| N12 | 等價測試拿索引版和自己比 | `the plain version, for scale, reads the whole table for each mark`；掃描對照檔原始碼的那一案擋不住 import 被換掉 |
| N13 | 拿掉 `lastOfId` 的檢查，每個候選都寫入 | `agrees on 300 seeds` |

協調者的 12 個（一次一個，各執行一次 `state.test.ts`、`selectors.test.ts`、`resolve-marks-equivalence.test.ts`，共 216 個案例）：

| 編號 | 突變 | 結果（第一個失敗的案例） |
|---|---|---|
| H1 | `ids` 的候選是全部的列 | `ids: the rows of each id`（5 個案例） |
| H2 | 每個候選都算碰到它的操作，不管選擇器答什麼 | `` a `terminal` mark whose bounds include a `system:*` row does not withhold it ``（2 個） |
| H3 | 重複的 id 或 flow id 把列產出兩次 | `ids: a row appears once when the selector repeats its id`（2 個） |
| H5 | 一筆操作的列以反向順序入索引 | `puts two rows of one command in one byOperation list, in input order`（2 個） |
| H6 | 由 id 的第一列寫入結果，不是最後一列 | `agrees on 300 seeds`（1 個） |
| H10 | `producer` 沒有候選 | `producer: every row, in input order`（3 個） |
| H13 | 每筆註記共用一張涵蓋表 | `agrees on 300 seeds`（1 個） |
| H14 | 每筆註記共用一個「碰到的操作」集合 | `` a withheld command takes a derived row that has a later `deliver` mark of its own ``（3 個） |
| H15 | 問選擇器時補上的是另一筆操作的終端機 | `agrees on 300 seeds`（2 個） |
| H16 | 列不是它那個 id 的最後一列時，不計「無法判斷」 | **沒有案例失敗** |
| H17 | `byFlowId` 也把不是字串的 `flow_id` 以字串形式入索引 | `leaves a row whose flow_id is not a string out of every byFlowId list`（2 個） |
| H18 | `command_id` 的候選以沒有加前綴的 id 查 | `command_id: the rows of the command, and not a scanner row with the same command_id`（4 個） |

編號 H4、H7–H9、H11、H12 沒有使用。H10 第一次沒有套用成功（定位用的字串在檔案裡出現兩次），換成較長的定位字串後重跑，上表是重跑的結果。

這一片發現的事：

1. **brief 漏了重複 id 的表，寫手發現。** 舊函式以 id 記每一列的涵蓋結果；兩個列物件共用一個 id 時，最後走到的那一列決定結果，包括用 `does-not-cover` 蓋掉前一列的答案。只記「不是 `does-not-cover`」的寫法會改變這種表的答案。寫手加 `lastOfId` 保留原行為。資料庫不會產生兩列同 id；這一片承諾的是答案一個都不變，所以保留。
2. **H16 沒有案例擋下。** 它只在重複 id 的表上有差別，而且只差在「無法判斷」的計數。沒有補案例，記在這裡。
3. **產生器不讀時鐘、不用 `Math.random`。** 300 個種子各產生一張表與一份註記清單；另一個案例斷言產生器確實產生過七種選擇器各自碰到操作、四種效果、一次「無法判斷」、讀不懂的註記、空的選擇器與重複 id 的表。沒有這一案，等價測試可能只比了空的註記清單。
4. **剩下的成本在有時間界的四種選擇器。** `terminal`、`ai_session`、`producer`、`host` 仍然每筆註記問每一列。數字在 GREEN。

### 切片 5：T001 的序列化呼叫點掃描（[#1010](https://github.com/guan4tou2/REDLOG/pull/1010)，提交 `14d767df`）

只加一個測試檔 `test/delivery/serializer-sites.test.ts`，`src/` 沒有變。它是量測加一張表，沒有「舊行為」可以紅；RED 以突變為準：把表或掃描改錯，看哪一個案例失敗。

寫手對表做 4 個改動，各有案例失敗（抄自寫手的報告，協調者的 K 系列涵蓋同樣四種）：改一個數量、刪一筆、加一筆沒有呼叫點的檔、改基準。

協調者的 11 個（一次一個，各執行一次這個測試檔，6 個案例）：

| 編號 | 突變 | 失敗的案例 |
|---|---|---|
| K1 | 在沒有條目的檔加一個呼叫（`src/core/delivery/target.ts`） | `both directions` |
| K2 | 在條目寫 1 個的檔再加一個呼叫（`ndjson-export.ts`） | `the counts add up` |
| K3 | 把一個 `exit` 改標成 `internal` | `EXIT_SERIALIZER_BASELINE` |
| K4 | `src/core/delivery/` 之外的檔標成 `delivery` | `delivery is a place` |
| K5 | `why` 只有一個字母 | `every entry is well formed` |
| K6 | 一個標籤的數量是 0 | `every entry is well formed` |
| K7 | 掃描只認 `JSON.stringify` | `the scan finds something`、`both directions`、`the counts add up` |
| K8 | 不去掉註解 | `the counts add up` |
| K9 | 把函式定義也算成呼叫 | `the counts add up` |
| K10 | `src/core/delivery/` 下的檔有 `delivery` 以外的標籤 | `delivery is a place` |
| K11 | `.d.ts` 也掃 | **沒有案例失敗**：`src/` 下今天沒有一個 `.d.ts` 含呼叫，等價 |

審查改了掃描規則之後，K1、K2、K7、K8、K9 在最終的檔上重跑，結果相同。

這一片發現的事：

1. **標籤是讀出來的，不是量出來的。** 掃描只知道一個檔有幾個呼叫；每個呼叫序列化什麼、文字去哪裡，要讀那一行。協調者逐行對過 155 個標籤，全部成立。標錯的標籤這個測試看不到；它能擋的是「新增一個呼叫而沒有人讀過」。
2. **第一版的掃描規則過嚴兩處。** 它不認點號後面的名字（`depth.jsonStringify(`），也不認名字與括號之間的空白。今天兩種寫法都不存在（協調者用放寬的規則重數，仍是 155），所以沒有條目改變；規則放寬是為了以後。
3. **檔頭有一句與程式不符。** 它說 `activity-queries.ts` 經 SQLite 的 JSON 函式讀 `data`；那個檔組的是 id 清單（`json_group_array(id)`）。從 `data` 的欄位組 JSON 的是 `evidence-content.ts`。改成正確的檔名。
4. **原始 grep 與量測的差距有來由。** `grep 'JSON.stringify('` 是 142 行、75 個檔；量測是 155 個呼叫點、76 個檔。差距：1 行在註解裡；7 行各有兩個呼叫；`canonicalStringify(` 6 個、`jsonStringify(` 1 個；第 76 個檔是只呼叫 `canonicalStringify(` 的 `bundle-verify.ts`。
5. **FR-090 的這一句只有一句。** 量測單位（三個名字的呼叫點，按檔計數）與五種標籤是協調者定的，不是裁定；記在 tasks T001 的註記。

### 切片 6：T010 的前半，`system:delivery_mark` 的列、寫入與讀取（[#1012](https://github.com/guan4tou2/REDLOG/pull/1012)，提交 `f7ef6835`）

擁有者對 Q14 回覆「上鏈並交付」（[2026-12-04 的決定 §1](../../docs/records/2026-12-04/DECISIONS.md)，裁定 17）之後的第一片。新的正式碼檔是 `src/core/delivery/marks.ts`（`writeDeliveryMark`、`readDeliveryMarks`）；`state.ts` 與 `selectors.ts` 各改一處。兩個函式沒有呼叫者，沒有「舊行為」可以紅。RED 以突變為準，另加協調者的三支探針。

寫手自己的 14 個突變各有案例失敗（抄自寫手的報告）。其中 4 個與下表的 C4、C15、C18、C20 相同，協調者跑過；另外 10 個沒有照報告重跑。

協調者的 22 個。一次一個，各執行 `marks.test.ts` 與 `state.test.ts`，跑完從備份還原並比對雜湊：

| 編號 | 突變 | 結果 |
|---|---|---|
| C1 | 讀取不加 `tier: 'chained'` | **存活**：今天沒有方法寫出一列 logged 層的註記，等價 |
| C2 | 讀取倒著排 | 5 個案例失敗 |
| C3 | 讀取不排序 | 3 個 |
| C4 | 讀取先依 `createdAt` 排 | 2 個：兩個時鐘倒退的案例 |
| C5 | 讀取只讀第一頁 | 1 個：`more than one page` |
| C6 | 每一筆註記的 `order` 都是 0 | 6 個 |
| C7 | 每一種決定都拿掉 `query` | 2 個 |
| C8 | `withhold` 留著 `query` | 2 個 |
| C9 | 拿掉 `query` 時連 `batch` 一起拿掉 | 1 個 |
| C10 | id 上限差一（`>=`） | 1 個：`writes MAX_MARK_IDS ids` |
| C11 | 寫成 `marker` 而不是 `system` | 18 個 |
| C12 | 跳過「讀回去看得懂才寫」的檢查 | 1 個 |
| C13 | 接受空的 `flow_ids` | 1 個 |
| C14 | 接受空的 `ids` | 1 個 |
| C15 | 沒有寫入時不丟例外 | 第一次**存活**；補一格之後 1 個失敗（下面第 4 點） |
| C16 | 存呼叫者的選擇器物件，不存解析後的那一份 | **存活**：`parseSelector` 是封閉形狀的檢查加複製，兩者內容相同，等價 |
| C17 | 每一列 `system` 都不問註記 | 2 個 |
| C18 | 拿掉「註記列不問註記」 | 4 個 |
| C19 | 已清除的註記列不算已清除 | **存活**：沒有案例。規格沒有說這兩條誰先（GREEN「沒有涵蓋的」） |
| C20 | `isDeliveryMark` 不看 `agentType` | 1 個 |
| C21 | `isDeliveryMark` 不看 subtype | 3 個 |
| C22 | 讀取留下不是註記的列 | 1 個 |

C1–C6、C15、C22 是在讀取函式最後一次改動之後跑的。C7–C14、C16–C21 是在那之前跑的；之後寫入函式只改了一段註解，`state.ts` 與 `selectors.ts` 沒有動，測試檔換了一個查詢字串（第 8 點）。

三支探針（一個暫時的測試檔，跑完刪除，沒有提交）：

- **P1，時鐘倒退。** 10:00 寫一筆 `withhold`，把系統時鐘調回 09:00，再寫一筆 `clear`。第一版讀回 `clear, withhold`，兩列的 `rowId` 是 1、2。改後讀回 `withhold, clear`。
- **P2，真實形狀的值。** 隨機的 64 位十六進位主機雜湊與 UUID 形狀的 id 經過 `ingest` 之後與寫入時相同。
- **P3，讀取的時間。** 5 萬列上鏈的 `system` 列加 100 筆註記，`readDeliveryMarks()` 連續三次：第一版 990、1187、1250 毫秒；最後的版本 471、608、635 毫秒。

這一片發現的事：

1. **讀取順序依賴時鐘。** 第一版讀兩層、依 `createdAt` 再 `rowId` 排序（P1）。「最新一筆註記為準」會選到較早寫的那一筆；反方向時，操作者最後扣下的列會被交付。改成只讀上鏈的那一層、只依 `rowId` 排序，兩格測試釘住。
2. **一筆註記扣得下另一筆註記。** spec Edge Cases 寫 `system:delivery_mark` 一律交付；`deliveryOf` 沒有做（切片 3c 的 tasks T013 註記記過這個洞）。`ownState` 改成不拿任何註記問這一種列，四格測試在 `state.test.ts`。同一句條文列的另外兩種列今天沒有寫入者，沒有動。
3. **一個種類比對藏在模組常數後面。** brief 只准多一個 `subtype === 'delivery_mark'`；讀取需要第二個，寫手改成比對常數，kind 字面值的棘輪數不到。寫手有回報。改成 `selectors.ts` 的 `isDeliveryMark`，讀取與狀態函式共用，棘輪照實計數（subtype 309 → 311，agent type 279 → 280）。
4. **沒有寫入時的例外沒有測試。** C15 第一次存活。同一處的註解列了三個原因（重複、暫停、關閉的專案），對 `system` 列都不成立：`system` 不受暫停影響，2 秒的重複視窗只看帶 `command` 的 `shell` 與 `agent` 列。今天唯一的情況是 `who` 指的專案不是目前開啟的那一個（`ingest` 拒絕）。註解改成這一句，補一格測試。
5. **讀取把每一列 `system` 列留在記憶體裡。** 改成逐頁篩掉不是註記的列。時間見 P3；它仍然跟著 `system` 列的總數走。
6. **掃樹測試擋下一份清單。** `test/db/tier-classifier.test.ts` 列出每一種被寫入的列與它的 tier，新的這一種不在裡面。寫手只跑了被點名的檔，brief 也沒有點名這個檔；協調者跑掃樹測試時看到。全庫只有這個檔與 `test/kinds/` 讀種類盤點。
7. **三處註解。** 一處把 plan D1 的理由接在擁有者的裁定後面，讀起來像裁定的內容；一處提到 brief；一處把讀取函式的呼叫者寫成 T018 的。都改了。
8. **測試裡的查詢字串。** 三處用 `password` 當查詢字串。它不是憑證的形狀；換成 `login`，因為秘密掃描讀每一個提交，擋下一次的代價是換一個 PR。

## GREEN

### 切片一：T006–T008

合併：[#996](https://github.com/guan4tou2/REDLOG/pull/996)，2026-12-04，merge commit `a6212611`。正式碼只少一行沒有被使用的 import。

| 檢查 | 結果 |
|---|---|
| 四個 gate（typecheck、`verify:specs`、`verify:architecture`、`verify:i18n`） | 通過 |
| `test/delivery/` 加四個鄰近檔（`api-server`、`spool-replay`、`scope-recompute-run`、`api-events-legacy-mapping`） | 6 個檔、101 個測試通過 |
| 掃樹測試加 `test/delivery/`（本機） | 133 個檔通過、5 個略過（這台機器本來就略過的：沒有 `pwsh`、沒有建好的 renderer 與 main） |
| CI | 9 個檢查全過：三個 OS 的單元測試、`install-smoke` 兩個、e2e 三片、GitGuardian |

沒有涵蓋的，測試檔的檔頭也寫了：

- 範圍的變更走 `configStore.patch` 呼叫的兩個核心函式（`applyConfigPatch`、`saveConfig`），不是綁著 Electron 的那個 store 本身。`system:config_changed` 列在允許新增的種類裡，但沒有被產生出來。
- 棘輪仍然看不到改名的轉出口、經變數的呼叫、路徑是算出來的 `require`。

### 切片二：T001 的基準，T021 的 API 與 CLI 兩半

合併：[#999](https://github.com/guan4tou2/REDLOG/pull/999)，2026-12-04，merge commit `30897db8`。只有測試與規格文字；`src/` 與 `cli/` 沒有變更。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過 |
| `test/delivery/`（分支上） | 3 個檔、28 個測試通過 |
| 掃樹測試加 `test/delivery/`（本機） | 139 個檔：135 個通過、4 個略過；1594 個測試 |
| 與當時的 `main` 試合併之後（本機，分支的 CI 跑在舊的 `main` 上） | `test/delivery/` 加 `test/kinds/kind-literal-ratchet.test.ts`：5 個檔、71 個測試通過、3 個預期失敗 |
| CI | 7 個檢查全過。`e2e (1/3)` 兩次停在 runner 安裝系統套件的步驟（10 分鐘逾時，沒有任何 spec 執行）；第二次重跑那一個 job 之後通過 |

沒有涵蓋的：

- T001 還開著一項：FR-090 的 `JSON.stringify(` 掃描。
- 路由表的標籤是讀 handler 得來的。handler 往下一層才做的讀取，測試看不到；`GET /api/scope` 就是這樣被讀出來的，不是被測出來的。
- 七個 `deliver` 路由全部記在 `NOT_YET_THROUGH_DELIVER`：`deliver()` 還不存在。

### 切片 2b：T021 的 IPC 那一半

合併：[#1001](https://github.com/guan4tou2/REDLOG/pull/1001)，2026-12-04，merge commit `a5d55b21`。只有測試與規格文字；`src/` 與 `cli/` 沒有變更。T021 打勾。

| 檢查 | 結果 |
|---|---|
| 四個 gate（分支併入 `main` 之後的樹） | 通過 |
| `test/delivery/single-exit.test.ts` | 27 個測試通過 |
| 掃樹測試加 `test/delivery/`（本機，同一棵樹） | 141 個檔：136 個通過、5 個略過；1642 個測試通過、142 個預期失敗 |
| CI | 7 個檢查全過，跑了兩輪。第一輪全過之後 GitHub 回報無法合併：分支從 #999 的頭切出，在 #999 進 `main` 之前併過一次 `main`，#999 以合併提交進去之後兩邊有兩個合併基底。再併一次 `main`（樹的雜湊相同，內容沒有變），第二輪對同一份內容全過 |

沒有涵蓋的，測試檔的檔頭也寫了：

- handler 往下一層才做的讀取。三個標錯的頻道是另一個讀者讀出來的，不是測試抓到的。
- 15 個單向的 `ipcMain.on`／`once` 監聽者不在表上。
- 經改名的 `webContents` 變數送出的推送，`SEND_SITES` 數不到。
- 兩個 `deliver` 頻道都記在 `NOT_YET_THROUGH_DELIVER_IPC`：`deliver()` 還不存在。

### 切片 3a：T012

合併：[#1000](https://github.com/guan4tou2/REDLOG/pull/1000)，2026-12-04，merge commit `2dd21ac1`。正式碼多一個檔 `src/core/delivery/target.ts`（122 行，純函式，沒有呼叫者），`scripts/architecture-allowlist.json` 多兩項（8 → 10），等 T011 的 `deliveryOf` 用到它們時拿掉。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過 |
| `test/delivery/` 加 `test/kinds/kind-literal-ratchet.test.ts` | 5 個檔、61 個測試通過、3 個預期失敗 |
| 掃樹測試加 `test/delivery/`（本機） | 140 個檔：135 個通過、5 個略過；1615 個測試 |
| CI | 9 個檢查全過。第一次執行時 `e2e (3/3)` 停在 runner 安裝系統套件的步驟（10 分鐘逾時，沒有任何 spec 執行）；重跑那一個 job 之後通過 |

沒有涵蓋的：

- T004 沒有打勾：巢狀跳板與真實的遠端列還沒有案例。今天沒有任何程式產生 `remote:*` 的 producer，遠端列的案例是手建的。
- 互動工作階段的輸出列與 `ssh -J` 的歸屬要等 T061；在那之前這兩種列的答案分別是「沒有判定出目標」與「跳板」。
- `classifyTarget` 只回答「這一列與範圍的關係」。它不決定交付；那是 T011 的 `deliveryOf`，還沒有寫。

### 切片 3b：T011 的前半

合併：[#1003](https://github.com/guan4tou2/REDLOG/pull/1003)，2026-12-04，merge commit `e380a70e`。正式碼多一個檔 `src/core/delivery/selectors.ts`，`src/core/activity-projection.ts` 多一個函式 `operationKey`；都沒有呼叫者。`activityKey` 的輸出沒有變，測試以 23 列的對照表釘住。`AGENT_BASELINE` 276 → 278；`scripts/architecture-allowlist.json` 10 → 12 項。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（493 個原始檔，12 項 allowlist） |
| `test/delivery/operation-key.test.ts`、`test/delivery/selectors.test.ts` | 57 與 110 個測試通過 |
| 掃樹測試加 `test/delivery/` 與鄰近的檔（本機，一次執行） | 154 個檔：149 個通過、5 個略過；1965 個測試通過、142 個預期失敗 |
| CI | 9 個檢查全過，一輪 |

沒有涵蓋的，測試釘住現況、不當成保證：

- `command_boundary` 列自己是一筆操作，不跟著它的指令。
- 沒有 `agent` 名稱的 AI 列不被 `ai_session` 選擇器涵蓋；帶著相同 `session_id` 字串的 shell 列也不被涵蓋。
- `host` 選擇器在鹽（plan D30）存在之前一律回「無法判斷」；沒有任何程式寫出這種選擇器。
- `parseSelector` 不檢查 `ids` 的 5000 上限：那是寫入點的規則（T010 之後）。

### 切片 3c：T011 的後半，T003、T023、T024 的格

合併：[#1004](https://github.com/guan4tou2/REDLOG/pull/1004)，2026-12-04，merge commit `2a4a93f1`。正式碼多一個檔 `src/core/delivery/state.ts`（`resolveMarks`、`deliveryOf`），另外三個檔各多一個匯出（`isMarkerOrSystem`、`isScopeVerdict`、`isDerivedRow`）；都沒有呼叫者。`AGENT_BASELINE` 278 → 279；`scripts/architecture-allowlist.json` 維持 12 項（刪 `classifyTarget`、`compileSelector`，加 `resolveMarks`、`deliveryOf`）。同一個提交寫了 spec 修訂 S22 與開放問題 Q14–Q18。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（494 個原始檔，12 項 allowlist） |
| `test/delivery/state.test.ts`、`test/delivery/operation-unit.test.ts` | 63 與 43 個案例；其中 4 個是 `it.fails`（T061 的樞紐建立指令） |
| 掃樹測試加 `test/delivery/`、`test/kinds/`（本機，一次執行） | 145 個檔：140 個通過、5 個略過；1911 個測試通過、146 個預期失敗 |
| CI | 第一輪 8 個檢查通過，`unit (windows-latest)` 失敗一格；重跑那一個 job 後 9 個全過 |

CI 失敗的那一格與這個變更無關，是兩個測試之間的競態，第一次看到：

- `test/mark-assets.test.ts`「leaves no raster copy of it hiding in the source」從 repo 根往下走，只跳過 `node_modules`、`out`、`dist`、`.git`。
- Windows 的 CI leg 由 `test/global-setup.ts` 啟動 `test/helpers/stall-canary.mjs`，它每 500 ms 在 `test-results/` 建立並刪除一個 `redlog-stall-*` 資料夾。
- 走到的那一刻資料夾正好被刪：`ENOENT: scandir …\test-results\redlog-stall-5omLlx`（`mark-assets.test.ts:168`）。
- 原因是開檔讀到的，沒有重現。修法（跳過清單加 `test-results`）在切片 4a 的 PR，獨立一個提交。

沒有涵蓋的：

- 規則（FR-004 (3a)、(3b)）：T033。`deliveryOf` 在註記與範圍之間留了位置。
- T003 的規則格與 T024 的 property test 沒有做，兩項都不打勾（T033、T002）。
- 「`system:delivery_mark`、`system:delivery_rule`、`system:name_resolved` 一律交付」（Edge Cases）沒有做；今天一筆 `ids` 註記扣得下它們。這三種列今天不存在。記在 T013 的註記。
- 問題組（FR-025）：T031。
- `system:scope_cleared`、`system:scope_recomputed` 今天是 `deliver`／`in-scope`，測試標「today:」，等 Q17。
- 協調者的突變裡留下一個沒有被殺死：一筆操作的終端機取最晚一列而不是最早一列。同一筆指令的列彼此終端機不同時才有差，沒有來源這樣寫。

### 切片 4a：T013 的純核心，T005、T009 的格

合併：[#1006](https://github.com/guan4tou2/REDLOG/pull/1006)，2026-12-04，merge commit `10cb0396`。兩個提交：`f5df19c2`（`test/mark-assets.test.ts` 的掃描跳過 `test-results`，是切片 3c 那一格 CI 競態的修法）與 `98100347`。正式碼多一個檔 `src/core/delivery/deliver.ts`（`deliver`），沒有呼叫者。`scripts/architecture-allowlist.json` 12 → 10：`resolveMarks`、`deliveryOf` 有了呼叫者；`deliver` 放不進去（RED 的第 3 點）。同一個提交寫了 spec 修訂 S23 與開放問題 Q19、Q20。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（495 個原始檔，10 項 allowlist） |
| `test/delivery/deliver.test.ts`、`test/delivery/unknown-data.test.ts` | 33 與 7 個案例 |
| 掃樹測試加 `test/delivery/`、`test/kinds/`（本機，一次執行） | 147 個檔：142 個通過、5 個略過；1951 個測試通過、146 個預期失敗、28 個略過 |
| CI | 9 個檢查全部通過。`e2e (1/3)` 前兩次執行失敗在安裝系統套件的步驟，第三次通過；其餘 8 個第一次就通過 |

CI 失敗的那兩次與這個變更無關，兩次的 log 相同（開檔讀到的）：`e2e (1/3)` 的「Install Electron runtime deps (Linux)」這一步，`fonts-noto-cjk`（61.2 MB）從 runner 的鏡像下載停住，`apt attempt 1 failed or timed out; retrying`、`apt attempt 2 failed or timed out; retrying`，第三次嘗試被那一步 10 分鐘的上限切斷。測試沒有開始跑。#1002 的 `e2e (3/3)` 在同一步失敗過一次。

讀 `scripts/ci-apt-install.sh` 看到的：每次嘗試的上限是 `apt-get update` 120 秒加 `apt-get install` 240 秒，共三次；呼叫它的步驟上限是 10 分鐘。前兩次都在 install 逾時的話，第三次只剩不到 2 分鐘。第二次失敗的 log 時間與這個算法相符（20:32:20、20:36:26 兩次重試，20:38:29 步驟逾時，UTC）。這一片沒有改 CI。

量測（T013 的 CHK037 註記；探針跑完已刪，沒有進 repo）。5 萬列，一次完整的 `deliver` 串流，本機各三次；註記三分之一是 `ids`、三分之一 `command_id`、三分之一有時間界的 `terminal`：

| 註記數 | 時間 |
|---|---|
| 0 | 60–99 ms |
| 10 | 213–222 ms |
| 100 | 1517–1614 ms |

時間跟著註記數走：`resolveMarks` 讓每一筆註記掃過每一列一次。這一片沒有呼叫者，匯出計畫解析的時間沒有變；「改動前後各量一次」留到接上匯出的那一片。

沒有涵蓋的：

- 從資料庫讀列與註記、組出 request 的那一層。註記從哪裡讀等 Q14。
- 過渡的遮蔽步驟（plan D33）：切片 4b。
- 「`system:delivery_mark`、`system:delivery_rule`、`system:name_resolved` 一律交付」：這三種列今天不存在，等第一個寫入者（T010）。
- 未知種類（T005 的那一半）：`deliveryOf` 沒有問種類登記表。
- 在匯出 worker 上執行、API 讀取呼叫同一個函式；接上匯出的時機是 Q19。
- T009 的 property 那一半（T002，等 `fast-check`）。
- 宣告排除的主機（`!10.0.0.99`）在勾「這次包含範圍外」時被交付：照條文字面實作並以一個案例釘住，Q20。
- `verify:architecture` 看不到 `deliver` 有沒有呼叫者：它以識別字名稱比對，三個前端檔已經有同名的區域名稱。

### 切片 4b：T013 的過渡遮蔽步驟，plan D33

合併：[#1009](https://github.com/guan4tou2/REDLOG/pull/1009)，2026-12-04，merge commit `f72f8d69`。兩個提交：`d30673ca`（8 個檔，+367／−10；父提交是 `main` 的 `10cb0396`，取代 #1007 的 `3919db27`，差別只有 3 個 fixture 字串，RED 的第 6 點）與 `6b11dbea`（測試檔的收尾 6 行，RED 的第 7 點）。正式碼多一個檔 `src/core/delivery/transitional-mask.ts`（`applyReplacements`），`deliver.ts` 的請求多 `replacementsOf`，交付的列與摘要多 `redacted`。`deliver` 沒有呼叫者，匯出沒有變。同一個提交寫了 spec 修訂 S24、plan D33 的修訂註記、tasks T013 與 T014 的註記。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（496 個原始檔，10 項 allowlist） |
| `transitional-mask.test.ts`、`deliver.test.ts`、`unknown-data.test.ts` | 31、37、7 個案例 |
| `test/delivery/`、`test/kinds/`、`test/redact-export.test.ts`（本機，一次執行） | 23 個檔通過；739 個測試通過、123 個預期失敗 |
| 掃樹測試加 `test/delivery/`、`test/kinds/`（本機，一次執行） | 148 個檔：143 個通過、5 個略過；1986 個測試通過、146 個預期失敗、28 個略過 |
| 換掉 fixture 字串之後 | 上面四列是在 `3919db27` 上執行的。之後只重跑這一片的三個測試檔：75 個通過 |
| 與切片 4c 合在一起（本機，`main@8cbf517c` 加這一片的試合併樹，沒有推） | 四個 gate 通過（496 個原始檔，10 項 allowlist）；`test/delivery/`、`test/kinds/`、`test/redact-export.test.ts` 24 個檔通過，782 個測試通過、123 個預期失敗 |
| 與切片 4c、切片 5 合在一起（本機，`main@7affbc57` 加 `6b11dbea` 的試合併樹，沒有推） | 四個 gate 通過（496 個原始檔，10 項 allowlist）；`test/delivery/`、`test/kinds/`、`test/redact-export.test.ts` 25 個檔通過，788 個測試通過、123 個預期失敗。CI 沒有一輪跑過含切片 5 的這個組合 |
| 收尾修正之後（`6b11dbea`，本機，一次執行） | 四個 gate 通過（496 個原始檔，10 項 allowlist）；掃樹測試加 `test/delivery/`、`test/kinds/`、`test/redact-export.test.ts`：149 個檔，144 個通過、5 個略過；2000 個測試通過、146 個預期失敗、28 個略過 |
| CI | `d30673ca`：8 個檢查通過，`unit (windows-latest)` 失敗 1 個案例（RED 的第 7 點）。`6b11dbea`：第一次執行 8 個通過（`unit (windows-latest)` 在內），`unit (macos-latest)` 失敗 1 個案例，在這個 PR 沒有動的 `test/mitm-request-body.test.ts`：Python fixture 撞上 helper 的 20 秒上限（那個案例 20,030 ms，`spawnSync` 的 `status` 是 `null`）。重跑失敗的那一格：通過。合併時 9 個檢查全部通過 |

沒有涵蓋的：

- 從資料庫讀列、註記與替代值，組出 request 的那一層。
- writer、匯出計畫、API 路由與對話框（T014–T017）。匯出什麼時候切過去是 Q19。
- 操作者資訊的清理（`scrubPii`）：plan D33 把它列為這一步的第三項。它作用在寫出的文字上（`EventFileWriter.write`），不是一列，所以留在 writer（T014）；S24 記下這一點，是協調者定的，不是裁定。
- logged 層的列今天得不到替代值（RED 的第 2 點）：這一片沒有改變。
- bundle 自己的替代值交換是否留下指標（RED 的第 5 點）：讀程式看到，沒有執行。

### 切片 4c：`resolveMarks` 的索引，T011、T013 的成本

合併：[#1008](https://github.com/guan4tou2/REDLOG/pull/1008)，2026-12-04，merge commit `8cbf517c`。一個提交 `d0f7b350`（6 個檔，+747／−19）。正式碼改兩個檔：`selectors.ts`（`indexRows`、`candidateRows`）與 `state.ts`（`resolveMarks`）。同一個提交在 tasks T011 下加一則更新註記。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（495 個原始檔，10 項 allowlist；這個分支沒有切片 4b 的新檔） |
| `selectors.test.ts`、`resolve-marks-equivalence.test.ts` | 137、16 個案例 |
| `test/delivery/`、`test/kinds/`（本機，一次執行） | 22 個檔通過；733 個測試通過、123 個預期失敗 |
| 掃樹測試加 `test/delivery/`、`test/kinds/`（本機，一次執行） | 148 個檔：143 個通過、5 個略過；1994 個測試通過、146 個預期失敗、28 個略過 |
| CI | 9 個檢查全部通過，第一次執行。這個 PR 開在 #1006 合併之前；合併前確認過 CI 跑的樹與併進當時 `main`（`10cb0396`）得到的樹相同（`21856f9f`） |

成本，兩種量法。

屬性讀取次數（測試裡斷言，各有上限）：2,000 列的表、50 筆註記。`ids` 多讀 125 次（改之前的函式 248,000 次），`flow_ids` 600 次，`command_id` 1,100 次；上限分別是 500、2,500、5,000。

時間（T013 的 CHK037 註記；與切片 4a 同一支 5 萬列探針，跑完已刪，沒有進 repo）。一次完整的 `deliver` 串流，本機各三次；註記三分之一是 `ids`、三分之一 `command_id`、三分之一有時間界的 `terminal`：

| 註記數 | 改之前（切片 4a） | 改之後 |
|---|---|---|
| 0 | 60–99 ms | 86–115 ms |
| 10 | 213–222 ms | 101–115 ms |
| 100 | 1517–1614 ms | 229–249 ms |
| 1,000 | 沒有量 | 1365–2108 ms |

0、10、100 筆時 `deliver` 的摘要數字與改之前量到的相同。

沒有涵蓋的：

- 有時間界的四種選擇器（`terminal`、`ai_session`、`producer`、`host`）仍然每筆註記問每一列。1,000 筆註記的時間主要在這裡。等 FR-005 的投影，或一個依時間排序的索引。
- H16（RED）：重複 id 的表上「無法判斷」的計數沒有案例釘住。
- 探針的列是合成的；沒有對真的專案資料庫量。
- 這一片合併時切片 4b 還沒有合併，這個 PR 的 CI 不含 4b。兩片合在一起的結果記在切片 4b 的 GREEN。

### 切片 5：T001 的序列化呼叫點掃描

合併：[#1010](https://github.com/guan4tou2/REDLOG/pull/1010)，2026-12-04，merge commit `7affbc57`。提交 `14d767df`（2 個檔，+532／−1）：新檔 `test/delivery/serializer-sites.test.ts` 與 tasks T001 的註記（T001 打勾）；另一個提交把當時的 `main`（`8cbf517c`）併進分支。`src/` 沒有變。

| 檢查 | 結果 |
|---|---|
| 四個 gate（併入 `main` 之後的樹） | 通過（495 個原始檔，10 項 allowlist） |
| `serializer-sites.test.ts` | 6 個案例 |
| 掃樹測試加 `test/delivery/`、`test/kinds/`（本機，一次執行，併入 `main` 之後的樹） | 149 個檔：144 個通過、5 個略過；2000 個測試通過、146 個預期失敗、28 個略過 |
| CI | 7 個檢查全部通過，第一次執行：三格 unit、三格 e2e、秘密掃描。這個 PR 沒有 install-smoke 那兩個檢查 |

量到的：155 個呼叫點、76 個檔。`exit` 9、`operator` 4、`internal` 29、`notEvents` 113、`delivery` 0。`EXIT_SERIALIZER_BASELINE = 9`：`api-server.ts` 1、`bundle-export.ts` 4、`export-events-file.ts` 1、`har-export-stream.ts` 1、`har-export.ts` 1、`ndjson-export.ts` 1。切片 4b 還沒合併時，協調者用同一條規則數過 `main` 加 4b 的樹：同樣是 155 個、76 個檔，`src/core/delivery/` 下沒有呼叫點。

掃樹測試在第一次執行擋下一件事：新測試檔的兩句 `why` 用了 "shared filter" 這兩個字，`test/shared-filter-assertions.test.ts`（Spec 074 T017 的棘輪，以文字偵測）把它算成針對 shared filter 寫的新測試。改的是那兩句的用字，那張清單沒有動。寫手照 brief 沒有跑掃樹測試；這一項是協調者跑的時候看到的。

沒有涵蓋的：

- 標籤對不對。測試只擋「新增一個呼叫而沒有人標」與「把 `exit` 改標而不改基準」。
- 檔頭「這個掃描看不到的」那一段列的每一項：不用這三個名字組出的文字、別名與 callback、SQL 裡組的 JSON、把別人交來的值序列化的共用函式、`cli/`、`plugins/`、`hooks/`、`tools/`。
- 這 9 個 `exit` 呼叫點要怎麼處理：T014、T016。
- Windows 上的路徑：測試用 `repoRelative` 與正斜線，本機沒有在 Windows 上跑，由 CI 的 Windows 那一格驗證。

### 切片 6：T010 的前半，`system:delivery_mark` 的列、寫入與讀取

合併：[#1012](https://github.com/guan4tou2/REDLOG/pull/1012)，2026-12-04，merge commit `cbefed2f`。一個提交 `f7ef6835`（42 個檔，+1026／−21）。正式碼：新檔 `src/core/delivery/marks.ts`；`selectors.ts` 多 `isDeliveryMark`；`state.ts` 的 `ownState` 改一行；`eventTitle.ts` 一個分支，兩個語系各三個字串。其餘是測試、20 個 golden 與 `sql-answers.json`、allowlist、spec 的 Q14 列、tasks T010 與 T013 的註記、`docs/records/2026-12-04/DECISIONS.md` 與 records 索引的一列。兩個函式沒有呼叫者：今天的「不匯出」開關、每一種匯出、API 讀取都沒有變。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（497 個原始檔，11 項 allowlist） |
| `marks.test.ts`、`state.test.ts` | 36 個案例；63 個通過、4 個預期失敗 |
| `test/db/tier-classifier.test.ts` | 20 個案例（138 種、22 logged、116 chained） |
| 掃樹測試加 `test/delivery/`、`test/kinds/`（本機，一次執行） | 153 個檔：148 個通過、5 個略過；2189 個測試通過、146 個預期失敗、28 個略過 |
| 計數 | `KIND_COUNT` 137 → 138；subtype 比對 309 → 311；agent type 比對 279 → 280；golden 57 行新增、0 行刪除 |
| CI | 9 個檢查全部通過，第一次執行：三格 unit、三格 e2e、兩個 install-smoke、秘密掃描 |

沒有涵蓋的：

- 呼叫者。沒有 IPC、沒有 preload、沒有介面寫註記（T018）；匯出與 API 讀取不讀註記（T013 的載入層、T014–T017）。切換的那一步與回答畫面一起合併：Q19 在這一片合併的同一天裁定（[2026-12-04 的決定 §2](../../docs/records/2026-12-04/DECISIONS.md)，裁定 18）。
- `system:delivery_rule`：tasks T010 同一行列的另一種列。Q14 沒有問它，等它自己的問題。
- 072 的登記表：還不存在。這一片做的是讓 `test/kinds/` 的盤點與 `tier-classifier` 的清單認得這一種列。
- **讀取的成本**：`readDeliveryMarks` 走過每一列上鏈的 `system` 列（RED 的 P3）。接上呼叫者之前要有依 subtype 篩的讀取，或 FR-005 的投影。
- 已清除的註記列（C19）：`ownState` 裡 FR-004 (1) 先於「一律交付」，沒有案例釘住；規格沒有說誰先，這一片沒有替它決定。
- 分列：超過 5000 個 id 的選擇器被拒絕，FR-003 的 `batch` 分列沒有做（協調者定的，不是裁定；tasks T010）。
- 寫手報告的突變裡有 10 個沒有重跑。
- 探針的列是合成的；沒有對真的專案資料庫量。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。
- 一處過時的註解：`deliver.ts` 檔頭的「Not in this slice」還寫三種系統列今天都不存在。`system:delivery_mark` 這一種已經有寫入函式，「一律交付」也做在 `state.ts`。合併後才看到；下一個動到那個檔的切片改。

### 裁定 19 的修改：`GET /api/scope` 只回傳數量

合併：[#1014](https://github.com/guan4tou2/REDLOG/pull/1014)，2026-12-04，merge commit `c618f8d8`。兩個提交：`7a714053`（8 個檔，+164／−49）與紀錄 `71381096`（5 個檔，+71／−3）。正式碼：`src/core/alert/surface.ts` 的觀察清單改成只留計數；`src/core/api-server.ts` 的路由回 `{ configured, targets, violationCount }`；`src/main/services/alert-runtime.ts`、`src/core/alert/index.ts` 跟著改；`docs/api-reference.md` 兩行。出口表（`test/delivery/single-exit.test.ts`）把這個路由從「尚未經 `deliver()`」的清單拿掉。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過 |
| 路由的兩個案例（`test/api-server.test.ts`，走真的 HTTP server） | 回應的鍵恰好是三個；runtime 多帶一個會回傳主機與指令的方法，路由沒有呼叫它，回應文字裡沒有那兩個字串 |
| 協調者的突變 | 12 個，各自讓至少一個案例失敗（清單見 [2026-12-04 的決定 §3](../../docs/records/2026-12-04/DECISIONS.md)） |
| 掃樹測試加 `test/delivery/`、`test/kinds/`、`test/alert/` 與兩個 API 測試檔（本機，一次執行） | 154 個檔：149 個通過、5 個略過；2327 個測試通過 |
| CI | 9 個檢查通過。`e2e (1/3)` 第一次失敗：`Install Electron runtime deps (Linux)` 的 apt 下載停住，10 分鐘逾時，沒有任何 spec 執行；重跑那一格後通過 |

沒有涵蓋的：

- `targets` 欄位與 IPC 的 `scope:getObservations`。裁定回答的是「只回傳數量」；`targets` 留著、IPC 不動是協調者的讀法。
- `violationCount` 與範圍畫面上的數字是不是該相同：沒有問，沒有決定。API 的數字是 app 啟動或切換專案以來的計數，到 500 為止；畫面讀的是專案資料庫。
- 沒有在執行中的 app 上打這個路由；路由的案例走的是測試裡起的 server。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 切片 7：T013 的讀取層，`loadDeliveryRequest` 與判斷用的列

合併：[#1015](https://github.com/guan4tou2/REDLOG/pull/1015)，2026-12-04，merge commit `48ce0998`。兩個提交：`2551f463`（10 個檔，+1026／−15）與紀錄 `63b2531b`（2 個檔，+9）。正式碼：新檔 `src/core/delivery/judging-row.ts`、`src/core/delivery/load.ts`；`marks.ts` 的 `readDeliveryMarks(basis?)` 與讀不完丟錯；`selectors.ts`、`target.ts` 的 `data` 改成封閉型別 `JudgingData`；`deliver.ts` 只改註解。`loadDeliveryRequest` 沒有呼叫者（裁定 18）。設計是協調者定的，記在 spec 修訂 S26。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（併入 `main` `c618f8d8` 之後的樹；499 個原始檔，11 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy） |
| `judging-row.test.ts`、`load.test.ts` | 31 個與 11 個案例 |
| 協調者的突變 | 30 個，各自讓至少一個案例失敗；12 個鍵每一個拿掉，都有清單以外的案例失敗 |
| 掃樹測試加 `test/delivery/`、`test/kinds/`、`test/db/tier-classifier.test.ts`（併入 `main` 之前，本機，一次執行） | 153 個檔：148 個通過、5 個略過；2119 個測試通過、146 個預期失敗、28 個略過 |
| `test/delivery/`、`test/kinds/`、`test/alert/`（併入 `main` 之後，本機，一次執行） | 35 個檔；940 個測試通過、123 個預期失敗 |
| 量測（本機一次、20 萬列合成資料、強制 GC 之後的 heap） | 完整的列約 298 MB；判斷用的列約 93 MB |
| CI | 9 個檢查通過。`e2e (3/3)` 第一次失敗，與 #1014 同一種（apt 下載逾時，沒有 spec 執行）；重跑那一格後通過 |

沒有涵蓋的：

- 呼叫者。匯出的規劃與 API 讀取是它的呼叫者（T014–T016），與回答畫面一起合併。
- **T013 修訂註記要的前後量測**：要有呼叫者才量得到（T015）。
- `basis` 沒有凍結的兩件事，留給交付紀錄（T022）：遮蔽的替代值來自側表、沒有鏈位置；`basis` 之後被保留期限移除的 logged 列不在重跑的快照裡。
- `isCleared` 一律回答否：還沒有東西寫已清除的列（T083）。
- 以 SQL `json_extract` 取欄位：同一份資料上是 2.0 秒對 JS 的 4.8 秒，但布林值會變成 0／1，需要自己的等價證明；等有呼叫者的前後數字再決定。
- `source` 這個鍵：今天這個 repo 沒有寫入者在 HTTP 列上寫它。它留在清單裡是因為 `activityKey` 只要列上有就會讀；測試裡那一列是手寫的。
- 第一輪審查找到、合併前修掉的六件事：測試裡一個憑證形狀的字串；兩個「同一個 cursor」的丟錯沒有案例；三個鍵只被釘住的清單擋住；時間戳記遺失不改變任何答案；一個到不了的分支；註解裡兩個沒有寫量法的數字。
- 寫手的兩個工作階段一度跑在手動指定的模型上而不是 Roost Pro（協調者沒有先讀狀態列）；重新開始後才完成。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 裁定 20 的修改：互動工作階段的輸出列承接目標（FR-022 第 3 項的基本情形）

合併：[#1016](https://github.com/guan4tou2/REDLOG/pull/1016)，2026-12-04，merge commit `8d7bb7f7`。兩個提交：`30800cb9`（8 個檔，+330／−29）與紀錄 `0b0c01b3`（7 個檔，+134／−4）。正式碼：`src/core/ingest.ts` 在既有的三條規則之後多一條；`src/core/db/stored-links.ts` 的 `storedSessionStart`；`src/core/db/index.ts` 的部分索引 `idx_events_shell_session_start`；`src/core/ingest/stamp.ts` 只改 `TargetVia` 的說明，值仍是五個。設計是協調者定的，記在 spec 修訂 S27 與 [2026-12-04 的決定 §4](../../docs/records/2026-12-04/DECISIONS.md)。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（併入 `main` `48ce0998` 之後的樹；499 個原始檔，11 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy） |
| `test/target-via.test.ts` 新增 11 案、`test/stored-links.test.ts` 新增 7 案與一條查詢計畫、`test/delivery/session-target.test.ts` 改 2 案加 1 案 | 通過；`session-target.test.ts` 的預期失敗從 2 案變 1 案（剩 `ssh -J`） |
| 協調者的突變（最後的程式） | 15 個：14 個各自讓至少一個案例失敗；1 個等價（沒有目標時仍記 `command`，`targetViaOf` 對沒有目標的列一律記 `none`） |
| 掃樹測試加 `test/delivery/`、`test/kinds/` 與六個相關檔（本機，一次執行） | 157 個檔：152 個通過、5 個略過；2185 個測試通過、145 個預期失敗、28 個略過 |
| 計數 | 種類比對 280 → 283；subtype 比對 311 → 315（規則、讀取、部分索引三處） |
| CI | 9 個檢查全部通過，第一次執行 |

沒有涵蓋的：

- **跳板與樞紐**：`ssh -J`、`ProxyJump`、`ProxyCommand` 指名的主機仍照今天的擷取規則讀；`target_basis: session-command` 的標示沒有做。都在 T061。
- 沒有在執行中的 app 上錄一段真的 `ssh` 工作階段。案例送的是 `hooks/redlog-session.py` 會送的列的形狀。
- 從工作階段輸出找到的 loot 列：讀 `ingest.ts` 是跟著來源列的目標走，沒有案例。
- 依目標分組或篩選的畫面會多出這些列：從欄位推出來的，沒有在畫面上看。
- 內建終端機的 `session_end` 多一次索引查找：成本沒有量。
- 既有的列沒有回填：合併之前錄下的工作階段，輸出列仍然沒有目標。
- 寫手第一版存了新值 `session-command`，與 brief 及 Spec 071 FR-010 不符；審查時退回，連同另外四件事（guard 兩層、兩個死條件、一個沒有案例的檢查、一列產品不會寫的測試列）。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 切片 8：T022 的前半，交付紀錄的 `basis` 與 `result`

PR：[#1017](https://github.com/guan4tou2/REDLOG/pull/1017)，2026-12-04。這一節寫在合併之前，所以沒有 merge commit。程式的提交 `32ef3f55`（8 個檔，+890／−16）：`src/core/delivery/record.ts`（新）、`deliver.ts`、`load.ts`、allowlist 一項、四個測試檔（兩個新的）。沒有呼叫者，不寫任何列。設計是協調者定的，記在 spec 修訂 S28。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（併入 `main` `8d7bb7f7` 之後的樹；500 個原始檔，12 項 allowlist，多的一項是 `recordDelivery`；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 四個交付測試檔 | 82 案通過：`record.test.ts` 17、`deliver.test.ts` 43、`load.test.ts` 17、`delivery-record.test.ts` 5 |
| 協調者的突變（37 個，每個套用後復原，一次一個 vitest） | 第一次：34 個各自讓至少一個案例失敗，3 個存活。其中 2 個是測試缺口，補上後被殺死（logged 層的扣下計數沒有驗證是複本；沒有案例讓 logged 列與鏈頭同一個 rowid）。最後的程式：36 個被殺死，1 個等價（見下） |
| 掃樹測試加 `test/delivery/`、`test/kinds/`（本機，一次執行，合併後的樹） | 156 個檔：151 個通過、5 個略過；2161 個測試通過、145 個預期失敗、28 個略過 |
| 兩個 id 雜湊的成本（本機一次；合成的扁平字串 id；Node 24.12，不是 Electron 內的 Node） | 5 萬個 id：堆積約 3.3 MB、雜湊 33 ms。20 萬個：9.6 MB、115 ms。100 萬個：51 MB、698 ms |
| 測試檔的型別（專案的 `typecheck` 只含 `src/`；用一份暫時的 tsconfig 對四個測試檔跑 `tsc`） | 兩個新測試檔 0 錯 |

突變涵蓋的：排序用預設順序、不排序、倒序、不加 LF、改成 CR LF、重複的 id 只算一次、把引數就地排序、大寫 hex；紀錄與輸入共用物件（鏈頭、兩層的計數）、`scopeVersion` 不是 `null`、`includeOutOfScope` 寫死、兩層的數字對調、`redacted` 寫死、兩個雜湊對調、多出一個鍵；交付的 id 清單含被扣下的列、漏掉 logged 列，stub 的 id 清單含 logged 列、含已交付的列；鏈頭不問 tier、取時間最新或最舊的一列、`basis` 對不上時不丟錯、空鏈丟錯、`id` 與 `hash` 對調、拿 `prevHash`；另外兩個檢查 gate 測試檔本身：註記不照 `basis` 讀、鏈頭取整個專案最新的一列，都被 `delivery-record.test.ts` 單獨殺死。

沒有涵蓋的：

- **上鏈的那一半全部沒做**：seal 的 `delivery` 欄、非 bundle 格式的 seal 列、兩個 verifier、API 回應欄位、計畫指紋。實作前要先問擁有者（tasks T022）。
- **沒有呼叫者**：沒有任何匯出或 API 讀取會算出這份紀錄，所以沒有畫面或檔案可以對。端到端的比對等 T014–T016。
- **「改範圍之後重跑」**：測試把同一份範圍原樣傳入。等 T101、T103。
- **等價的突變**：鏈頭那一列的 `hash` 不是字串時丟錯。`src/` 裡寫入 `events` 的敘述只有一處（`db/event-write.ts`），在會算雜湊的路徑裡，產品寫的列走不到這個分支；它同時是型別收窄。沒有案例。
- **排序時的記憶體峰值**沒有單獨量。`deliver` 現在把每一筆交付的列與每一筆 stub 的 id 留到結束，排序時另有一份複本。
- **logged 列的 rowid 會不會被重用**（保留期限刪掉最新的列之後，新列落進舊的 `basis`）沒有查。那是 `ExportSnapshot` 的性質，不是這次修改帶來的。
- **不成對的代理字元**：這種字串沒有 UTF-8 形式，`Buffer.from` 寫成 U+FFFD，兩個這樣的 id 雜湊相同。事件 id 是 `crypto.randomUUID()`，不會出現；沒有案例。
- 既有的型別錯誤沒有修：`load.test.ts` 9 處（#1015 帶進來的，把型別別名當 namespace）、`deliver.test.ts` 2 處，都在這次沒有動的行上。
- 寫手（perch）寫完 gate 測試檔、還沒執行就被用量上限切斷。協調者讀完整份修改後找到六件事：gate 檔第一次執行 5 案 1 案失敗；新測試檔的型別錯誤；一個案例的 chained 那一半是 0 對 0；`deliver.ts` 一條無關的註解被刪；allowlist 的理由把上鏈那一半寫成既定；沒有案例分辨「依鏈上位置」與「依時間最新」。修正由 Sonnet worker 依精確的替換文字套用。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 切片 9：T031，問題組

PR：[#1018](https://github.com/guan4tou2/REDLOG/pull/1018)，2026-12-04。這一節寫在合併之前，所以沒有 merge commit。程式的提交 `1097da94`（11 個檔，+835／−10）：`src/core/delivery/groups.ts`（新）、`deliver.ts`、`scope-evaluator.ts`、`target-extractor.ts`、`terminal-class.ts`、allowlist 兩項、五個測試檔（一個新的）。沒有呼叫者，不寫任何列。設計是協調者定的，記在 spec 修訂 S29。

| 檢查 | 結果 |
|---|---|
| 四個 gate | 通過（併入 `main` `5c99ae8c` 之後的樹；501 個原始檔，12 項 allowlist：多 `questionGroups`、少 `determinedTarget`；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 六個相關測試檔 | 407 案通過：`groups.test.ts` 35、`load.test.ts` 18、`deliver.test.ts` 43、`scope-evaluator.test.ts` 94、`target-extractor.test.ts` 126、`command-class.test.ts` 91 |
| 協調者的突變（每個套用後復原，一次一個 vitest） | 第一次 51 個：41 個各自讓至少一個案例失敗，10 個存活。其中 6 個是測試缺口，補上後被殺死；2 個指出多餘的程式（空字串的守衛、`.trim()`），已刪。修正後 53 個：51 個被殺死，2 個存活（見下） |
| 掃樹測試加 `test/delivery/`、`test/kinds/` 與三個相關測試檔（本機，一次執行，合併後的樹） | 160 個檔：155 個通過、5 個略過；2508 個測試通過、145 個預期失敗、28 個略過 |
| 成本（本機一次；合成的列，每一列都是 `ask`，快照就是這些列；Node 24.12，不是 Electron 內的 Node） | 5 萬列：`questionGroups` 約 215 ms，同一份請求跑完 `deliver` 約 100 ms。20 萬列：約 0.9 到 1.0 秒，`deliver` 約 450 ms |
| 測試檔的型別（專案的 `typecheck` 只含 `src/`；用一份暫時的 tsconfig 對五個測試檔跑 `tsc`） | 新增與修改的行 0 錯；`load.test.ts` 既有的 9 處還在 |

突變涵蓋的：不篩 `ask`、已交付的列也進組、單位改成列、不讀註記、不讀已清除、不讀範圍；`ai:` 不要求是 AI 工具、`ai:`／`host:`／`cmd:`／`file:` 四個梯級各自拿掉、`ai:` 與 `host:` 對調、`host:` 與 `cmd:` 對調、`host:` 用存下的目標、`file:` 用動作、`kind:` 用 `agentType`、帶引號或展開的程式名成為鍵、空的程式名成為鍵；操作的工作階段只看第一列、沒有工作階段也計數；`ids` 一筆操作接一筆、`ids` 倒序；小的組在前、同數時鍵倒序、同數時不比鍵、同數時用 `localeCompare`；有一筆操作沒有工作階段仍給提示、跨工作階段仍給提示、取最舊的列、時間相同取較小的 id、取先看到的、取後看到的、提示給的是網段、提示從被問的列讀；分開後不排序、分開的組移到最前、沒有工作階段的操作被丟掉、多一個空組、沒有工作階段的排最前、鍵只剩工作階段、每一組都分開；`hostGroupOf` 取 /16、IPv6 取三段、IPv6 當成名稱、名稱不取可註冊網域、不正規化、範圍當成名稱、名稱不當成名稱；`firstSimpleCommand` 取最後一個指令；`programName` 不取 basename、不跳過 wrapper。

沒有涵蓋的：

- **沒有呼叫者**：沒有畫面顯示這些組，也沒有回答會寫成註記。端到端的比對等 T032。
- **FR-025 的三種鍵沒有做**：`rule:`、`remote:`、`conflict:`（S29 第 3 點）。
- **分組好不好沒有量**：問題數與分組錯誤的列數（SC-003 的三個門檻）要 T030 的 2,000 列標註 fixture 與量測腳本。這一節量的是「照規則分對了」，不是「這個規則分得好」。
- **存活的兩個突變**：(a) 操作的工作階段取最後一個帶工作階段的列，而不是第一個。同一筆操作的列來自同一個終端機或同一個 AI 工作階段，兩者只在資料壞掉時不同；沒有案例。(b) 沒有組需要提示時仍然走一遍快照。結果相同，只差時間；沒有案例驗證「不走」。案例 16 驗的是：沒有組需要提示時，沒有任何列的時間戳被拿去比。
- **探針量到、沒有處理的**：回環位址三種寫法各自一組；分開之後的鍵用 `@` 接，可能與另一個鍵相同；`questionGroups` 與 `deliver` 各自解析一次註記（S29 第 8 點）。
- **`cmd:` 讀不出來的行**：`if true; then ls; fi` 得到 `cmd:true`（tokenizer 把 `true` 當第一個簡單指令）。探針看到，沒有案例，也沒有改。
- **成本只量了一種形狀**：27 組、最大的一組 2 萬列、沒有註記。註記很多、或組很多時的成本沒有量。堆積的增量兩次量到的數字不一致（74 MB 與 37 MB，中間有 GC），沒有採用。
- **CIDR 形狀的目標今天會不會被存下來，沒有找到例子**：`IP_RE` 允許 `/nn` 結尾，但探針裡 `nmap -sS 10.0.0.0/16` 沒有取出目標。守衛是為了外掛的 extractor 或手動指定的目標；沒有用真實的列驗證。
- 寫手是 Sonnet worker。協調者讀完整份修改後找到四件事：`ids` 是一筆操作接一筆、不是照給定的順序；`classifyCommand` 變成走兩次 wrapper；不是位址的字串被當成名稱切到最後兩段（`10.0.0.0/16` 變成 `0.0/16`）；案例 16 的標題寫的比它驗的多。修正由 Sonnet worker 依精確的替換文字套用，兩輪，共 18 處。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 裁定 21 的修改：範圍重算的摘要列只留數量

PR：[#1019](https://github.com/guan4tou2/REDLOG/pull/1019)，2026-12-04。這一節寫在合併之前。程式的提交 `47b2bb6a`（4 個檔，+26／−5）：`src/core/scope-recompute-run.ts` 拿掉兩行，三個測試檔。紀錄在 [2026-12-04 DECISIONS §5](../../docs/records/2026-12-04/DECISIONS.md) 與 spec 修訂 S30。

| 檢查 | 結果 |
|---|---|
| 修改之前的探針（同一個情境，修改前的程式） | 兩列摘要都寫出 `10.0.0.9`：標出時在 `newly_flagged_targets`，撤回時在 `cleared_targets` |
| 三個相關測試檔 | 205 案通過：`scope-recompute-run.test.ts` 21（新 1）、`in-process-door-equivalence.test.ts` 117、`delivery/state.test.ts` 67 |
| 協調者的突變（7 個，每個套用後復原） | 7 個都讓新案例失敗：兩個欄位各自放回、主機換一個欄位名稱寫、撤回的主機寫進 `description`、第一個標出的主機寫進 `description`、拿掉標出的數量、拿掉撤回的數量 |
| 四個 gate | 通過（501 個原始檔，12 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 掃樹測試加 `test/delivery/`、`test/kinds/` 與兩個相關測試檔（本機，一次執行） | 159 個檔：154 個通過、5 個略過；2335 個測試通過、145 個預期失敗、28 個略過 |

沒有涵蓋的：

- **`scope_violation` 與 `scope_cleared` 列照舊寫出主機**。裁定 21 只回答了摘要列（DECISIONS §5「不涵蓋」）。`scope_cleared` 列照 FR-021 一律交付；`state.test.ts` 的那一案仍標「today:」。
- **既有的列**：不回填。
- **畫面**：範圍頁橫幅與時間軸標題沒有在執行中的 app 上看；`src/renderer` 沒有讀這兩個欄位的程式（grep），時間軸標題讀的是只有數量的 `description`。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 裁定 24 的修改：範圍重算的撤回列跟它寫的主機一起判

PR：[#1021](https://github.com/guan4tou2/REDLOG/pull/1021)，2026-12-04。這一節寫在合併之前。程式的提交 `08368610`（5 個檔，+47／−13）：`src/core/delivery/state.ts`、`src/core/delivery/selectors.ts`、`src/core/scope-observation-standing.ts`，兩個測試檔。紀錄在 [2026-12-04 DECISIONS §8](../../docs/records/2026-12-04/DECISIONS.md) 與 spec 修訂 S33。上一節「沒有涵蓋的」第一項說 `scope_cleared` 列一律交付、`state.test.ts` 那一案標「today:」，這一節取代那一句：那一案已換成裁定 24 的五種情形。

| 檢查 | 結果 |
|---|---|
| 探針（合成的列，同一個情境，修改前後各跑一次） | 修改前：範圍外主機的指令列 `withhold`／`out-of-scope`，摘要列 `deliver`，被撤回的範圍警示列 `withhold`／`out-of-scope`，撤回列 `deliver`／`in-scope`。修改後只有撤回列變了：`withhold`／`out-of-scope`。Q21 問的時候，「範圍警示列也扣下」是推論；這個探針補量了它 |
| 三個相關測試檔（`delivery/state.test.ts`、`scope-observation-count.test.ts`、`scope-recompute-run.test.ts`） | 87 案通過、4 案預期失敗 |
| 協調者的突變（3 個，每個套用後復原） | 3 個都讓新案例失敗：放回系統列的通行；拿掉 `system` 的檢查（帶這個子類型的 `marker` 列就被扣下）；`isScopeClearedRecord` 一律回 `false` |
| 四個 gate | 通過（501 個原始檔，12 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy，不變）；種類字面值 ratchet 的 `agentType` 計數 283 → 282 |
| 掃樹測試加 `test/delivery/`、`test/kinds/` 與相關測試檔（本機，一次執行） | 159 個檔：154 個通過、5 個略過；2253 個測試通過、145 個預期失敗、28 個略過 |

沒有涵蓋的：

- **匯出**：匯出還沒有接上 `deliver()`（裁定 18），所以匯出檔與畫面都沒有變；這一節量的是判斷本身。
- **別的 `system:*` 列**：照舊一律交付。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 切片 10：T002 的切片 A，沒有出口帶出被扣下的列（屬性測試）

PR：[#1022](https://github.com/guan4tou2/REDLOG/pull/1022)，2026-12-04。這一節寫在合併之前。兩個提交：`88de91dd` 加 `fast-check` 4.11.0（`package.json`，`package-lock.json` 只加 `fast-check` 與它的相依 `pure-rand` 8.4.2 兩筆，其餘不動）；`f8498015` 加 `test/delivery/no-withheld.property.test.ts`（+662）。分支也含 #1021（裁定 24），因為 oracle 模擬它。紀錄在 spec 修訂 S34、`tasks.md` 的 T002 與 T009。

| 檢查 | 結果 |
|---|---|
| 這個檔 | 8 案通過、6 案預期失敗：五種格式各一個 `it.fails`（T014），bundle 的 stub 數一個（T041） |
| 預期失敗的原因 | 每個 `it.fails` 只在 `WithheldLeak` 或 `StubCountMismatch` 丟出時才算預期失敗（協調者讀了 `failsOnlyWith`：別的錯誤記下後吞掉，案例因此變紅） |
| 協調者的突變（12 個，`deliver.ts`、`state.ts`，每個套用後逐位元組復原） | 12 個都讓至少兩案失敗：放回 `scope_cleared` 的系統列通行；推導列不承接來源；來源的扣下註記被忽略；扣下註記被忽略；範圍外交付；不明目標交付；已清除被忽略；「這次包含範圍外」被忽略；`ask` 計為 `out-of-scope`；`ask` 計為 `operator-excluded`；`logged` 列給 stub；扣下的列當成列交出去 |
| 型別 | 專案的 `typecheck` 只涵蓋 `src/`；用拋棄式 tsconfig 單獨檢查這個檔，沒有錯誤 |
| 四個 gate | 通過（501 個原始檔，12 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 掃樹測試加 `test/delivery/`、`test/kinds/` 與這個檔（本機，一次執行） | 160 個檔：155 個通過、5 個略過；2261 個測試通過、151 個預期失敗、28 個略過 |

寫入者第一版的三個問題，協調者審查時找到，提交之前改掉：推導列的比例寫成四分之三（`fc.option` 的 `freq` 是「四次一次是空」），改成四分之一；oracle 沒有模擬裁定 24；`harCarried` 有兩個型別錯誤，專案的 `typecheck` 看不到測試檔。

沒有涵蓋的：

- **API 的六個出口與附件**：切片 B（T016、T043）。
- **SC-001 的 10,000 次**：DB 出口在紅的時候每個只跑 10 次、固定種子；翻綠時再加。
- **規則、共用操作、對應、清理**：產生器不產生它們（修訂 S34 第 8 項）。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 切片 11：T002 的切片 B1，API 的五個出口（屬性測試）

PR：[#1024](https://github.com/guan4tou2/REDLOG/pull/1024)，2026-12-04。這一節寫在合併之前。測試的提交 `6982e5fa`：新增 `test/delivery/no-withheld-world.ts` 與 `test/delivery/no-withheld-api.property.test.ts`，`test/delivery/no-withheld.property.test.ts` 改成匯入共用模組。紀錄在 spec 修訂 S37 與 `tasks.md` 的 T002。

| 檢查 | 結果 |
|---|---|
| API 檔（沙箱外，真的 HTTP，埠 0，假的 HOME） | 5 案通過（五個正向對照）、5 案預期失敗（五個 `it.fails`，T016） |
| 切片 A 的檔，搬移之後 | 8 案通過、6 案預期失敗，與搬移前相同 |
| 協調者的探針（暫時的檔，跑一次後刪掉）：同一個種子的 10 個世界，每個出口帶出幾列被扣下的列，依 oracle 的理由分 | events 38（待確認 21、範圍外 9、操作者排除 8）；search 38（同上）；bundle 38（同上）；HAR 14（待確認 8、操作者排除 4、範圍外 2）；http-body 用過濾過的世界 3（操作者排除 2、待確認 1） |
| 第一版在沙箱外跑出的兩個問題（協調者找到原因，寫入者照協調者寫的改） | `http-body` 的正向對照失敗：`/api/http-body` 只經 body 索引找 body，`seedProject` 用 `addExportEvent` 直接寫 SQL，索引是空的，每個 body 都回 404。改成每一列都 `linkHttpBodyEvent`（真的寫入路徑 `ingest.ts` 也這樣做）。之後 `http-body` 的 `it.fails` 在 10 個世界裡沒有帶出任何列（探針數到 0）：改用至少有一個被扣下的 sidecar body 的世界 |
| 協調者的突變（12 個，`deliver.ts`、`state.ts`，對切片 A 的檔重跑） | 12 個都讓切片 A 的檔失敗，搬移沒有改到 oracle。API 的出口今天不經 `deliver()`，所以這些突變不影響它們 |
| 型別 | 用拋棄式 tsconfig 檢查三個測試檔，沒有錯誤 |
| 四個 gate | 通過（501 個原始檔，12 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 掃樹測試加 `test/delivery/`、`test/kinds/` 與兩個屬性測試檔（本機，一次執行） | 161 個檔：156 個通過、5 個略過；2266 個測試通過、156 個預期失敗、28 個略過 |

沒有涵蓋的：

- **切片 B2**：`POST /api/terminal/replay` 與附件跟著列走（T043）。
- **API 回應的 `excluded` 與 `delivery` 欄**（FR-045、FR-113）：T016 翻綠時一起寫。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。API 檔在 CI 需要 `listen`，`test/capabilities.json` 在三個作業系統都標 `required`，所以不會增加略過數。

### 切片 12：T002 的切片 B2a，`POST /api/terminal/replay`（屬性測試）

PR：[#1025](https://github.com/guan4tou2/REDLOG/pull/1025)，2026-12-04。這一節寫在合併之前。測試的提交 `886095a5`：`test/delivery/no-withheld-world.ts` 加上錄影（`WorldRow.extra`、`castLayout`、`asRecorded`、`seedRecording`、`recordedWorldArb`），`test/delivery/no-withheld-api.property.test.ts` 加上第六個出口 `replay`。紀錄在 spec 修訂 S38 與 `tasks.md` 的 T002。

| 檢查 | 結果 |
|---|---|
| API 檔（沙箱外，真的 HTTP，埠 0，假的 HOME） | 6 案通過（六個正向對照）、6 案預期失敗（六個 `it.fails`，T016） |
| 切片 A 的檔 | 8 案通過、6 案預期失敗，與加入錄影之前相同 |
| 協調者的探針（暫時的檔，跑一次後刪掉）：property 的種子，10 個世界 | 錄影的指令 17 列，replay 全部回 200；被扣下的 14 列都被帶出：待確認 8、操作者排除 4、範圍外 2 |
| 協調者的突變：`seedRecording` 的 `castPath` 移到 `casts/` 外 | replay 的兩案都失敗：正向對照失敗；`it.fails` 也失敗，因為錯誤不是 `WithheldLeak`。已還原 |
| 型別（拋棄式 tsconfig，三個測試檔） | 第一版 2 個錯誤：`row.data` 的型別是 `JudgingData`，不能直接解構 `command`、`stdout`。寫入者照協調者寫的那一行改，之後 0 個 |
| 四個 gate | 通過（501 個原始檔，12 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 掃樹測試加兩個屬性測試檔（本機，一次執行） | 161 個檔：156 個通過、5 個略過；2267 個測試通過、157 個預期失敗、28 個略過（比切片 B1 多 1 個通過、1 個預期失敗，就是 replay 的兩案） |

沒有涵蓋的：

- **切片 B2b**：附件跟著列走（T043）。
- **被扣下的指令，replay 要怎麼回答**：T016 決定。adapter 今天接受 200 與 404。
- **沒有位元組範圍的指令**：route 這時改用時間窗切 cast。世界裡每一列錄影的指令都有自己那一行的範圍，所以時間窗這條路沒有跑到。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。API 檔在 CI 需要 `listen`，`test/capabilities.json` 在三個作業系統都標 `required`，所以不會增加略過數。

### 切片 13：T002 的切片 B2b，附件跟著列走（屬性測試）

PR：[#1026](https://github.com/guan4tou2/REDLOG/pull/1026)，2026-12-04，疊在 #1025 上。這一節寫在合併之前。測試的提交 `840a5afb`：`test/delivery/no-withheld-world.ts` 加上截圖（`attachmentWorldArb`、`seedAttachments`、`shotText`）與 `assertAttachmentsFollow`，oracle 的 `markEffect` 移到模組層；`test/delivery/no-withheld.property.test.ts` 加三案。紀錄在 spec 修訂 S39 與 `tasks.md` 的 T002。

| 檢查 | 結果 |
|---|---|
| 切片 A 的檔 | 10 案通過、7 案預期失敗：原本的 8／6，加上正向對照、#988（通過）與 T043（預期失敗） |
| 協調者的探針（暫時的檔，跑一次後刪掉）：兩個 property 的世界，同一個種子 | #988：被標記的截圖 8 張、被標記的錄影指令 6 列，bundle 都沒有帶出。T043：被交付標記扣下的錄影指令 3 列全被帶出；待確認的列的截圖 6 張全被帶出；被交付標記扣下的截圖 6 張帶出 4 張。這 10 個世界裡沒有範圍外的截圖 |
| 協調者對 #988 那一案的 4 個突變（`src/`，每個跑完還原並重建 export worker） | 2 個讓匯出本身失敗，不是洩漏：`listExportAttachments` 不扣錄影 → `policy-changed`；不扣截圖 → 複製截圖時 `ENOENT`。`getDoNotExportIds()` 讀不到標記 → `WithheldLeak`，在截圖上。`withheldAttachments` 不算被標記的指令 → `WithheldLeak`，在 cast 上 |
| 型別（拋棄式 tsconfig，三個測試檔） | 第一版 2 個錯誤（又是 `row.data` 的型別 `JudgingData`）。寫入者照協調者寫的改，之後 0 個 |
| 寫入者的第一版另外改的（協調者寫好替換文字） | oracle 直接呼叫 `markEffect`，不留別名；檔頭「範圍外的列的截圖等 T043」刪掉（見下一列的探針）；API 檔的檔頭改成「API bundle 問同一個 `withheldAttachments`」，原文寫的 `listExportAttachments` 不是它走的路 |
| 協調者的第二個探針（暫時的檔，跑一次後刪掉）：一個固定的世界，五張截圖，各在一種目標上，沒有標記，app 預設的 bundle 請求 | 計畫的請求是 `maskOutOfScope: true`。在範圍內（`10.0.0.5`）與沒有目標的截圖附上；範圍外（`other.example`）、排除主機（`10.0.0.99`）、沒有蓋上 `_ingest` 但主機在範圍外的截圖不附。所以今天範圍外的截圖已經不附，待確認的截圖會附上 |
| 四個 gate | 通過（501 個原始檔，12 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 掃樹測試加兩個屬性測試檔（本機，一次執行） | 161 個檔：156 個通過、5 個略過；2269 個測試通過、158 個預期失敗、28 個略過（比切片 B2a 多 2 個通過、1 個預期失敗，就是這三案） |

沒有涵蓋的：

- **API bundle 帶附件**：它在直接路徑上問同一個 `withheldAttachments`（`bundle-export.ts`），這裡沒有用帶附件的世界跑它。
- **範圍外的列的截圖在 property 裡**：property 的 10 個世界裡一張也沒有；今天的行為由第二個探針量到（不附），不是由 property 斷言。
- **只含範圍外或待確認指令的錄影照常附上**（R30）：這一案不問它，也沒有反向的斷言。
- Windows 與 Linux：本機只在 macOS 上跑；另外兩個由 CI 驗證。

### 切片 14：T030，問題數的量測（SC-003）

PR：[#1027](https://github.com/guan4tou2/REDLOG/pull/1027)，2026-12-04。這一節寫在合併之前。測試的提交 `b0a75d31`：`test/fixtures/delivery/generate-engagement-a.mjs` 與它寫出的三個檔、`test/delivery/question-measure.test.ts`、`scripts/measure-delivery-questions.mjs`；`0cdc5c6f` 讓測試把三個數字印進每一次的 CI 紀錄。紀錄在 spec 修訂 S40、Q24，plan D15，`tasks.md` 的 T030、T104 與 Phase 2 的 Gate，[DECISIONS §11](../../docs/records/2026-12-04/DECISIONS.md) 裁定 27。

**樣本的組成**（協調者在量測前寫進任務說明，寫入者沒有改）：第一天 260 條範圍內的指令、230 次範圍內的 HTTP 交換、60 組範圍內的 DNS、3 段 `nc -lvnp` 反向 shell、70 條沒有主機的工作指令（10 種，各 7 條）、15 條目標在範圍外的工作指令（`msfvenom`、`chisel client`、`proxychains`）、160 條雜事指令（15 種，`cd`、`ls`、`vim ~/notes`、`brew` 等）、3 個 AI 工作階段（兩個工作、一個私人；工作的那個裡有一則私人提問）、30 組工具的 DNS、25 次瀏覽（7 個網站，每次是那個網站各名稱的 DNS 加一次 HTTP），不足 2,000 列的部分補範圍內的 `dns_query`。第二天同樣的種類，另加 `responder`、一個新的 AI 工作階段、兩個新網站。模板輪流取，不是隨機挑，所以每種的數量是確定的；PRNG（種子 20261204）只決定順序、主機、間隔與反向 shell 的長度。

| 檢查 | 結果 |
|---|---|
| 產生器 | 寫入者跑三次、協調者再跑一次，`shasum` 都相同；2,000 列與 500 列 |
| 第一次量測（裁定 27 之前；寫入者量，協調者用腳本重跑，數字相同，腳本本身的退出碼 1） | 第一次匯出 42 組：`cmd:` 20、`host:` 17、`ai:` 3、`kind:` 2；第二次 6 組新的；分錯 50 列；沒有目標的列 31%（D15 的前提是約 30%，測試守 25%–35%） |
| 協調者的探針（暫時的檔，跑一次後刪掉）：三組的列是什麼 | `cmd:python3` 的 35 列「交付」裡 7 列是管線為 `python3 -m http.server` 寫的 `file_transfer:upload` 伴隨列，測試讓伴隨列跟著產生它的列的標註。`kind:other` 的 8 列是 `credential_use:password_flag` 伴隨列，來源是 `msfvenom -p windows/…`：`src/core/credential-detector.ts` 的 `fromCommand` 把不是數字的 `-p` 值都當密碼，這是誤判，不屬於 T030。`kind:command` 的 35 列是反向 shell 的 `session_output`（32）與 `session_end`（3）：`operationKey` 的 `SHELL` 集合沒有 `session_*`，所以它們沒有跟 `nc` 指令（`cmd:nc` 的 9 列）同組，多出一題 |
| 裁定 27 之後（`node scripts/measure-delivery-questions.mjs`） | 第一次 25（17 組每一列都是 `dns` 列，不計；含它們 42），通過；第二次 6（其中 4 組是 DNS），通過；分錯 50，超過，退出碼 1 |
| `question-measure.test.ts` | 1 案通過、1 案預期失敗（`T104`） |
| 型別（拋棄式 tsconfig，新的測試檔） | 4 個已知檔以外沒有錯誤 |
| 四個 gate | 通過（501 個原始檔，12 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy，不變） |
| 掃樹測試加新測試（沙箱外，一次執行） | 162 個檔：157 個通過、5 個略過；2,270 個測試通過、159 個預期失敗、28 個略過（比 #1026 多 1 個通過、1 個預期失敗，就是新的兩案） |
| #1028 之後（`msfvenom -p` 不再當密碼；在整合分支 `feat/077-delivery-switch` 合併 `main` 之後量，`d49c1a59`，協調者跑腳本） | 第一次 24（17 組每一列都是 `dns` 列，不計；含它們 41），通過；第二次 6，通過；分錯 50，超過，退出碼 1。少掉的一組極可能是 `kind:other`（`msfvenom` 的 8 列 `credential_use:password_flag` 伴隨列）；沒有逐組確認 |

沒有涵蓋的：

- **擁有者自己的樣本**：沒有量。腳本可以用 `--day1`、`--day2`、`--scope` 量，樣本不進 repo。
- **規則**：第二次的「以後一律」用組的鍵模擬（FR-013），規則在 T033 才有。T033 落地後，這個量測要改用真的規則。
- **組成決定數字**：程式重疊的比例、瀏覽的網站數都是協調者選的。換一個組成，三個數字會跟著動；這一節只說這一個樣本上量到什麼。
- **`split`（依工作階段拆組）**：沒有量。
- Windows 與 Linux 上的耗時：本機 macOS 上量測本身約 1 秒；另外兩個由 CI 跑。

### 切換：切片 D1、D2、D7a（T014 的前置、T015、T017 的數字、裁定 28）

PR：[#1029](https://github.com/guan4tou2/REDLOG/pull/1029)，草稿，2026-12-04。裁定 18：T014–T017 與 T031、T032 一起合併進 `main`，所以這個 PR 是整合分支，每一片是一個提交，要等最後一片做完才離開草稿。這一節寫在合併之前，只記已經在分支上的三片。

提交：`5c31dc06`（D1）、`cce9b89e`（裁定 28 的紀錄）、`56c27b88`（D2，46 檔 +1238／−1001）、`8f600190`（D7a，15 檔 +302／−66）、`d49c1a59`（合併 `main`，#1028）。

| 檢查 | 結果 |
|---|---|
| D1：bundle 今天對一個被清洗的 body 交出什麼（`test/delivery/bundle-sanitized-body.test.ts`，用真的 `sanitize()`） | 計畫的 JSON 交出替代值，沒有 `response_body_ref`。bundle 交出替代值，但留下 `response_body_ref`，並把原本的 body 複製進 `http-bodies/`。這兩個 `today:` 案例跑過、確認，T014 的 bundle 那一片把它們翻過來。那一列是鏈上的列，因為 `sanitize()` 只讀 `events`（`sanitize.ts:62`） |
| D2：計畫由 `deliver` 產生 | `buildExportPlan` 與 `validateExportSources` 對每一列選到的列問 `deliver`。扣下的列不在匯出裡。範圍外的列除非請求帶 `includeOutOfScope: true` 都扣下，帶了就不遮蔽地交出 |
| D2：沒有 `_ingest.target_via` 戳記的列 | 寫入者在第一輪發現，協調者讀程式確認：這種列「沒有被理解」，`deliver` 給 `unanswered`（FR-112，照設計）。戳記從 2026-11-15 起才有（Spec 071），所以一個在那之前錄的專案，切換之後那些列全部在「待確認」。這一點要跟 Q19 的量測一起記 |
| D2：計畫之後寫的註記 | `deliveryMarkSince(basis)`：一句查詢，綁定參數，查詢計畫用 `idx_events_type`；執行時以 `policy-changed`（`check: 'delivery-mark'`）拒絕 |
| D2：走訪次數（`test/export-plan-single-pass.test.ts`，兩個讀取模組都計） | json 從 1 次變 3 次（註記、判斷用的快照、選取），bundle 從 10 次變 12 次，每一次都有名字 |
| D2：基準 | `EXIT_BASELINE` 12 → 11（`export-planning.ts` 不再匯入讀取原語；協調者確認後授權）。種類字面值的計數維持 282／315（第一版的 SQL 寫了字面值，多 1／1，改成綁定參數） |
| D2：對話框 | 包含區段（範圍內／範圍外加「這次包含」／待確認／已排除／已清除／分類改變）取代遮蔽開關與舊的列；完成畫面列出扣下的理由。`export.scopeUnset` 改寫：舊句子說的遮蔽已經不存在；沒有擁有者的裁定固定舊句子 |
| D7a：開關 | `delivery:setExcluded(id, excluded)` 寫 `withhold`（開）或 `clear`（關），理由 `operator-excluded`，`ids` 選擇器，回答寫完之後註記給的狀態。寫入者的身分取自 `ctx.getCurrentEngagementId()`／`getCurrentOperatorId()`（`screenshot:deleteFile` 也這樣做）；多一次 `loadConfig` 會讓 config-direct-read 的計數變大，那個基準不能升 |
| D7a：讀取的成本 | `isExcluded`：系統列的註記，一次依 id 讀被問的列與每個 `ids` 選擇器點名的列，衍生列再讀它的來源。一般 3 句，沒有一句掃整個 `events`，不載入整個專案（寫入者報告，協調者讀程式確認） |
| D7a：FR-008 | `test/delivery/excluded-toggle.test.ts` 4 案：在 `command_end` 扣下，`command_start` 也顯示開，計畫的 JSON 兩列都不在；關掉後兩列都回來；在 `command_start` 扣下，`command_end` 也顯示開；在 `command_end` 扣下、從 `command_start` 關掉，兩列都清（協調者要求補的案例，`state.ts:16`：一個操作最新的註記才有效）。另一個指令不受影響。寫入者做過突變檢查：`isExcluded` 只讀被問的那一列時第一案失敗 |
| D7a：刪除 | IPC `events:toggleDoNotExport`、`events:isDoNotExport` 與 `isDoNotExport` 刪除，`test/do-not-export-command-pair.test.ts` 的 `isDoNotExport` 案例跟著刪。`toggleDoNotExport`、`getDoNotExportIds` 與側表留到 D7b：六個測試檔用它給 API 與直接 bundle 的路徑放側表標記，那兩條路徑到 T016 才不讀側表（暫時的 allowlist 一項） |
| 四個 gate（D7a 提交前、合併 `main` 之後各一次） | 通過 |
| D2 的最後一次執行（沙箱外，掃樹測試加碰到的檔加 `test/delivery`） | 190 個檔：184 個通過、6 個略過；2,610 個測試通過、154 個預期失敗、29 個略過 |
| D7a（沙箱外，掃樹測試加 `test/delivery` 加碰到的檔加寫入者沙箱裡失敗的 PTY 與連接埠檔） | 168 個檔：163 個通過、5 個略過（沒有建好的 renderer、沒有 pwsh、只在 Windows 跑的）；2,370 個測試通過、154 個預期失敗、28 個略過 |
| 合併 `main` 之後（#1028 碰到的測試加 `no-withheld.property`） | 12 個檔全部通過 |
| 型別（拋棄式 tsconfig，D2 碰到的 26 個測試檔） | 31 個錯誤裡 14 個是這一片造成的，已改；17 個在 `HEAD` 上就有（抽查過，不在這一片的差異裡） |

計畫解析的時間（T013 的 CHK037 註記）。同一支探針（暫時的檔，每次複製進 `test/`、跑一次、刪掉），6 萬列：5 萬列鏈上的 shell 列加 1 萬列 logged 的 HTTP 列；範圍 `10.10.11.0/24`、`*.megacorp.htb`；列都帶 `_ingest.target_via`（shell 有主機的是 `explicit`、沒有的是 `none`，HTTP 是 `extracted`）。依 `i % 10`：3 萬列範圍內的 shell、1 萬列沒有目標的 shell、5,000 列範圍外（`192.168.77.x`）、5,000 列 `api.megacorp.htb`、1 萬列範圍內的 HTTP。`buildExportPlan` 在行程內，json／全部，各三次，`maxWorkers=1`，沙箱外：

| | 時間（ms） | 語句執行次數 | 全表掃描 | 結果 |
|---|---|---|---|---|
| 改動前（`cce9b89e`，暫時的 worktree，量完移除） | 953／893／899 | 60,121（6 萬次 `sanitized_events` 的逐列查詢） | 0 | 交出 60,000 列，其中 5,000 列遮蔽 |
| 改動後（`56c27b88`） | 1,184／1,124／1,106 | 45,239（4.5 萬次逐列查詢，只查交出的列） | 0 | 交出 45,000 列；扣下 5,000 列範圍外、10,000 列待確認 |

每次多約 0.22 秒（+25%），交出的列少 25%。多出來的是第二次走訪（判斷用的快照）：選取的分頁讀取從 118 次變 237 次。第一次「改動前」的量測用的列沒有戳記，切換後全部會是待確認，工作量不同，所以兩邊都用帶戳記的列重量，那一次不拿來比。T013 的註記要求變慢到操作者看得出來時先回報再合併：這組數字在合併前交給擁有者。

沒有涵蓋的：

- **e2e**：只在 CI 跑。`e2e/command-io.spec.ts` 改送 `includeOutOfScope: true`；`e2e/export-do-not-export.spec.ts` 讀「已排除」那一列，要 D7a 才會綠，兩片一起推。
- **API 與直接 bundle 的路徑**：還在讀側表、還在遮蔽範圍外的列，T016 才換。
- **`isExcluded` 的缺口**：`terminal` 選擇器問到 `command_output` 的分段時沒有處理。現在沒有程式寫這種註記。
- **Q19 的推論**（沒有設範圍的專案匯出 0 列）：還沒量。
- Windows 與 Linux 上的時間：沒有量。

### 切換：切片 D3ab、D3c、D6（T014、T032）

提交：`39f57cd9`（D3ab）、`c63e6db3`（D3c，37 檔 +640／−504）、`5f937953`（D3c 的 CI 修正）、`f0eb6ca4`（D6）。

| 檢查 | 結果 |
|---|---|
| D3ab：json／ndjson／timeline 與計畫的 HAR | 寫的是 `deliver` 交出的列；件數、證據摘要或交出列 id 的摘要跟計畫不同就拒絕。JSON 與 timeline 最後是頂層的 `delivery`，NDJSON 最後一行是 `{"_delivery": …}`，HAR 有 `log.comment` 與 `log._redlog.delivery`（FR-045）。它之前的位元組不變（等價 golden 不含這段再算雜湊） |
| D3c：bundle 的兩條路徑 | 計畫路徑用計畫的 id；直接路徑（`POST /api/export/bundle`）自己在任務的快照上對兩層跑 `deliver`（`deliverWholeProject`，範圍是呼叫端的，不多讀一次設定），只留 id 與摘要。bundle 自己的側表排除、個人網域排除、範圍外遮蔽都刪掉 |
| D3c：被清洗的 body | 換成 `deliver` 用的過渡遮蔽：交出替代值，不帶 `response_body_ref`，原本的 body 不再複製進 `http-bodies/`（D1 的兩個 `today:` 案例翻過來） |
| D3c：附件跟著列走（FR-046） | 計畫的清單、驗證與 bundle 的兩條路徑用同一個判斷（`attachmentVerdict`）。一張截圖只要有一列指到它的截圖列被扣下，檔案就扣下，理由取那一列的（依序 do-not-export、cleared、out-of-scope、unanswered；personal-domain 輸給這四個）。之前計畫把列被扣下的截圖列成 `included`，bundle 也照樣複製：先寫測試看它失敗（`expected 'included' to be undefined`），再修 |
| D3c：`omittedAttachments` | 仍然只列 bundle 裡的事件指到的附件。一個檔案自己的列被扣下，就不在 bundle 裡、也不宣告；`HEAD` 的 `bundle-export.ts:875` 本來就是這樣。給寫入者的說明裡要求宣告它，跟同一份說明對 http-bodies 的規則矛盾，錯在說明 |
| D3c：重新產生的 fixture | provenance、depth 向量與 `basic-paths.golden.json`。產生器先寫一列 `answer` 註記涵蓋所有列，所以鏈上多一列（depth 向量走 9 列，不是 8 列）；產生器的差異只有這一段 |
| D3c 的 CI | 三個 OS 的 unit 都只壞在 `test/export-plan-golden.test.ts` 的三個 bundle 案例：附件「包含」與「無歸屬」各少 1。fixture 的 `s1.png` 只被兩列範圍外的截圖列指到；golden 是 D2 時錄的，錄到的正是上面那個外洩。重錄後只動了四個欄位，新值等於 CI 上 D3c 算出的值。本機測試清單漏掉這個檔，因為它不提 bundle 寫入也不提附件清單 |
| D6：問題組 | 有待確認的列時，`buildExportPlan` 再讀一次選取範圍、跑 `questionGroups`；沒有就不讀。組的 id 留在主行程，預覽只送鍵、列數、終端機數與提示。走訪次數：json 3 → 4，bundle 12 → 13（只在有待確認時） |
| D6：「依終端機分開」 | 是解析計畫的選項，不是匯出請求的欄位：請求會寫進 bundle 的 manifest（`bundle-export.ts:850`），分組不能進到紀錄（`fold-is-display-only`）。寫入者第一版把它放進請求並替那個測試開例外，審查時改掉 |
| D6：回答 | `delivery:answer` 讀計畫但不用掉它（`peek`），依鍵找組，`writeAnswerMarks` 寫 `delivery_mark{reason:'answer'}`：每列最多 5,000 個 id，超過時多列共用一個 `batch`（FR-003），全部在一個交易裡；寫入被拒就整個回滾。回答之後計畫過期，對話框立刻解析新的（FR-035）。回答被拒時在清單下方寫「沒有記下這個回答。」並重新解析，不是匯出失敗，不停用「匯出」 |
| D6：回答怎麼計數 | 「交付」把那一組的列移到「範圍內」，「不交付」移到「已排除」（R30，`state.ts:290`）。回答的註記本身是會交付的鏈上列，所以「範圍內」與「總數」再多 1 |
| D6：驗證 | 四個 gate 通過。沙箱外 210 個測試檔（掃樹測試、`test/delivery`、`test/extensions`、這次碰到的測試、所有呼叫 `buildExportPlan`／`resolveExportPlan` 或碰到 bundle 與附件的測試、連接埠與 PTY 檔）：204 個通過、6 個略過（pwsh、沒有建好的 renderer、效能測試），0 個失敗；3,076 個測試通過、152 個預期失敗 |

「交付」的回答算進「範圍內」是協調者照 FR-031 的表格（「範圍內」＝`deliver` 的列）做的讀法，不是擁有者的裁定。US2 獨立測試 (c) 寫「『範圍內』或『已排除』不變而『交付』增」，兩處不一致；預覽沒有「交付」總數那一格，包含區段把「總數」分到各行，照 FR-031 才加得起來。已問擁有者，還沒有回答。後來的裁定（2026-12-05，裁定 30）：「交付」獨立一列，不併入「範圍內」；切片 D8 實作。

沒有涵蓋的（這三片）：

- **e2e**：只在 CI 跑。`export-do-not-export.spec.ts:234` 的前三步現在通過（被標記的指令文字不在 bundle、對照組的錄影帶到、被標記的錄影以 `contains-withheld` 宣告省略），第 4 步因為 spec 沒有範圍、對照組的 `id` 是待確認而失敗，跟紅單上其他幾個同一類，留給 e2e 修復那一片。
- **CHK037 要重量**：D6 在有待確認時多走一次選取範圍。
- **`writeAnswerMarks` 的發布**：`ingestEvent` 在交易裡就把列發布到事件匯流排；第二塊以後被拒而回滾時，已發布的第一塊不存在。今天每一塊通過的檢查跟第一塊相同，這種情況走不到；沒有做「提交後才發布」。

### 切換：切片 E、E2、D4（T025、T022）

提交：`5af39c5d`（E，10 檔 +298／−24）、`960fc65c`（E2）、`fdd7f550`（D4，28 檔）。

| 檢查 | 結果 |
|---|---|
| E：紅單上的 e2e | 每個 spec 照操作者的做法，在匯出前把待確認的組答「交付」：對話框裡用 `answerPendingInDialog`，經 bridge 用 `answerPendingViaBridge`。記錄的與斷言的都沒有改，沒有加範圍。對話框加 test id：`export-unanswered`、`export-question-{deliver,withhold,split}`、每個數字的 `export-inclusion-<key>`、`export-completed-included`；完成畫面的扣下那一行帶 `data-out-of-scope`、`data-unanswered`、`data-operator-excluded` |
| E：審查改掉的兩處 | (1) 對話框在解析計畫時卸下包含區段，`answerPendingInDialog` 在那時被呼叫會回 0，回答之後的等待也會在載入狀態就通過：改成每一輪先等計畫出現，回答後等新的計畫。(2) T025 原本斷言「範圍內」減少的數等於「已排除」增加的數；回答的註記是 `system` 列、一律交付（`state.ts:285`），改成把兩次對話框之間寫入的列加回「範圍內」 |
| E：T025 | `e2e/export-delivery-counts.spec.ts`：一個有範圍的專案，範圍內、範圍外、沒有主機的列各有。對話框、完成畫面與檔案（json 的 `delivery`、bundle `manifest.json` 的 `exportPlan.counts`）三處數字相同，標記一個指令之前與之後各比一次 |
| E 的 CI（`5af39c5d`） | unit 三個 OS 綠；e2e 1/3 與 3/3 綠（`evidence-views` ×2、`export-do-not-export`、`export-preview`、T025）；e2e 2/3 只剩 `http-body-search:236`；install-smoke（Linux、Windows）過了 canary，停在 `packaged-smoke:369` |
| E2：activity／session 的計畫看不到自己的回答 | `http-body-search:236` 找到的是產品的缺陷，不是 spec 的：範圍是一個活動或一整個 session 時，計畫用檢視的快照當它的位置，註記也在那個位置讀，所以檢視畫好之後寫的回答永遠看不到；解析與執行都因 `deliveryMarkSince` 拒絕（`policy-changed`），對話框再也出不了計畫。只要檢視之後寫過任何一筆交付註記，任何 session 匯出都會這樣。改成每種範圍都取計畫自己的快照；活動與 session 的列仍以 `subset.snapshot` 為界（`iterateExportSelection` 對這兩種不讀計畫的快照）。`test/delivery/answer-groups.test.ts` 三案（session、活動、檢視之後的「不交付」）先以 `policy-changed` 失敗，改後 17／17 |
| E2：packaged smoke | `packaged-smoke.spec.ts:369` 期待投影，因為舊政策自己省略 loopback 的證據（#329）。那個政策沒了，bridge 的回答全答「交付」，鏈是完整的，spec 不再測到省略。`answerPendingViaBridge` 接受 `{ withhold: [...] }`、回傳兩種答案各自的鍵；smoke 把 `host:127.0.0.0/24` 答「不交付」，有 mitmdump 時斷言它答了。投影的斷言不變。鍵是 `hostGroupOf('127.0.0.1')`（`scope-evaluator.ts:200`）。寫入者回報用照 proxy addon 寫法寫的一列確認過這個鍵；探針沒有留下，協調者沒有重跑 |
| D4：非 bundle 的 seal | json、ndjson、timeline、HAR 經 `data:executeExportPlan` 匯出時，檔案發布前寫一列 `system:export_sealed`（裁定 25），`delivery` 是 FR-113 的紀錄。runner 的 `beforePublish` 在完成檢查之後、連結之前：seal 寫不進去，匯出失敗、什麼都不發布；之後發布失敗，那一列留著（S19 註記 (a)） |
| D4：bundle 的 seal | 計畫的 bundle 的 seal 帶同一份紀錄（裁定 26；`format: 'bundle'`，沒有檔案雜湊）。寫入時收集寫出的列 id，它們的雜湊不等於計畫摘要的 `selectedIdsSha256` 就拒絕（`source-unavailable`），紀錄不會說得比交出去的多 |
| D4：兩個 verifier | 同一個修改裡學會這個欄位：`delivery` 不是物件或 `v` 不是 1，跟未知欄位一樣回「不支援」；`exportId` 不是 seal 自己的、或 `format` 不是 `bundle`，是 seal 不符 |
| D4：協調者定的，不是裁定 | `sealVersion` 不升，`delivery` 是可有可無的鍵：舊 verifier 對未知的鍵與未知的版本一樣回「不支援」，升版換不到什麼，而直接 bundle 的 seal 在 D4 沒有 `delivery`。`exportId` 是計畫的 id，`at` 是 ISO 字串，`destination` 是 `'folder'`（類別，不是路徑）。算不出來的欄位（`policyVersion`、`rulesDigest`、`mappingsDigest`、`scopeBasis`、`unredactable`、`reclassified`）不放。計畫指紋本來就涵蓋 `basis`（`export-plan.ts:510–522`），只加測試 |
| D4：測試的契約改變 | 之後的每一次匯出都會交出前一次的 seal（`system` 列），所以 `scope-mask-export-paths` 與 `filtered-export` 把它分開數；`export-plan-ipc` 改讀列 id，不搜文字，因為 seal 寫著鏈頭。內嵌的 verifier 變了，三組產生的向量（depth、provenance、basic paths）重新產生：只有 verifier 的雜湊與它下游的雜湊改變 |
| 合併後的樹（`fdd7f550`，沙箱外） | build 與 export worker；四個 gate 通過（503 個原始檔，allowlist 9 項；i18n：這條分支刪掉的 26 個字串沒有一個被斷言）；229 個測試檔（掃樹測試、`test/delivery`、`kinds`、`extensions`、`alert`、`db`、所有呼叫 `buildExportPlan`／`resolveExportPlan`／`validateExportSources`／`executeExportPlan` 的測試、所有 seal、verifier、bundle、HAR 與 door 的測試、連接埠與 PTY 檔）：224 個通過、5 個略過（pwsh ×4、效能測試），0 個失敗；3,427 個測試通過、152 個預期失敗 |
| `fdd7f550` 的 CI | 9 項全綠：unit 三個 OS、e2e 1/3 到 3/3、install-smoke（Linux、Windows）、GitGuardian。`d49c1a59` 記下的紅單全部轉綠，這是切換分支第一次整輪綠 |

沒有涵蓋的（這三片）：

- **HAR 沒有比對寫出的列 id**：bundle 有（上表），計畫的 HAR 沒有；它的守門仍是執行時的 `validateExportSources`。沒有加。
- **經 API 的匯出**：`/api/export/bundle` 的 seal 沒有 `delivery`，`/api/export/har` 不寫 seal。裁定 29（2026-12-04 深夜）之後在 D5 做。
- **CHK037 要重量**：D6 在有待確認時多走一次選取範圍。
- **Q19 的推論**（沒有設範圍的專案匯出 0 列）：還沒量。
- **e2e**：只在 CI 跑，本機沒有跑。

### 切換：切片 D5、D5b、D5c、D7b（T016、裁定 28、29）

提交：`f9d6d30c`（D5）、`ac20f904`、`fa9235d8`、`0941bab3`（D5 的 CI 修正）、`dd62d9ba`（D5b）、`23902d78`（D5c）、`b3668e63`（D7b，16 檔 +125／−312）、`895427f2`（D5、D7b 的文件）。

| 檢查 | 結果 |
|---|---|
| D5：API 的五個出口 | `GET /api/events`、`GET /api/events/search`、`GET /api/http-body/:sha`、`POST /api/terminal/replay`、`GET /api/export/har` 各自在路由裡呼叫 `deliver()`；`src/core/delivery/read-answer.ts` 放呼叫前後兩半（`requestForRows` 在讀完列之後才取快照，`collectDelivery` 收 `deliver` 產出的東西）。回應帶 `excluded`（兩層、四個理由合計）與 `delivery`（`{ basis, result }`）。讀取不寫鏈（plan D24）。被扣下的 body 或 `command_end` 回 404，跟不存在的一樣 |
| D5：裁定 29 | `GET /api/export/har` 用計畫 HAR 的寫入器寫進私有暫存目錄，寫一列 `system:export_sealed`（`destination: 'api'`，帶那些位元組的 SHA-256），再送出；seal 寫不進去回 500、什麼都不送。`POST /api/export/bundle`（與 `redlog-cli export bundle`）的直接 bundle 在同樣的寫出 id 檢查之後 seal，帶 `delivery`。`DeliveryDestination` 拿掉 `'cli'`：伺服器分不出 CLI 與其他呼叫者 |
| D5：刪除 | `exportHar`、`bodyDeliverableForExport`、`redact-export.ts`、`scope-sanitize.ts` 的範圍遮蔽（只留 `ScopeForSanitize` 介面）、`eventsToNdjson` 的遮蔽選項。四個測試檔跟著它們的對象刪除 |
| D5：gate | `single-exit` 不再有「還沒接上」的清單；`EXIT_SERIALIZER_BASELINE` 9 → 8；`no-withheld-api.property` 的每個 API 出口都是一般的 `it`（預期失敗少 5 個） |
| D5：測試的契約改變 | 經 API 讀回列的測試先回答那些列（沒有歸屬的列扣下，FR-112）。`api-http-body-scope` 的「沒有範圍，每個 body 都給」改成回答之前 404 |
| D5：重新產生的 fixture | `basic-paths.golden.json`、provenance 與 depth 向量：直接 bundle 的 seal 多 `delivery`。depth bundle 逐列核對：只有 seal 那一列的 `data`（多一個鍵）、`hash`、`signature` 與跟著它的 manifest 檔改變，其他 8 列與 `events_logged.jsonl` 位元組相同 |
| D5 的 CI | 四支 e2e 經 API 讀自己擷取的列，現在讀不到待確認的列（cli-smoke、command-io、recording-pause、terminal-enrollment）：`ac20f904` 讓測擷取的 spec 經 `window.redlog.events.query` 讀，測 API 或 CLI 的 spec 先回答。斷言沒有改。Windows 上一個 D5 新增的案例在序列化的 JSON 裡找含反斜線的路徑，`fa9235d8` 改成斷言解析後的值。`recording-pause:141`：`scope_violation` 列是推導列，跟它判斷的待確認列一起扣下，`0941bab3` 把那個檔的兩次 `system` 讀取也改成經 app 查詢 |
| D5b：讀取的判斷範圍 | 四個讀取交給 `deliver` 的快照是被問的列、每列 `_causes[0]` 指到的列（一跳）、與兩者同一個 `operationKey` 的每一列（`closure.ts`、`loadClosureRequest`）。HAR 仍用整個專案：它的檔案帶 `summary.marks`，`selectorsUnresolvable` 要數全部。屬性測試（400 次）：`deliver` 對閉包的結果等於對整個專案的結果，只差那一個計數；資料庫測試：讀取層等於純函式的閉包 |
| D5c：註記的讀取 | `readDeliveryMarks` 一句查詢，依 `subtype` 欄位走 `idx_events_agent_subtype_ts`，不再分頁走每一列 `system`。`subtype` 欄位與 `data` 由同一次鏈上寫入產生，補值用 `json_extract`，append-only trigger 禁止改兩者。基準在讀出之後套用：放進語句會讓查詢計畫改走 `idx_events_type`。測試：結果等於舊的分頁迴圈（四筆註記之間 530 列 `system`）；讀取只準備一句、查詢計畫沒有 SCAN；`export-plan-single-pass` 每個計畫少走一次 |
| D7b：刪除 | `src/core/db/do-not-export.ts` 與 `CREATE TABLE do_not_export` 刪除；allowlist 10 → 8。黃金表 27 移除（剩 29 張）；種類表 #27 併入 `FOLDED`（審查文字接受）；種類字面值的基準 288 → 286、317 → 315（量到的值） |
| D7b：凍結的集合 | 刪除之前，用舊程式印出側表對每個指令成對案例與 `operationKey` 案例給的答案；這些集合變成轉換後的期望值，所以註記涵蓋的至少是側表涵蓋的（FR-008、2026-12-03 的指令成對裁定）。轉換後每個案例照原樣通過。只測側表的案例（它的查詢計畫、bundle 旁邊的側表標記）刪除 |
| D5 的最後一次執行（沙箱外） | 四個 gate（503 個原始檔，allowlist 10 項）；245 個測試檔：239 個通過、5 個略過、1 個失敗（depth 向量，還沒有重新產生）；3,708 個測試通過、147 個預期失敗。重新產生之後，讀向量與 golden 的 14 個檔：194 個測試通過、2 個預期失敗、0 個失敗 |
| D5b（沙箱外） | 四個 gate；197 個目標檔加 `test/{kinds,extensions,alert,db,delivery}/`（56 個檔），0 個失敗，預期失敗 147 個 |
| D5c（沙箱外） | 四個 gate；248 個檔，修正走訪次數之後 0 個失敗，預期失敗 147 個 |
| D7b（沙箱外，`b3668e63` 的樹） | 四個 gate（503 個原始檔，allowlist 8 項）；249 個測試檔：243 個通過、6 個略過（pwsh ×3、git-bash、效能測試，以及 `bundle-requires`：它要完整的 `out/`，那個 worktree 沒有），0 個失敗；3,724 個測試通過、147 個預期失敗 |

API 讀取的時間（6 萬列鏈上加 1 萬列 logged 的合成列，直接呼叫 handler，各 3 次，ms）：

| | `GET /api/events?limit=100` | `limit=1000` | `/api/events/search?q=nmap` |
|---|---|---|---|
| D5 之前 | 1–8 | 12–17 | 69–108 |
| D5（`f9d6d30c`） | 448–1,105 | 474–543 | 534–691 |
| D5b（`dd62d9ba`） | 24–36 | 63–64 | 75–84 |
| D5b 加 1 萬列 `system` | 290–452 | 320–383 | 384–591 |
| D5c（`23902d78`）加 1 萬列 `system` | 25–68 | 88–98 | 100–119 |

D5、D5b、D5c 對同一個專案回傳相同的 `count` 與 `excluded`。加了 1 萬列 `system` 是另一個專案，那兩行只互相比較（78／22、784／216、87／13，兩行相同）。

### 切換：切片 D8、D9，Q19 與 CHK037（裁定 30、31；合併條件）

提交：`5dfa355f`（D8，17 檔 +127／−15）、`2a023cf2`（D9，6 檔 +429／−3）。

| 檢查 | 結果 |
|---|---|
| D8：「交付」一行（裁定 30） | `DeliverySummary.deliveredByDecision`：交付而理由是 `answer` 或 `rule` 的列，兩層合計，在 `deliver` 已知理由的地方計數。計畫的 `inScope` = `delivered - includedOutOfScope - deliveredByDecision`；對話框在「範圍內」之後多一行（`export-inclusion-byDecision`，zh-TW「交付」，en「Deliver」），數字為 0 時不顯示。介面不計算 |
| D8：鏈上的紀錄不動 | `recordDelivery`／`DeliveryRecord` 沒有改；`basic-paths.golden.json`、depth、provenance 與 evidence 向量、`export-delivery-seal` 沒有重新產生就綠。`export-plan-golden.json` 每個案例多 `"deliveredByDecision": 0`，沒有一個既有的值改變（那個 fixture 沒有回答「交付」的列） |
| D8：US2 (c) | `test/delivery/answer-groups.test.ts`：答一組「交付」，待確認減掉那一組的列數，「交付」加同樣的數，已排除與範圍外不動；再答另一組「不交付」，已排除加那一組的列數，「交付」不動；每一步各行加總等於總數。「範圍內」每寫一列註記加 1：回答的註記本身是鏈上的 `system` 列（修訂 S43 的註記） |
| D8：RED | 寫入者回報，協調者沒有重做：三處各做突變再還原：`deliver.test.ts`（把每一列非「這次包含」的交付列都算進去：`expected 3 to be 1`）、`answer-groups.test.ts`（舊的 `inScope` 公式：`expected 11 to be 1`）、`export-preview-truth.test.tsx`（拿掉那一行） |
| D8：檔案 | FR-045 的檔案帶整個 `DeliverySummary`，所以 json 的 `delivery`、NDJSON 的 `_delivery`、HAR 的 `_redlog.delivery` 多這個鍵。沒有 golden 釘住真實檔案的摘要位元組；兩個 verifier 不讀這個摘要的鍵 |
| D8：`rule` | 今天沒有東西寫規則，所以沒有測試讓 `deliver` 回答 `rule`；型別與程式都允許 |
| D8（沙箱外） | 四個 gate（503 個原始檔，allowlist 8 項）；498 個測試檔（所有規劃或執行匯出的測試、所有 renderer 測試、掃樹測試、`test/{kinds,extensions,alert,db,delivery}/`）：493 個通過、5 個略過（pwsh、git-bash、效能測試），0 個失敗；6,090 個測試通過、154 個預期失敗 |
| D9：舊專案的標記搬上鏈（裁定 31） | `src/core/delivery/carry-over.ts` 的 `carryOverDoNotExport(who)`：沒有 `do_not_export` 表回 `null`；有就依 `rowid` 讀 `event_id`，每 `MAX_MARK_IDS` 個一列 `withhold`／`operator-excluded`／`ids` 註記（多於一列時共用 `batch`），與 `DROP TABLE` 在同一個交易；丟錯就整個回滾、清掉鏈頭與計數的快取、再丟出。不是非空字串的 id（`''`、`NULL`）不指向任何一列、選擇器也放不進去，略過並計數：否則一個這樣的 id 會讓每一次開啟都失敗、表裡其他標記都搬不上去（協調者的決定） |
| D9：呼叫位置 | `startProject` 在 `bindDBEngagement` 之後、`startProjectResources` 之前，用開啟時的身分（`opening.engagementId`、`opening.operatorId`），在自己的 `try` 裡：失敗時 `noteDbError('delivery-carry-over', …)`，表留著，下次開啟再試，不讓開啟失敗。`ingest` 寫 `system` 列在那個時間點需要的（綁定的 engagement、入口、暫停狀態對 `system` 列不適用、事件匯流排）都已就緒；寫入者讀程式回報；協調者只讀了 `ingest` 開頭的 engagement 檢查；沒有在真的開啟流程裡跑過 |
| D9：測試（`test/delivery/carry-over.test.ts`，17 案） | D7b 凍結的六個集合（指令成對兩案、`operationKey` 四種角色）把列放進舊表再搬，期望值是同一組字面值；一列表 → 一筆註記，`MAX_MARK_IDS + 1` 列 → 兩筆、依 `rowid`、同一個 `batch`；搬過一次表就不在、第二次 `null` 不寫；空表刪掉不寫；沒有表 `null`；另一個專案的 `who` 讓寫入被拒：丟錯、沒有註記、表完整、換對的 `who` 再搬；第二筆註記在資料庫被 `TEMP` trigger 拒絕：第一筆一起回滾、表的 5,001 列都在，拿掉 trigger 再搬，鏈驗證通過；`''` 與 `NULL`；匯出計畫把搬過的指令扣下、算進已排除、不在選取裡 |
| D9：RED | 寫入者回報：拿掉略過的篩選，兩個略過的案例失敗、其餘的通過；還原後與備份比對沒有差異。協調者沒有重做這個突變 |
| D9：開啟順序 | `stop-project-order` 的特徵測試與 golden 多一行 `carryOverDoNotExport(...)`（三處，手改，測試以手改的 golden 通過）；另一案讀 `src/main/index.ts`，確認呼叫在 `try` 裡、`catch` 呼叫 `noteDbError`。`single-exit` 把 `carry-over.ts` 登記為 `delivery` 讀取者，`EXIT_BASELINE` 不變 |
| D9（沙箱外，疊在 D8 上） | 四個 gate（504 個原始檔，allowlist 8 項）；256 個測試檔：1 個失敗，`engagement-is-the-project`：它規定 `startProject` 只在兩處讀 `config.engagement.id`，第一版的呼叫多了一處；改用 `opening` 的身分後，讀 `src/main/index.ts` 的 45 個檔加 D9 的檔：42 個檔，566 個測試通過、7 個預期失敗、0 個失敗 |

#### Q19：沒有設範圍的專案匯出什麼（合併條件第 4 項）

探針（暫時的檔，複製進 `test/`、跑一次、刪掉；沙箱外，假的 `HOME`，不開連接埠：直接呼叫 API 的 handler），`5dfa355f`（D8）的樹。合成的 866 列：400 列有主機的 shell（200 個指令的開始與結束，`target_via: explicit`）、200 列沒有目標的 shell（`ls -la`，`none`）、150 列 logged 的 HTTP（`extracted`）、50 列 DNS（`none`）、50 列 AI 工具呼叫（`none`）、10 列標記、6 列 `system`（錄製開始與結束）。三種設定，各對 json、ndjson、timeline、HAR、bundle 解析計畫（全部），再讀 `GET /api/events?limit=1000` 與 `/api/events/search?q=nmap`：

| 設定 | json／ndjson／timeline／bundle | HAR | `GET /api/events` | 搜尋 `nmap` |
|---|---|---|---|---|
| 沒有 `scope` 鍵（新專案） | 866 列中交付 16、待確認 850 | 150 列中交付 0、待確認 150 | `count` 16（標記 10、`system` 6）、`excluded` 850 | `count` 0、`excluded` 400 |
| `scope` 的兩個清單都是空的 | 同上 | 同上 | 同上 | 同上 |
| 設了範圍 `10.10.11.0/24`（對照） | 交付 566、待確認 300 | 交付 150 | `count` 566、`excluded` 300 | `count` 400、`excluded` 0 |

結果：沒有設範圍時，**擷取到的列沒有一列交出去**（shell、HTTP、DNS、工具呼叫，850／850 待確認；HAR 0 列；搜尋 0 列）。交出去的 16 列是操作者的標記與錄製開始、結束的 `system` 列：FR-021 表的末列「標記、`system:*`」是 `deliver`／`in-scope`，不看範圍。所以 Q19 的推論「0 列」對擷取的列成立，對整個專案不是字面的 0：多出的 16 列照 FR-021 交付，不是缺陷。五種格式的數字相同；三處的 `deliveredByDecision` 都是 0（沒有回答）。對照組的 300 列待確認是沒有目標的 200 列 shell、50 列 DNS、50 列工具呼叫（FR-021「沒有確定的目標」→ `ask`）。

#### CHK037：計畫解析的時間，交錯量測（合併條件第 5 項）

同一支探針（6 萬列：5 萬列鏈上的 shell、1 萬列 logged 的 HTTP，列都帶戳記；範圍 `10.10.11.0/24`、`*.megacorp.htb`；json／全部；每次執行在行程內解析三次），沙箱外，`maxWorkers=1`。兩邊交錯跑三輪：`main`（`efc361d5`，切換之前）一次、分支頭（`2a023cf2`，D9）一次，再來一輪，讓兩邊在同樣的負載下。每一次執行前記 `uptime` 的負載（1／5／15 分鐘）：

| 輪 | `main` 負載 | `main`（ms） | 分支頭負載 | 分支頭（ms） |
|---|---|---|---|---|
| 1 | 3.97／3.72／5.89 | 885／832／847 | 4.27／3.80／5.88 | 1,691／1,580／1,543 |
| 2 | 6.01／4.19／5.97 | 877／815／840 | 5.34／4.13／5.92 | 1,593／1,572／1,591 |
| 3 | 4.75／4.06／5.86 | 881／836／842 | 4.42／4.02／5.82 | 1,563／1,536／1,562 |

| | 次數 | 中位數 | 最小–最大 | 語句執行次數 | 全表掃描 | 結果 |
|---|---|---|---|---|---|---|
| `main`（`efc361d5`） | 9 | 842 ms | 815–885 | 60,121 | 0 | 交出 60,000 列，其中 5,000 列遮蔽 |
| 分支頭（`2a023cf2`） | 9 | 1,572 ms | 1,536–1,691 | 45,357 | 0 | 交出 45,000 列；扣下 5,000 列範圍外、10,000 列待確認 |

每次解析多約 0.73 秒（約 1.87 倍），語句少 25%（逐列查詢只查交出的列）。多出來的是兩次走訪：判斷用的快照（D2，前一節量到約 +0.22 秒）與待確認時的問題組（D6，只在有待確認的列時走）；這是讀語句清單得到的，沒有逐片二分。T013 的註記要求：變慢到操作者看得出來時，先回報再合併。這組數字放進給擁有者的最終驗收結果。第一次交錯量測（同一天稍早）`main` 那一側缺 `out/main/export-worker.js`，三次都沒有跑起來，那一輪的分支頭數字（1,507–1,745 ms）不拿來比。

#### 每個出口用同一個 `deliver()`（合併條件第 6 項）

證據都是會失敗的測試，CI 每次都跑：

- `test/delivery/single-exit.test.ts`：每一條 API 路由、每一個回傳事件內容的 IPC 頻道、每一個 CLI 子指令都有標籤；標 `deliver` 的處理區塊必須呼叫 `deliver()`，「尚未經 `deliver()`」的清單是空的（D5）。讀取原語只能出現在登記過的讀取者裡（`EXIT_BASELINE` 11、`EXIT_SERIALIZER_BASELINE` 8）。
- `test/delivery/no-withheld.property.test.ts`：五種格式經 IPC 匯出，與 oracle 比對，被扣下的列一列都不在輸出裡。
- `test/delivery/no-withheld-api.property.test.ts`：API 的五個出口同樣比對（D5 起都是一般的 `it`）。
- `test/delivery/operation-unit.test.ts`：指令、HTTP 往返、WebSocket 連線、AI 工具呼叫各是一筆操作，扣下任一列整筆扣下，不會一半交付。
- `test/delivery/closure.property.test.ts`：讀取只把閉包交給 `deliver`，結果與對整個專案相同（D5b）。

#### 合併（2026-12-05）

擁有者的審查文字列了八項合併條件（[DECISIONS 2026-12-05 §2](../../docs/records/2026-12-05/DECISIONS.md)）。合併當下各項的狀態：

| # | 條件 | 狀態 |
|---|---|---|
| 1 | 最新提交的 CI 全部通過 | `f56f1050`：9 項全綠（unit 三個 OS、e2e 1/3 到 3/3、install-smoke 的 Linux 與 Windows、GitGuardian） |
| 2 | 完整建置後 `bundle-requires.test.ts` 正常執行 | 三個 OS 的 unit 記錄都有 `✓ test/bundle-requires.test.ts (1 test)`，能力表的 `built-main` 一行：1 個檔、執行 1、略過 0、`required`。略過數等於基準：linux 30／30、darwin 34／34、win32 819／819（921 個檔） |
| 3 | 舊專案升級後不交付狀態不失效 | D9（裁定 31），上一節。沒有用真的舊版專案在 app 裡開過 |
| 4 | Q19 | 上面「Q19」一節：擷取的列 0 列交出；16 列標記與 `system` 列照 FR-021 交付 |
| 5 | CHK037 | 上面「CHK037」一節：中位數 842 ms → 1,572 ms |
| 6 | 所有出口同一個 `deliver()` | 上面列的五支測試 |
| 7 | `verification.md` | 這個檔 |
| 8 | `tasks.md` 與 PLAN | T013–T017、T025、T031、T032 打勾；T020、T022 留著並寫明還剩什麼 |

第 4、5 項的結果交給擁有者決定：裁定 32（[DECISIONS 2026-12-05 §4](../../docs/records/2026-12-05/DECISIONS.md)），「CI 綠就合併」。PR [#1029](https://github.com/guan4tou2/REDLOG/pull/1029) 於 2026-12-05 12:25 以合併提交 `050137bb` 進 `main`：T014–T017 與 T031、T032 在同一次合併（裁定 18）。

## Operational Verification

Risk surface: capture / packaging

還沒有執行。Phase 1 改的是匯出與 API 讀取，不改擷取；T006–T008 的測試守的是「擷取不看範圍」。bundle 的格式在 Phase 3 才換版，那時需要打包後的煙霧測試（verifier 隨包）。

## Release Impact

Phase 1 全部合併之後的預期，還不是結果。切換（T014–T017、T031、T032）已於 2026-12-05 合併（`050137bb`），下表的「Breaking」「CHANGELOG」「Upgrade note」三行對它是結果：

| | |
|---|---|
| User-visible | yes（匯出對話框的包含區段、活動紀錄的一個鍵） |
| Breaking | yes（`do_not_export` 表與相關 IPC 刪除；匯出請求的欄位改名；沒有相容層） |
| Packaging affected | no（Phase 3 才是） |
| CHANGELOG updated | yes（2026-12-05，切換的那一則，含升級說明） |
| Upgrade note required | yes：沒有設範圍的專案、2026-11-15 以前錄的列、沒有主機的指令，回答之前不交出；舊的「不匯出」標記第一次開啟時搬上鏈（裁定 31） |
| Packaged smoke required | no（Phase 3 才是） |

## Gates

| Gate | Result | Date |
|------|--------|------|
| Clarify | 5 個候選問題，沒有一個需要擁有者在 Phase 1 開始前回答：4 個由修訂 S19 的註記回答（協調者的決定，不是裁定），1 個留到 Phase 2 | 2026-12-03 |
| Checklist | [`checklists/delivery-phase1.md`](checklists/delivery-phase1.md)：38 項，28 項通過，10 項不通過；10 項的處置：8 項由 S19 的註記補上，1 項留到 Phase 2，1 項改成量測 | 2026-12-03 |
| Analyze | 32 項：1 項 CRITICAL（判斷題）、8 項 HIGH、16 項 MEDIUM、7 項 LOW。27 項由 S19 處置（F29、F30 只處置一部分），2 項等擁有者，2 項不改，1 項留到 T011 的簡報前核對 | 2026-12-03 |
| Converge | 未執行：實作還沒有合併。每個 Phase 的 Gate 通過後執行 | |

三個 gate 都由 Sonnet 子代理照 Spec Kit 的技能執行，讀的是 `0e7c2a02`（修訂 S18）的 `spec.md`、`plan.md`、`tasks.md`。子代理的輸出是模型的輸出：下表「核對」一欄寫「開檔」的，是協調者自己開了那一行或跑了那個指令；寫「讀文」的，是協調者讀了規格的相關條文後同意；寫「未核對」的沒有進入任何條文。

### Analyze 的 32 項

| 編號 | 嚴重度 | 發現 | 核對 | 處置 |
|---|---|---|---|---|
| F01 | CRITICAL（判斷題） | 憲章要求 `spec.md` 不規定實作；FR 寫了檔名、函式名、trigger、PRAGMA | 讀文 | 不改。規格 071–076 是同一種寫法，Phase 1 的 gate 就是對這些模組名定義的。這是對憲章那一句的已知偏離，留給擁有者決定要不要搬到 plan |
| F02 | HIGH | Phase 1 說遮蔽不變，T014 卻在 Phase 1 刪掉兩份遮蔽實作；遮蔽引擎在 Phase 4 | 開檔（`redact-export.ts:76-125`） | plan D33；T014 的註記與 RED 案例 |
| F03 | HIGH | FR-112 的 (3)、(4)、(7)、(8) 要到 Phase 5、10、2 才做得到 | 讀文 | T009 的註記 |
| F04 | HIGH | T003 的「每一格」含規則與樞紐的格 | 讀文 | T003 的註記 |
| F05 | HIGH | T002 要在 Phase 1 斷言 stub 數與附件，兩者在 Phase 3 | 開檔 | T002 的註記 |
| F06 | HIGH | Phase 1–4 之間，交付把沒設範圍當待確認，目標頁仍當範圍內 | 讀文 | T012 的註記 (3)：記為已知的過渡不一致，T060 收掉。沒有把 T060 提前 |
| F07 | HIGH | T009 的兩個突變要 T056 的機制 | 讀文 | T009 與 Gate 行的註記：Phase 1 人工執行 |
| F08 | HIGH | Gate 要一支 e2e，沒有任務建立它 | 讀文 | 新任務 T025 |
| F09 | HIGH | R23、R24 各指兩項裁定 | 開檔（`docs/records/2026-11-14/DECISIONS.md:164`） | spec 的註記；不重編號 |
| F10 | MEDIUM | `health()` 屬於 074，T005 沒有過渡 | 讀文 | T005 的註記 |
| F11 | MEDIUM | T018 的「以後一律」背後沒有規則 | 讀文 | T018 的註記：移到 T033／T038 之後 |
| F12 | MEDIUM | T023 的樞紐格到 Phase 5 才綠，且不在 Gate 行 | 讀文 | T023 與 Gate 行的註記 |
| F13 | MEDIUM | `basis.scopeVersion` 在 Phase 10 之前都是 `null`，重跑測試還原不了範圍 | 讀文 | FR-113 的註記 (b)；T022 的註記 (3) |
| F14 | MEDIUM | 第 4 版 verifier 對 manifest 欄位有白名單；Phase 1 的 bundle 把計數放哪裡沒有寫 | 開檔（`bundle-verify.ts:51`、`:66`、`:155`、`:319`；`tools/redlog-verify.py:480`） | T022 的註記 (1)、(2) |
| F15 | MEDIUM | `api-server.ts` 有路由不在 FR-113 的三張清單裡 | 開檔（`/api/loot/scan` `:595`、`/api/http-verify` `:616`、`/api/marker` `:579`、`/api/screenshot` `:630`、`/api/events/seed` `:340`、`/api/sanitize` `:850`） | T021 的註記 |
| F16 | MEDIUM | T019 等 074，tasks 沒有寫 | 讀文 | T019 的註記 |
| F17 | MEDIUM | 沒有任務寫 `target_basis: session-command`，FR-022 第 3 項的基本情況沒有歸屬 | 讀文 | T012 的註記 (2)：協調者的推論，T004 的 fixture 會驗 |
| F18 | MEDIUM | 「以今天的承接過渡」會讓 `ls`、`cd` 承接全域目前目標 | 開檔：發現的前提已經過時。`_ingest.target_via` 今天已經寫在列上（`src/core/ingest/stamp.ts:41`、`:194`），全域目前目標的承接已經不存在（`src/core/ingest.ts:300-305`；`ACTIVE_TARGET_FALLBACK_TYPES` 在 `src/` 找不到） | T012 的註記 (1)：直接讀 `target_via`，不需要過渡 |
| F19 | MEDIUM | T000 寫的 T075 不存在；Q5 已裁定 | 開檔 | T000 的註記 |
| F20 | MEDIUM | Domain References 指到 T090 與已取消的詞 | 開檔 | 直接改成 T095、Exclusion Rule |
| F21 | MEDIUM | US9 的 Independent Test 還寫 `personal` | 開檔 | US9 的註記 |
| F22 | MEDIUM | FR-020 把扣下規則的理由寫成 `rule` | 開檔 | FR-020 的註記 |
| F23 | MEDIUM | FR-008 (c) 讓一列在規則扣下整筆操作時仍是交付，與 (a)、情境 8 相衝 | 讀文 | FR-008 (a) 與 US3 情境 8 的註記：(c) 是 (a) 的例外 |
| F24 | MEDIUM | 規格 021（Verified）的檢視篩選讀 `scope.personalDomains`；T020 刪掉設定鍵與讀者 | 開檔（`specs/021-personal-traffic-visibility/spec.md` FR-001、FR-004、FR-005） | **等擁有者**：矛盾表新增一列；T020 的註記 |
| F25 | MEDIUM | `fast-check` 不在 `package.json` | 開檔 | **等擁有者**（下載）：T002 的註記 |
| F26 | LOW | spec 說允許清單為空，plan 允許 074 的讀取服務 | 讀文 | FR-090 的註記：兩句講的是不同的清單 |
| F27 | LOW | T019 的 RED 沒有說跑在哪個面 | 讀文 | T019 的註記：操作者的 IPC 路徑 |
| F28 | LOW | FR-097 的刪除表少了幾個名稱；T097 在 Phase 9 | 開檔（`scripts/verify-specs.mjs:113-135`、`export-plan.ts:40-41`） | Phase 1 引言的註記 (5) |
| F29 | LOW | FR-005、FR-027、FR-030、FR-034、FR-035 沒有任務 | 讀文 | FR-035 的一半歸 T017（註記 (2)）。FR-005 的投影依 plan「順序」等 074。其餘三條屬於 Phase 2，未處理 |
| F30 | LOW | S4、S6、S16 之後留下的舊詞 | 讀文 | Phase 1 引言的一處已註記；plan 與 Phase 2 之後的幾處不改 |
| F31 | LOW | FR-042 的項目編號與修訂的排列順序 | 讀文 | 不改：只是順序 |
| F32 | LOW | `flow_ids`、`producer`、`host` 三種選擇器沒有寫入者 | 未核對 | 未處理：T011 的簡報前，核對 FR-003 每一種選擇器在 Phase 1 有沒有寫入者 |

### Clarify 的 5 個候選問題

| 題 | 問題 | 處置 |
|---|---|---|
| 1 | 勾「這次包含」之後，「範圍外」一列的數字與顯示 | FR-031 的註記：數字不變 |
| 2 | 選取的列都是被規則扣下的，那個鍵做什麼（寫 `clear` 不會改變狀態） | 留到 Phase 2：T033 的註記。Phase 1 沒有規則，不會發生 |
| 3 | `target_basis: session-command` 由哪個 Phase 產生 | T012 的註記 (2) |
| 4 | Phase 1 沒有 stub，`stubIdsSha256` 與 bundle 的 `evidence.kind` 是什麼 | FR-113 的註記 (c)；Phase 1 引言的註記 (3) |
| 5 | 檔案寫完、seal 寫不進去時怎麼辦 | FR-113 的註記 (a)：固定順序，seal 失敗就是匯出失敗 |

### Checklist 不通過的 10 項

| 項 | 處置 |
|---|---|
| CHK010、CHK023（CSV） | FR-040 的註記：CSV 不在 Phase 1 |
| CHK011（seal 寫不進去） | FR-113 的註記 (a) |
| CHK012（Phase 1 的 `stubIdsSha256`） | FR-113 的註記 (c) |
| CHK013（「範圍外」一列） | FR-031 的註記 |
| CHK014（鍵遇到被規則扣下的列） | T033 的註記（Phase 2） |
| CHK015（「最新」的排序鍵） | FR-004 的註記：鏈上的位置 |
| CHK020（`session-command`） | T012 的註記 (2) |
| CHK024（Phase 1 bundle 的 `evidence.kind`） | Phase 1 引言的註記 (3) |
| CHK037（`deliver()` 沒有效能目標） | 不加目標值。T013 的註記加一項量測：5 萬列以上的專案，計畫解析在改動前後各量一次，數字記在這個檔 |

### 等擁有者的兩件事

1. **規格 021 的檢視篩選（T020 之前）。** 刪掉 `scope.personalDomains` 會一併拿掉時間軸、搜尋、Transcript、HTTP History 與 Loot 預設隱藏個人網域流量的行為。沒有找到對這一項的裁定。
2. **`fast-check`（T002 之前）。** 加入 devDependencies 需要下載。

兩件都不擋 T001、T006–T009、T021。

## 2026-12-07 R2a-2／R2b／R2c 交付檔案遮蔽

- 實際匯出 worker 驗證 JSON、NDJSON、時間軸。即使來源與 loot 列都在匯出時段以外，交付列的巢狀資料及保存輸出仍會遮蔽該值。驗證同一檔案保留原有的手動遮蔽、移除已替換的原始本文引用，並與預覽的遮蔽列數一致。
- HAR 經由匯出對話框與 API 驗證。案例涵蓋標頭、任意名稱的 Cookie、百分比編碼的敏感 query 欄位、已保存的本文與正確的檔案雜湊。範圍外紀錄經允許交付時仍使用相同遮蔽規則。
- macOS 本機的匯出與交付回歸共 66 檔，1,449 項通過、8 項預期失敗、13 項略過。typecheck、規格、架構與 i18n 檢查均通過。完整單元測試停滯後中止。巢狀 shell、轉送優先權、檔案監看與 spool 的 7 項失敗在變更前的基準 `38db2972` 重現。未執行 Electron 實機驗收。
- Q35 繼續沿用 S56 的暫時範圍。插件登記的字面 denylist 隨匯出套用，loot 重算採內建樣式。Bundle、一般 API 讀取與 T054 的匯出遮蔽區段仍由後續任務追蹤。

## R3 匯出遮蔽預覽（JSON、NDJSON、時間軸）

- IPC 測試以 103 個遮蔽欄位驗證總數、100 筆明細上限，以及同一欄位命中兩條規則時只計一次。預覽資料沒有原值、任意 JSON 鍵、原始路徑或事件 ID。
- 對話框測試驗證單一收合入口、剩餘欄位提示、個資切換後重算計畫，以及回復鍵盤焦點。另以工作量測試確認欄位預覽沿用原有的匯出選取走訪。
- macOS 本機的匯出、交付、介面與語系回歸共 78 檔。1,552 項通過、8 項預期失敗、13 項略過。建置與 typecheck、規格、架構、i18n 檢查通過。此切片尚未在 Electron 實際視窗驗收。

## HAR 欄位預覽與 loot 規則涵蓋說明

- 以實際 HAR 檔驗證預覽的欄位總數。網址、查詢參數、請求標頭及回應本文均計入。舊回應與未寫入檔案的本文預覽及備註均未計入。
- 既有 HAR 串流、API 匯出、工作量守門、匯出介面與語系測試涵蓋在內，10 檔共 186 項通過。建置與 typecheck、規格、架構、i18n 檢查通過。

## API、附件與檔案交付摘要

- 事件清單與搜尋、本文下載、終端回放使用同一套交付遮蔽。測試直接呼叫 API handler，並檢查有文字引用的本文無法改用同一雜湊的二進位引用取回原始值。
- 附件標示涵蓋截圖、錄影、二進位本文與 artifact。測試核對標示與勾選，並確認 Bundle v4 的檔案選取、計數和內容摘要不變。
- JSON、NDJSON、時間軸與 HAR 的摘要都有 `selection`。測試核對沒有扣下列的 `all`，以及只扣下非上鏈列的 `filtered`。用提交庫內既有的 pre-071 專案驗證，現行 JSON writer 仍輸出舊手動替代值，來源列、稽核與舊證據包仍通過原有驗證。
- macOS 候選版的匯出、交付、API、證據與介面回歸為 1,491 項通過、8 項規格標記的預期失敗、288 項略過。型別、規格、架構、語系與正式建置通過。環境拒絕開監聽 socket，Electron 原生視窗留待能啟動 Electron 的環境驗收。
- 全量回歸有 923 個檔案回報，`test/shell-status-live.test.ts` 卡住後中止。7 項 shell、spool 與檔案監看失敗在基線重現。此外，中途對照尚未更新的 HAR 預期得出 3 項失敗，更新後的最終候選回歸已通過這 3 項。
- Bundle v5、附檔、替代資料的雙驗證器與 Q32 遷移仍由 T040–T043、T052–T055 追蹤。排除規則裁定已更新 FR-010，規則引擎及其控制項仍由 T033 追蹤。

## 寫入遮蔽位置與突變檢查

- 命令及輸出位置掃描和標記欄位使用共用的 `scanWrite`。機密原文、既有位置與提示格式仍按舊契約寫入。寫入、標記、匯出、API 與交付回歸 1,329 項通過、8 項預期失敗、12 項略過。
- 基礎七類突變全部使各自的具名斷言失敗，對應基線全部通過。突變、交付與寫入端點合計 97 項通過。測試從暫存副本執行，不修改正式檔案；T037 的規則衝突格尚未落地。
- 基本路徑的 JSON 交付摘要新增 `selection` 後，基準只更新 JSON 檔長度及原始雜湊。逐列值、正規化雜湊及 Bundle 基準相同。


## 排除規則與範圍衝突

- 專案設定與全機設定的規則接入檔案計畫及 API。驗證命令 glob、目錄邊界、遠端來源、接收時間、操作範圍、專案排除優先，以及操作者明確回答勝過規則。測試也確認規則一變就拒絕舊計畫，JSON 交付不帶問題組與規則鹽。
- 只有規則造成排除時，時間軸檢查器停用清除，後端同樣拒絕寫入。已有手動註記時可清除該註記，之後依規則重新判定。
- 匯出、交付、API 與介面回歸 1,225 項通過。另跑 64 項，驗證九種突變，包含全機規則和範圍各自錯誤覆蓋衝突的兩個案例。API socket 案因本機不允許開監聽而由 CI 驗證。
- 此切片讀取既有設定。規則管理、增刪稽核、補寫既有列註記、活動紀錄多選，以及 Phase 5 的名稱／位址對應仍由原任務追蹤。路徑規則只比對實際記有工作路徑的列。


## 排除規則管理與活動紀錄

- 建立排除規則後，5,001 筆舊紀錄分成兩筆同批次標記。刪除規則後，已記錄的標記仍可撤回。
- 模擬規則檔寫入中斷。專案再次開啟時補齊規則移除稽核，原先的批次標記仍生效。
- 活動紀錄以 Shift 選取連續列，P 與右鍵使用相同交付狀態。規則單獨扣下全部選取時，兩個入口均停用清除。資料夾從主行程的已存事件取得。目標頁顯示同一個排除符號並保留原計數。
- 五種桌面檔案已檢查兩層規則的樣式及鹽、主機選擇器與篩選字串。相同字串出現在正常交付列中時仍保留。六條 API 路徑需由可開監聽埠的 CI 執行。
- SSH 依目的地參數判斷，跳轉或代理選項的主機未成為該列目標。包裝工具沿用內層工具的擷取規則；互動輸出列承接原指令目標，範圍外的樞紐建立列維持待確認。
- Bundle v5 與 Q32 的資料遷移仍須配對 072 的種類登記與 074 的區間投影。T104 後續驗收見本文件末節。


## 活動紀錄選取延伸與 HTTP 目的地觀察

- 右鍵可排除整筆指令、AI 工作階段、終端機時間段，或目前縮小後的查詢命中列。篩選批次用同一個資料集邊界，索引或查詢改變時要求重新整理。鏈上只寫選擇器或列 ID。
- 時間軸圓點、指令區間與事件清單使用同一個排除符號。活動閱讀器顯示所讀來源列的交付判定。
- HTTP 目的地候選名稱優先採 SNI；連線直連時才記錄遠端位址。單元探針覆蓋名稱不一致、明確上游代理、以及缺少實際連線位址。真實代理的本機直連斷言由 CI 中的 SSE 端對端測試執行。

- 名稱與位址比較以 D17 十六格驗證。範圍內位址上的不相符名稱留待確認，明確排除與允許的兩面衝突使用獨立問題組。回應才取得直連位址時，同一交付快照的請求也依該觀察判斷。

## HTTP 回歸與規則層級驗證（2026-12-08）

- 相容性測試使用含 `server_conn` 的 HTTP flow。SSE 探針執行正式的目的地擷取函式，檢查串流與中斷事件的欄位。
- 用 mitmdump 12.3.1 在 loopback 驗證三案。正常與中斷的直連回應確實記錄 `127.0.0.1`，上游模式只記 `upstream`。探針以本機檔案收集 addon 送出的事件。
- 匯出問題組測試覆蓋專案層預設、機器層不交付，以及交付規則只寫入專案層。連同 HTTP、規則衝突、九種突變與六條 API 路徑的政策保密測試共 108 項通過。

## 指令用途分組（T104，2026-12-08）

- 同一筆指令連同輸出維持在一組。不同工作目錄的相對路徑、Python 模組與腳本以不同用途分組。
- 細分的排除規則以相同解析比對後續列，舊規則依原比對方式執行。含串接或不能確認路徑的指令只接受當次的組別回答。
- 原有合成樣本分錯 50 → 2，第一次問題 25 → 29（依裁定 27 不計 17 個 DNS 組），第二次新增問題維持 6。全部符合 20／30／10 的門檻。

## Bundle 遮蔽與 verifier（T052 bundle 部分、T053、T054，2026-12-24）

- `test/evidence-vectors.test.ts` 新增 12 個遮蔽向量，TS 與 Python verifier 結果一致；v1–v5 的既有向量 87 項全數照舊通過。
- `test/bundle-v5-writer.test.ts` 用 denylist、指令密碼、跳脫鍵 `a/b~c`、文字 body、logged 列與手動替代各一列，涵蓋計畫路徑、直接路徑、沒有替代與縮小選取（v4）四種情況。
- macOS 實際資料：三個真實專案的複本（463、86、46,172 列）逐列標成交付後匯出 v5，兩個 verifier 都判為 verified（exit 0）。分別有 6、1、383 列被遮蔽，報告行相同。新列以臨時金鑰簽章，所以用 `--hash-only`。未標交付的複本（多數列待回答）沒有遮蔽列，同樣通過。
- 本機的 e2e：`export-delivery-counts`、`export-do-not-export`、`export-preview` 共 12 項通過。

## 突變檢查（T056，2026-12-24）

- `test/delivery/mutations.test.ts`：14 項突變，每項在隔離副本上先確認基線通過、再確認突變後同一個具名斷言失敗，全部通過。其中 5 項由 FR-091、FR-092 的性質殺死。
- 同檔的正式產物 gate 2 項通過：建置後的 `out/main`、`out/preload` 與 `src/` 不含突變，也沒有突變開關。

## 手動替代的遷移與舊入口刪除（T055，2026-12-24）

- `test/delivery/replacements-migration.test.ts` 4 項：已提交的 pre-071 專案（真實的舊版資料庫）開啟後逐列複製，保留替代雜湊與 `system.sanitized` 稽核列的關聯，舊表不變，第二次開啟不重複複製。另一個專案由舊版遮過、值不符合任何現行規則；開啟後 json、ndjson、timeline、HAR、計畫的 bundle、直接 bundle 與 v4 bundle 都不含被遮的值，對照組（拿掉替代）則含有。舊版在遷移之後寫的替代，下次開啟時補進。
- 實際資料：本機三個真實專案的 `sanitized_events` 都是 0 列，所以遷移在真實資料上沒有東西可搬；有替代的情況只在上面兩個資料庫上驗過。
