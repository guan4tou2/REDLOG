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
