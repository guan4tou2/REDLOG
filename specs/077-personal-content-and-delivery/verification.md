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

## Operational Verification

Risk surface: capture / packaging

還沒有執行。Phase 1 改的是匯出與 API 讀取，不改擷取；T006–T008 的測試守的是「擷取不看範圍」。bundle 的格式在 Phase 3 才換版，那時需要打包後的煙霧測試（verifier 隨包）。

## Release Impact

Phase 1 全部合併之後的預期，還不是結果：

| | |
|---|---|
| User-visible | yes（匯出對話框的包含區段、活動紀錄的一個鍵） |
| Breaking | yes（`do_not_export` 表與相關 IPC 刪除；匯出請求的欄位改名；沒有相容層） |
| Packaging affected | no（Phase 3 才是） |
| CHANGELOG updated | no |
| Upgrade note required | 待定（T020 刪表時決定） |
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
