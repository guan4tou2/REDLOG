# Tasks: 交付邊界與內容生命週期

**Input**：[spec.md](spec.md)、[plan.md](plan.md)

**規則**：

- 每個 Phase 結束時 main 都可出貨，並以列出的 gate 收尾。
- 每個行為任務先寫 RED，再實作。
- `[P]` 可平行（不同檔案、沒有相依）。`[USn]` 對應 spec 的故事。
- 每次 push 前依序跑五道 gate：`npm run typecheck && npm run verify:specs && npm run verify:architecture && npm run verify:i18n && npm test`。
- 不需要任何相容（R8）：沒有遷移任務、沒有並存版本、沒有棄用期。被取代的東西在同一個 Phase 刪除，列在文末「刪除清單」並由 T097 的 gate 鎖住。唯一的殘留要求：遇到不理解的資料不當掉（T005）。
- 依專案記憶，本機不跑 Electron e2e；e2e 交給 CI。
- 等待兄弟規格的地方寫明過渡做法；過渡做法不得建立第二條交付路徑。
- 順序依擁有者的優先順序（spec R22；plan「順序」）：Phase 1 的不變條件 gate（T006–T009、T021、T022）不等 074；範圍版本（Phase 10）在 Phase 1–4 之後。
- 守衛「今天已成立的行為」的測試（T006–T008）第一次就會綠；它們的 RED 是突變：在任務中寫明的錯誤加進去，測試必須失敗，再移除。

## Phase 0 — 工作流程前置

- [x] T000 依憲章執行 Clarify、Checklist、Analyze，結果記入 `verification.md` 的 Gates；Q1–Q5 的答覆記在 spec。Q5 答覆前，T075 只實作「操作者按下才查」的路徑。（2026-11-13 深夜）Q6–Q8 已裁定（spec R23–R26）：T003、T023 依 Q6 (B)；T033、T038 依 Q7 的兩層；T103 不碰匯出面（Q8 (A)）。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：「T075」是筆誤，名稱解析的任務是 T065；Q5 已在 2026-11-13 裁定（關），「Q5 答覆前」的條件已經沒有作用。三個 gate 在 2026-12-03 跑過，結果與逐項的處置在 `verification.md` 的 Gates。
  > **完成（2026-12-03，[#995](https://github.com/guan4tou2/REDLOG/pull/995)）**：三個 gate 的結果與逐項的處置在 `verification.md` 的 Gates；Converge 等實作合併後執行。

## Phase 1 — 匯出面的包含數字端到端（單一交付點＋排除；R2 從此成立）

目標：匯出面上「範圍內／範圍外（含這次包含）／待確認／已排除」四個數字（修訂 S4：原為「個人」）在每一個出口端到端成立；活動紀錄的一個鍵餵進「個人」。待確認在本 Phase 一律扣下（分組回答在 Phase 2）；遮蔽維持今天的狀態（Phase 4 取代）；bundle 中被扣下的列在本 Phase 仍使 bundle 成為 window／projection（stub 在 Phase 3）。

> **修訂註記（2026-12-03 深夜，修訂 S19；Phase 0 的 Analyze）**：(1) 上文「餵進『個人』」是 S4 之前的字：那個鍵餵進的是「已排除」。(2) 「遮蔽維持今天的狀態」由 `deliver` 裡的一個過渡步驟維持（plan D33）；T014 刪的是兩份實作，不是遮蔽。(3) Phase 1 的 bundle 仍是第 4 版：有列被扣下時 `evidence.kind` 是今天的 `projection`；FR-042 的 `window`、stub 與第 5 版在 Phase 3。(4) 下面幾個任務原本要求了後面的 Phase 才做得到的東西；各任務的 S19 註記寫明 Phase 1 的子集，其餘以 `it.fails` 留在同一個測試裡並標上負責的任務，不是留白。(5) 刪除名稱的任務（T014、T020）在同一個變更把被刪的名稱加進 `verify:specs` 的 forbidden alias（`scripts/verify-specs.mjs` 是對 `src`、`cli`、`hooks` 等目錄的字串掃描）；T097 只收尾，不是第一次加。匯出請求的 `maskOutOfScope`、`scopeOnly` 兩個欄位（`export-plan.ts:40-41`）沒有對應的刪除任務：T017 拿掉 `maskScope` 開關、T013 加入 `includeOutOfScope` 之後，它們隨 T015 刪除，刪之前確認沒有其他寫入者。

- [x] T001 [P] RED：`test/delivery/single-exit.test.ts`（FR-090）。掃描讀 `events`／`events_logged`／`http-bodies` 並寫出對外位元組的模組；今天的違規清單（至少 `redact-export.ts`、`bundle-export.ts`、`har-export.ts`、`ndjson-export.ts`、`export-events-file.ts`、`api-server.ts:418-509,670-734`）記為基準，只能下降，Phase 1 結束時為 0。
  > **基準已記，還缺一項（2026-12-04，切片二）**：量測單位是「綁定讀取原語的檔案」：六個讀取模組的每個值匯出、`db/index.ts` 的五個資料庫 handle、`http-body-store.ts` 的兩個 body 讀取、`loggedTierDigest`，加上對兩張表寫 SQL 的檔案；`db/events` barrel 解析到定義名稱的模組。`src/` 下、`src/core/db/` 之外的讀取者 **35 個**，每個帶角色與一句理由：`exit` 12、`capture` 9、`operator` 6、`maintenance` 5、`integrity` 3。`EXIT_BASELINE = 12` 以 `toBe` 比較：把一個檔案從 `exit` 改標成別的角色，必須在同一個 diff 改這個數字。12 個出口：`api-server.ts`、`bundle-export.ts`、`export-direct-bundle.ts`、`export-plan.ts`、`export-planning.ts`、`export-selection.ts`、`export-task.ts`、`har-export-stream.ts`、`har-export.ts`、`sanitize.ts`、`main/ipc/data-export.ts`、`main/services/export-worker.ts`。**與本任務原文不同**：原文點名的 `redact-export.ts`、`ndjson-export.ts`、`export-events-file.ts` 不在表裡。它們不綁定任何讀取原語，寫出或遮蔽的是呼叫者交給它們的列（`export-events-file.ts` 經 `export-selection.ts` 的迭代器）；替它們讀的那個檔案在表裡。**這個量測看不到的**：把資料庫 handle 當參數收、SQL 的表名放在變數裡的讀取者；終端機錄影、由內容建的搜尋表（`cast_fts`、`body_fts`、`body_x_fts`）與 `sanitized_events`（FR-090 只點名兩張表與 body 儲存，這些只在門口由 T021 的表把守）。**還缺**：FR-090 的「作用於事件陣列的 `JSON.stringify(`」掃描沒有做，所以這一項不打勾。「Phase 1 結束時為 0」是 Gate，還沒到。
  > **最後一項補上，這一項打勾（2026-12-04，切片 5）**：`test/delivery/serializer-sites.test.ts`。FR-090 對這個掃描只有一句話，量測單位是協調者定的，不是裁定：`src/` 下 `.ts`／`.tsx`（去掉註解）裡 `JSON.stringify(`、`jsonStringify(`、`canonicalStringify(` 的每一個呼叫點。量到 **155 個呼叫點、76 個檔**。每個檔一筆，各標籤的數量相加必須等於量到的數量：`src/` 任何地方多一個呼叫，測試就失敗，直到有人讀過那一行並標上。標籤五種：`exit` 9（事件內容變成離開 app 的文字）、`operator` 4（操作者自己的畫面與剪貼簿）、`internal` 29（存入、雜湊、app 自己的行程之間）、`notEvents` 113（不含事件內容；事件 id、游標、查詢字詞這類識別值算在這裡）、`delivery` 0（只有 `src/core/delivery/` 下的檔可以有，也只能有這一種）。`EXIT_SERIALIZER_BASELINE = 9` 以 `toBe` 比較：`api-server.ts` 1（每條路由共用的 `json()`）、`bundle-export.ts` 4、`export-events-file.ts` 1、`har-export-stream.ts` 1、`har-export.ts` 1、`ndjson-export.ts` 1。其中 `export-events-file.ts` 與 `ndjson-export.ts` 正是上一則註記說讀取者那張表看不到的兩個檔。155 個標籤是讀程式得到的，不是量測；協調者逐行對過原始碼。**這個掃描看不到的**：不用這三個名字組出的文字（樣板字串、`join`、CSV、`yaml.dump`）；經別名或 callback 的呼叫；在 SQL 裡用 `json_object(`、`json_array(`、`json_group_array(` 組出的 JSON；把別人交來的值序列化的共用函式（標籤取今天呼叫者傳入的最嚴格者，新呼叫者不會被看到）；`cli/`、`plugins/`、`hooks/`、`tools/`。**打勾涵蓋的**是這個任務的 RED：兩個基準都已記下。這 9 個呼叫點要改成只吃 `deliver()` 的串流，還是把序列化移進 writer，在 T014、T016 決定；「Phase 1 結束時為 0」仍是 Gate。
- [x] T002 [P] RED：`test/delivery/no-withheld.property.test.ts`（FR-091）。fast-check 產生器（072 登記表的種類、兩層、sidecar、註記、規則、範圍）；每個出口一個 adapter。今天以 `it.fails` 標示 API 讀取與 API 匯出兩個出口（前提更正）。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：(1) `fast-check` 今天不在 `package.json`；加入它（只在 devDependencies）是這個任務的一部分，下載前要擁有者同意。(2) 今天已有 `src/core/event-registry.ts`；產生器讀它，不等 072 其餘的任務。它有沒有產生器要的欄位形狀，實作前開檔確認。(3) Phase 1 對 bundle 只斷言「被扣下列的字串不出現在輸出位元組中」。FR-091 的「stub 數等於 `withheld.chained`」等 T041；附件跟著列走的規則等 T043，今天已經成立的那一部分（#988）在 Phase 1 就斷言。等待的兩項以 `it.fails` 標示並寫任務編號。
  > **進度（2026-12-04，切片 A）：記憶體中的 `deliver()` 與五種檔案格式寫了；API 的六個出口與附件（切片 B）沒有，所以不打勾。** `test/delivery/no-withheld.property.test.ts`。`deliver()` 的三案綠（300 次、對 oracle 逐列相等、含 T009 的 `unanswered` 數）。五種格式各一個正向對照（綠）與一個 `it.fails`（T014）；bundle 的 stub 數一個 `it.fails`（T041）。前提更正：今天紅的不只 API 兩個出口，五種檔案格式也紅（修訂 S34 第 2 項）。協調者的 12 個突變都被殺死（`verification.md`）。
  > **進度（2026-12-04，切片 B1）：API 的五個出口寫了；`/api/terminal/replay` 與附件（切片 B2）沒有，所以不打勾。** `test/delivery/no-withheld-api.property.test.ts`：events、search、http-body、HAR、bundle 各一個正向對照（綠）與一個 `it.fails`（T016）。共用部分在 `test/delivery/no-withheld-world.ts`（修訂 S37）。
  > **進度（2026-12-04，切片 B2a）：`/api/terminal/replay` 寫了；附件跟著列走（切片 B2b）沒有，所以不打勾。** `test/delivery/no-withheld-api.property.test.ts` 的第六個出口：正向對照（綠）與 `it.fails`（T016）。錄影的世界在 `test/delivery/no-withheld-world.ts`（修訂 S38）。
  > **完成（2026-12-04，切片 B2b）**：附件跟著列走，在檔案 bundle 上三案：正向對照（綠）、#988 今天的 `do_not_export` 標記讓截圖與錄影不附（綠）、`it.fails`（T043）。S19 註記的 Phase 1 子集都在了；等後面任務的格是 `it.fails`，標 T014、T016、T041、T043（修訂 S39）。產生器還沒有規則（T033 加，見 T033 的註記）、對應（Phase 5）與遮蔽（T050）：那些輸入今天不存在。
- [ ] T003 [P] RED：`test/delivery/state.test.ts`：FR-004 優先序、FR-021 表、FR-022 確定目標清單（不含名稱／位址兩面，那在 Phase 5）的每一格。
  > **進度（2026-12-04，切片 3c）：(1)、(2)、(4)、(5) 的格都寫了，(3) 的格沒有，所以不打勾。** `state.test.ts` 逐格一個案例：已清除、註記、FR-021 的每一列、`target_via` 的每一個值、推導列。規則（FR-004 (3a)、(3b)）還沒有輸入可以餵，那幾格在 T033、T037 寫。樞紐的四格是 `it.fails`，標 T061。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：Phase 1 的格：FR-004 的 (1)、(2)、(4)、(5)；FR-021 的表去掉樞紐建立指令的格；FR-022 第 1、2、5、6 項。含規則的格（FR-004 (3a)、(3b)）等 T033，樞紐的格等 T061，名稱／位址兩面的格等 T060。三者在 Phase 1 以 `it.fails` 寫進同一張表並標任務編號。Gate 的「T003（單面）綠」指這個子集。
- [ ] T004 [P] [US4] `test/delivery/session-target.test.ts`：US4 的 fixture（`ssh`、巢狀跳轉、`nc -lvnp`、遠端 hook 列）；`ssh -J`、樞紐兩案先 `it.fails`（Phase 5 的 T061 翻正）。
  > **進度（2026-12-04，切片 3a）：寫了能寫的，兩項等別的東西，所以不打勾。** 每一列都經真正的 `ingest()`，送的是 `hooks/shell-zsh-hook.zsh` 與 `hooks/redlog-session.py` 的欄位。量到的（不是推論）：(a) `ssh admin@host` 的 `command_start`、`command_end`：hook 不送目標，目標由擷取規則取得，`target_via: extracted`。(b) **互動輸出今天不承接指令的目標**：`session_start` 帶指令文字，得到同一個目標；`session_output`、`session_end` 不帶指令也不帶目標，存成 `none`。FR-022 第 3 項要它們承接：以 `it.fails` 記下，T061 翻正。(c) 背景工作的晚到輸出承接指令的目標，`target_via: command`（FR-022 第 2 項）成立。(d) `nc -lvnp 4444` 沒有確定的目標。(e) `ssh -J me@jump admin@host` 今天歸在跳轉主機下（擷取規則取第一個 `@`）：`it.fails`，T061。(f) **樞紐一案今天已經成立**，寫成一般案例，不是 `it.fails`：`ssh -D` 歸在樞紐主機下，`proxychains nmap host` 歸在工具參數的主機下。(g) 管線自己產生的 `pivot` 推導列取來源列的答案。**沒有寫的兩項**：遠端 hook 的真實列——`src/`、`hooks/`、`cli/` 今天沒有任何程式產生 `remote:*` 的 producer（071 的憑證類別未落地），兩個案例以手建的列寫在 `target.test.ts`；巢狀跳轉——互動輸出本身還不承接目標，巢狀沒有東西可驗，隨 T061。
  > **進度（2026-12-04，裁定 20；spec 修訂 S27）：工作階段輸出那一案翻正了，仍不打勾。** `session_output`、`session_end` 存下的是 `target_via: command` 與 `session_start` 的目標，原本斷言 `none` 的案例改成斷言新的值；多一案：內建終端機的 `session_start`、`session_end` 仍是 `none`（它的 `session_start` 沒有目標）。**還是 `it.fails` 的**：`ssh -J`（T061）。
- [ ] T005 [P] `test/delivery/unknown-data.test.ts`：未知版本的 `delivery_mark`、未知選擇器、未知種類：不拋出，`health()` 計數，涵蓋的列為 `ask`。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：`health()` 屬於 074 的讀取服務，今天沒有。Phase 1 的計數放在 `deliver` 回傳的摘要裡（不理解的註記、選擇器、種類各一個數字），T005 斷言這個；074 的讀取服務落地時，它的 `health()` 讀同一組數字。
  > **進度（2026-12-04，切片 4a）：註記與選擇器的部分完成，種類的部分沒有做，所以不打勾。** `test/delivery/unknown-data.test.ts` 7 個案例，把 `parseMark` 讀出來的東西交給 `deliver`：未知版本（`v: 2`）、未知的 `t`、多一個不認識的鍵的選擇器、`host` 選擇器、根本不是物件的註記。都不拋出；計數在 `DeliverySummary.marks` 的三個數字。量到的兩件事：選擇器多一個不認識的鍵時，整個選擇器讀不懂，所以它碰到每一筆不是標記也不是 `system:*` 的操作（S22 第 2 項），不是只碰它寫的那幾列；之後一筆讀得懂的註記只接手它碰到的那幾筆操作，其餘的仍然待確認。**沒有做**：未知種類。`deliveryOf` 沒有問任何登記表，所以今天沒有「這一列的種類不認識」這個答案；S19 註記裡三個數字中的「種類」那一個也還不在摘要裡。
- [x] T006 [P] I1（FR-110 第 1 項）：`test/delivery/capture-ignores-scope.test.ts` 的名稱 ratchet，以 `test/helpers/import-graph.ts` 讀 FR-110 列出的寫入路徑檔案；基準只有 `ingest.ts` 的 `scopeSignalFor`（附理由）；文字掃描 `personalDomains`、`excludeTargets`、`scope.targets`、`excludeRules` 在這些檔與 `hooks/**` 為 0。突變：在 `ingest.ts` import `snapshotScope` → 失敗；刪掉基準中的 `scopeSignalFor` 一項 → 失敗（過時的基準）。071 單一入口合併時，把它的檔加入清單。
  > **修訂註記（2026-12-03 深夜，修訂 S19；於 `main@8b9989e9` 量測）**：基準是兩項，不是一項：`ingest.ts` 綁定 `scopeSignalFor`；`api-server.ts` 綁定 `snapshotScope`（匯出路由的 `exportScopePolicy()` 用，不在 `POST /api/events`、`POST /api/marker` 的路徑上；T016 之後消失）。`api-server.ts` 另有一行沒有被使用的 `scopeSignalFor` import，在這個任務刪除。FR-110 寫的 `loadScopeFile` 不存在：`config.ts` 裡讀範圍檔的是 `readScopeFile`，另有 `personalDomainsForScope`；看守的名稱是這兩個加 `snapshotScope`、`readProjectScope`。AI tailer 的檔是 `src/main/services/tailer-host.ts` 與 `agent-tailer.ts`；`optional-plugins/**` 的 adapter 以路徑載入、不在 import 圖裡，與 `hooks/**` 一起做文字掃描。
  > **完成（2026-12-04，[#996](https://github.com/guan4tou2/REDLOG/pull/996)）**：基準兩項。棘輪另外看得到命名空間、預設、動態匯入與 `require`（記為 `*`），以及經 barrel 轉出口的名稱；這四種是審查時補的。突變 M1、M2a、M2b、M5–M8、C3 的輸出在 `verification.md`。
- [x] T007 [P] I1（FR-110 第 2 項）：同一檔的行為半：三個入口（API `POST /api/events`、`spool-replay` 的交接檔、程序內 `ingest`）× 四種範圍關係，同一輸入只換目標，落盤列數與 `data`（目標除外）逐位元組相同。突變：在 commit 前加「範圍外即 return」→ 失敗。
  > **完成（2026-12-04，[#996](https://github.com/guan4tou2/REDLOG/pull/996)）**：三個入口是真的 `POST /api/events` 處理函式、真的 spool drain、程序內的 `ingest()`。三個入口都不呼叫 `ingestEvent()`，所以突變放在 `ingest()`。另比對大型輸出離開列、進 sidecar 的位置。突變 M3、C1、C2 的輸出在 `verification.md`。
- [x] T008 [P] I2（FR-111）：`test/delivery/scope-change-append-only.test.ts`：種子列 → `configStore.patch` 改範圍 → `runScopeRecompute` → 一次交付的計畫與執行；之前每一列的 `id`、`hash`、`prev_hash`、`data` 不變，新列只限 FR-111 的清單。突變：重算對一列 UPDATE（以暫時移除 trigger 的測試資料庫）→ 失敗。
  > **完成（2026-12-04，[#996](https://github.com/guan4tou2/REDLOG/pull/996)）**：與任務文字不同的一處：範圍的變更走 `configStore.patch` 呼叫的兩個核心函式（`applyConfigPatch`、`saveConfig`），不是綁著 Electron 的 store；`system:config_changed` 在允許清單裡但沒有被產生。兩層都有種子列並有斷言。`events_logged` 沒有 append-only trigger，這個測試是那一層唯一的防線（突變 C4）。突變 M4、C4 的輸出在 `verification.md`。
- [x] T009 [P] RED：I3（FR-112）：在 T003 的決策表與 T002 的 property test 加斷言 `withheld.unanswered == ask 的列數`；FR-093 加兩個突變「`ask` 計為 `out-of-scope`」「`ask` 計為 `operator-excluded`」。今天沒有 `deliver`，所以紅；T013 翻綠。另以 FR-112 的封閉清單逐項一案例，`no-scope` 一案在 T012 之前為紅（今天 `classifyScope` 給 `in_scope`）。
  > **進度（2026-12-04，切片 4a）：決策表的那一半完成，property test 的那一半等 T002，所以不打勾。** `test/delivery/deliver.test.ts`：一張混合的表（兩層各有四種扣下的理由）上，`DeliverySummary.withheld` 的四個數字各自等於 `deliveryOf` 給出那個結果的列數，`unanswered` 等於 `ask` 的列數；交付數加四個扣下數等於問的列數；合計等於兩層相加。FR-112 的封閉清單，今天輸入表達得出來的四項各有案例（(1) 沒設範圍；(2) 沒有確定的目標，三種；(5) 讀不懂的註記與選擇器；(6) 沒有來源也沒有自己的目標的推導列），每一案同時斷言 `outOfScope` 與 `operatorExcluded` 是 0。(3)、(4)、(7)、(8) 與未知種類今天表達不出來，寫在測試檔的標頭。FR-093 的兩個突變（`ask` 計為 `out-of-scope`、`ask` 計為 `operator-excluded`）寫入者手動跑過兩個，協調者另外跑過第一個，都有案例失敗；自動化的突變檢查是 T056。
  > **完成（2026-12-04，T002 的切片 A）**：property test 的那一半。`deliver()` 對 oracle 的每一次都斷言 `withheld.unanswered` 等於 oracle 給 `ask` 的列數。FR-093 的兩個突變（`ask` 計為 `out-of-scope`、`ask` 計為 `operator-excluded`）協調者在這個檔上各跑一次，各有兩案失敗（`verification.md`）。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：FR-112 的封閉清單在 Phase 1 做得到的是 (1) `no-scope`、(2) 沒有確定目標、(5) 不理解的註記／選擇器／種類、(6) 沒有來源的推導列。(3)、(4) 等 T060，(7) 等 T103，(8) 等 T037；在 Phase 1 以 `it.fails` 標示。兩個新突變在 Phase 1 以人工方式殺死（與 T006–T008 相同：把錯誤加進去、測試失敗、移除，輸出記在 `verification.md`）；`REDLOG_DELIVERY_MUTANT` 的 CI 步驟是 T056。
- [ ] T010 072 登記 `system:delivery_mark`（`role: annotation`、`chained`、`pause: exempt`、`writers:['in-process']`）與 `system:delivery_rule`；閱讀器 `fields`。過渡：071 單一入口未落地前，由主行程經今天標記使用的寫入點（`ipc/markers.ts` 同一層）寫入。
  > **進度（2026-12-04，切片 6；裁定 17）：`system:delivery_mark` 的列、寫入函式、讀取函式完成；沒有呼叫者，所以不打勾。** 擁有者對 Q14 回覆「上鏈並交付」（[2026-12-04 DECISIONS §1](../../docs/records/2026-12-04/DECISIONS.md)）。這一則其餘的內容是協調者的讀法與選擇。**做了什麼**：`src/core/delivery/marks.ts`。`writeDeliveryMark(input, who)` 經 `ingestEvent('system', …)` 寫一列，就是 `ipc/markers.ts` 用的那個寫入點。`readDeliveryMarks()` 讀出目前專案的每一筆註記，形狀是 `resolveMarks` 吃的那一種。兩個函式都記在 `scripts/architecture-allowlist.json`（10 → 11：`parseMark` 有了呼叫者，拿掉一項，加兩項）。**「登記」今天的意思**：072 的登記表（`src/core/kinds/`）還不存在。這一片做的是讓 `test/kinds/` 的盤點認得這一種列：`KIND_COUNT` 137 → 138、一筆範例、20 個 golden 與 `sql-answers.json` 各多這一個鍵（57 行新增、0 行刪除）。golden 釘住的性質：上鏈（不在 `LOGGED_TIER`）、暫停時照寫、外部兩類 producer 都不能寫、閱讀器走通用欄位表。本項寫的 `role: annotation` 與 `writers:['in-process']` 是登記表的欄位，今天沒有地方放。**寫入函式拒絕的**（丟出例外，什麼都不寫）：讀不懂的選擇器；空的 `ids` 或 `flow_ids`；超過 5000 個 id；`parseMark` 讀回去不會懂的資料；`who` 指的專案不是目前開啟的那一個。`withhold` 的 `ids` 註記存的時候拿掉 `query`，`batch` 留著（S14）；`deliver` 與 `clear` 的 `query` 留著。**讀取函式**：只讀上鏈的那一層，只依 `rowId`（鏈上的位置）排序，不看時鐘。寫手的第一版依 `createdAt` 排、兩層都讀。協調者以探針量到：10:00 寫 `withhold`、把時鐘調回 09:00 再寫 `clear`，讀回的順序是 `clear, withhold`（`rowId` 是 1、2）。改後同一支探針讀回 `withhold, clear`，兩格測試釘住。**一併補上的**：T013 在切片 3c 的註記記的洞。`deliveryOf` 不再拿任何註記問一列 `system:delivery_mark`（`state.ts` 的 `ownState`）。`selectors.ts` 的 `isDeliveryMark` 是讀取函式與狀態函式共用的那一個問題；`agentType` 是問題的一部分，帶著這個 subtype 的 `marker` 不是註記。kind 字面值的 ratchet 照實加：subtype 309 → 311、agent type 279 → 280。**協調者定的，不是裁定**：(1) 沒有呼叫者。(2) 超過 5000 個 id 拒絕；FR-003 的分列留給 T018。(3) 不收 `note`。(4) 空的選擇器拒絕：規格沒有說；理由是一筆什麼都不涵蓋的註記上了鏈就拿不掉。(5) 時間軸上的標題用字。**沒有釘住的**（協調者跑的突變，存活）：(a) 讀取函式不加 `tier: 'chained'`：今天沒有任何方法寫出一列 logged 層的註記，測試分不出來。(b) 寫入函式存呼叫者的選擇器物件、而不是解析後的那一份：`parseSelector` 是封閉形狀的檢查加複製，兩者內容相同。(c) 一列已清除的註記：`ownState` 裡 FR-004 (1) 仍然先於「一律交付」，沒有測試釘住；規格沒有說這兩條誰先，這一片沒有替它決定。**還沒做的**：(a) `system:delivery_rule`：Q14 沒有問它，等它自己的問題。(b) 072 的登記表落地後登記這一種列。(c) **讀取的成本**：`readDeliveryMarks` 走過每一列上鏈的 `system` 列再篩。量測見下一則。接上呼叫者之前要有依 subtype 篩的讀取，或 FR-005 的投影。(d) IPC、preload、介面：T018。
  > **量測（2026-12-04，切片 6）**：一個暫時專案，5 萬列上鏈的 `system` 列加 100 筆註記，`readDeliveryMarks()` 讀一次 471、608、635 毫秒（本機，連續三次，協調者的探針，沒有提交）。寫手的第一版是 990、1187、1250 毫秒：它兩層都讀，並把每一列 `system` 列留在記憶體裡排序。現在只讀上鏈的那一層，逐頁篩掉不是註記的列。時間仍然跟著 `system` 列的總數走，不是跟著註記數走。**突變**：協調者跑 22 個，19 個被測試抓到，3 個存活，就是上一則「沒有釘住的」三項。
- [x] T011 `src/core/delivery/selectors.ts`、`state.ts`（FR-002–004）；推導列承接 `_causes`；`command_id` 涵蓋背景輸出（承接今天 `do-not-export.ts:18-42` 的邏輯）。T003 翻綠（單面部分）。
  > **修訂註記（2026-12-03 晚，修訂 S17；R31–R33）**：`state.ts` 的 (2)、(3a)、(3b) 以一筆操作為單位（FR-008、plan D32）：指令、HTTP 往返（含整條 WebSocket 連線）、AI 工具呼叫。行號已過時：今天的邏輯是 #992 之後的 `src/core/db/do-not-export.ts` 整個檔（`commandOf`、`outputChunksOf`），它的 `test/do-not-export-command-pair.test.ts` 是指令這一支不得退步的底線，T020 刪檔時案例搬到 `test/delivery/`。T024 翻綠。
  > **修訂註記（2026-12-03 深夜，修訂 S18）**：`state.ts` 解析註記的順序照 FR-008 修訂的 (b)：先取涵蓋這筆操作任一列的最新一筆註記；它是 `clear` 時 (2) 不給結果、不往回找；它是 `deliver` 時只對它涵蓋的列生效。`selectors.ts`：`host` 選擇器的鹽讀不到時回報「無法解析」，不回報「沒有符合的列」（plan D30；RED 在 T033）。
  > **進度（2026-12-04，切片 3b）：前半完成，後半（`state.ts`）還沒寫，所以不打勾。** 三個純函式，都還沒有呼叫者：(a) `operationKey(row)`（`src/core/activity-projection.ts`）：HTTP 往返與 AI 工具呼叫直接回傳 `activityKey` 的字串；指令的鍵只用 `command_id`（plan D32 的修訂）；其餘的列各自一筆。`activityKey` 的輸出沒有變，測試以 23 列的對照表釘住。(b) `parseSelector`、`parseMark`（`src/core/delivery/selectors.ts`）：選擇器的形狀是封閉的，多一個不認識的鍵就是不理解；註記的信封不拒絕多餘的鍵（存下來的列帶 `subtype`、`_ingest`、`_causes`）；信封讀不懂而選擇器讀得懂時仍回傳選擇器，後半才知道那筆註記在講哪些列。不檢查 `ids` 的 5000 上限：那是寫入點的規則。(c) `compileSelector(selector)`：回答 `covers`、`does-not-cover` 或 `cannot-tell`；時間界以列的 `timestamp` 為準，兩端都含；`command_id` 選擇器涵蓋的正好是 `operationKey` 歸給那一筆指令的列。與條文字面不同的三處寫在 spec 修訂 S21。`AGENT_BASELINE` 276 → 278（`isMarkerOrSystem` 的兩個比對，072 的家族欄位取代它）。**釘住的現況，不是保證**：`command_boundary` 列自己一筆；沒有 `agent` 名稱的 AI 列不被 `ai_session` 選擇器涵蓋；帶著相同 `session_id` 字串的 shell 列也不被涵蓋（shell hook 的 `capture_stopped`、`capture_resumed` 列也有 `session_id` 欄位，裝的是終端機的 shell 工作階段，不是 AI 的對話）。**留給後半的一件事**：輸出列不帶 `terminalId`，`terminal` 選擇器要經由同一筆指令的其他列才涵蓋得到它。
  > **完成（2026-12-04，切片 3c）**：`src/core/delivery/state.ts`，兩個純函式，都還沒有呼叫者。`resolveMarks(marks, rows)` 以一筆操作為單位解析註記，回傳每一列的效果（`withhold`、`deliver`、`ask`、`none`）與三個計數；`deliveryOf(row, context)` 照 FR-004 的順序回傳狀態與理由。規則（(3a)、(3b)）不在這裡，T033 加在註記與範圍之間。條文沒有說到、由協調者定的八件事記在 spec 修訂 S22：套不上的註記讓整筆操作待確認；讀不懂的選擇器碰到每一筆操作；`reason` 欄位不改變狀態的理由；推導列的判定與順序；`dns` 以種類判；`terminal` 選擇器經由同一筆操作涵蓋輸出列（上一則註記留下的那件事）；沒看過的列待確認。`AGENT_BASELINE` 278 → 279（`scopeState` 的 `agentType === 'dns'`）。allowlist：`classifyTarget`、`compileSelector` 有了呼叫者，刪掉；新增 `resolveMarks`、`deliveryOf`，T013 加呼叫者時刪。這是參考實作：每一筆註記掃過每一列一次，FR-005 的投影取代它；T013 量 5 萬列的時間（那一項的 CHK037 註記）。
  > **更新（2026-12-04，切片 4c）：`resolveMarks` 不再讓每一筆註記掃過每一列；答案不變。** `selectors.ts` 多兩個匯出：`indexRows`（依 id、`flow_id`、操作鍵建一次索引）與 `candidateRows`（一個選擇器可能涵蓋的列，只多不少，選擇器本身照樣被問）。`ids`、`flow_ids`、`command_id` 只問索引查到的列；有時間界的四種（`terminal`、`ai_session`、`producer`、`host`）仍然問每一列。每一筆註記的涵蓋結果只記不是 `does-not-cover` 的。**答案不變的證明**：改動前的函式原樣留在 `test/delivery/helpers/resolve-marks-reference.ts` 當對照（協調者以 diff 確認函式本體與三個輔助函式和 `98100347` 逐行相同），`test/delivery/resolve-marks-equivalence.test.ts` 以 300 組有種子的隨機表逐列比對效果與三個計數，另斷言產生器真的產生了七種選擇器、四種效果、讀不懂的註記與重複的 id。兩個列物件共用一個 id 時（資料庫不會產生這種輸入），舊函式以走到的最後一列為準，新函式保留這一點。**成本的斷言**：2,000 列的表上，50 筆 `ids` 註記多出的欄位讀取是 125 次（對照版 248,000 次），`flow_ids` 600 次，`command_id` 1,100 次。**量測**（5 萬列，一次完整的 `deliver` 串流，本機各三次；註記三分之一是 `ids`、三分之一 `command_id`、三分之一有時間界的 `terminal`，與 T013 的 4a 註記同一支探針）：0 筆 86–115 ms（改動前 60–99）；10 筆 101–115 ms（改動前 213–222）；100 筆 229–249 ms（改動前 1517–1614）；1,000 筆 1365–2108 ms（改動前沒有量）。0、10、100 筆的摘要數字與改動前相同。**還在的成本**：有時間界的選擇器每一筆仍然問全部的列；1,000 筆那一列的時間極可能主要是那三分之一的 `terminal` 註記（推論，沒有分開量）。所以 T013 的 4a 註記寫的「接上之前要先處理」只處理了一部分，剩下的等 FR-005 的投影，或一個依時間排序的索引。
- [x] T012 `src/core/delivery/target.ts` 的第一版 `classifyTarget`：確定目標（FR-022 第 1、2、5、6 項）＋ `classifyScope` 單面；`no-scope` → `ask`（修正 `scope-evaluator.ts:233-235` 在交付上的意義，分類器本身在 T060 改）。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：(1) `target_via` 今天已經由 `src/core/ingest/stamp.ts` 寫在列上（值：`explicit`、`operator-selected`、`extracted`、`command`、`none`），FR-022 第 1、2 項直接讀它。全域目前目標的承接今天已經不存在：`src/core/ingest.ts:300-305` 寫明終端機與專案選取的目標都不給列目標，`ACTIVE_TARGET_FALLBACK_TYPES` 在 `src/` 找不到。plan「順序」表的「以今天的承接過渡」與 UNCONFIRMED 的那一列已經過時：T012 讀 `_ingest.target_via`，不需要過渡。(2) FR-022 第 3 項的基本情況（`ssh host` 的互動輸出承接那條指令的目標）在 Phase 1 應該經第 2 項的 `command` 成立：這是協調者的推論，T004 的 fixture 會驗；不成立時回報，不改 fixture 去配合。`target_basis: session-command` 的標示與 `-J`、樞紐的改動在 T061。(3) 目標頁在 T060 之前仍用 `classifyScope`：沒設範圍時目標頁顯示範圍內，交付是待確認。這是 Phase 1 到 Phase 4 之間已知的不一致，T060 收掉（FR-107）。
  > **完成（2026-12-04，切片 3a）**：`determinedTarget(row, sourceOf?)` 與 `classifyTarget(row, scope, sourceOf?)`，純函式，不碰資料庫。讀 `_ingest.target_via`；沒有 `_ingest`、或值不在五個已知值裡 → 沒有確定的目標（`not-understood`），從不只憑 `target_id` 猜。`none`、或已知的 via 但目標是空的 → 沒有確定的目標（`none`）。推導列（`_ingest.producer` 是 `derived`）取 `_causes[0]` 那一列**自己欄位**的答案，只走一層；呼叫者沒有給來源列時用推導列自己的欄位。`no-scope` → `unconfirmed`；宣告的排除 → `out-of-scope` 並帶 `excludedBy`。不比對任何種類字面值（`test/kinds/kind-literal-ratchet.test.ts` 的基準沒動）。還沒有呼叫者（`deliveryOf` 是 T011、`deliver` 是 T013），在 `scripts/architecture-allowlist.json` 記兩項，加呼叫者的那個變更刪掉它們。
  > **更正上面修訂註記的 (2)（2026-12-04）**：那個推論不成立，是協調者推錯。T004 以真正的 `ingest()` 量到：互動輸出的 `session_output`、`session_end` 存成 `target_via: none`、`target_id` 是 NULL，不是 `command`。`command` 只出現在背景工作的晚到輸出（`late_output` 之後的 `command_output`）。所以 FR-022 第 3 項的基本情況在 Phase 1 **不成立**，承接目標與 `session-command` 的標示都屬 T061。在那之前，互動工作階段的輸出列是「沒有確定的目標」→ `ask`：不會被當成範圍內交付，也不會被當成範圍外扣下，要操作者回答。
  > **補充（2026-12-04，裁定 20）**：FR-022 第 3 項的基本情形（工作階段輸出承接目標）現在經既有的 `command` 這一條路進來，`classifyTarget` 沒有改；依據讀到的是 `command`，`session-command` 的標示仍在 T061。
- [x] T013 `src/core/delivery/deliver.ts`：`deliver(request) → DeliveryStream`、`DeliverySummary`（FR-040）；`includeOutOfScope` 請求旗標（FR-004、D21）。在匯出 worker 上執行；API 讀取經 074 讀取服務呼叫同一函式（過渡：074 未落地前在今天的讀取路徑上呼叫，仍是同一個函式）。
  > **修訂註記（2026-12-03 深夜，修訂 S19；Checklist CHK037）**：規格沒有給 `deliver()` 效能目標，這裡不加目標值，加一項量測：5 萬列以上的專案，計畫解析（預覽）在這個任務與 T015 改動前後各量一次（時間與掃描型語句數），數字記在 `verification.md`。變慢到操作者看得出來時，先回報再合併。
  > **註記（2026-12-04，切片 3c；spec 修訂 S22）**：Edge Cases 寫「`system:delivery_mark`、`system:delivery_rule`、`system:name_resolved` 一律交付」。`deliveryOf` 沒有做這一條：今天一筆 `ids` 註記扣得下這三種列。原本沒有任何一項任務寫到它，放在這裡：`deliver` 落地時補上，並加一格測試。`deliver` 要把要問的列與它們同一筆操作的其他列一起交給 `resolveMarks`（S22 第 8 項）；沒交進去的列是待確認。
  > **進度（2026-12-04，切片 4a；spec 修訂 S23）：純核心完成，還沒有呼叫者，所以不打勾。** `src/core/delivery/deliver.ts`：一個 generator，吃記憶體裡的列，對每一列問 `deliveryOf`，產生 `row`、`stub` 或什麼都不產生（被扣下的 logged 列），最後一個摘要。`ask` 在這裡變成 `unanswered`。條文沒有說到、由協調者定的六件事記在 S23。**還沒做的，都屬於這一項**：(a) 從資料庫讀列與註記、組出 request 的那一層；註記從哪裡讀等 Q14。(b) plan D33 的過渡遮蔽步驟。(c) 「三種系統列一律交付」：那三種列今天不存在，等第一個寫入者（T010）一起做。(d) 在匯出 worker 上執行、API 讀取呼叫同一個函式。(e) 接上匯出的時機是 Q19。**量測（CHK037）**：這一片沒有呼叫者，計畫解析的時間沒有變，「改動前後各量一次」留到接上的那一片。先量了純核心本身：5 萬列一次完整的串流，0 筆註記 60–99 ms，10 筆 213–222 ms，100 筆 1517–1614 ms（本機，各三次）。時間跟著註記數走，因為 `resolveMarks` 讓每一筆註記掃過每一列一次（T011 的完成註記已經寫明它是參考實作）；註記上千筆時這會是秒到十秒的等級，接上之前要先處理，或等 FR-005 的投影。**gate 看不到的**：`verify:architecture` 以識別字名稱比對，`deliver` 與三個前端檔的區域名稱同名，所以它沒有呼叫者這件事不會被回報，allowlist 也放不進去；allowlist 12 → 10（`resolveMarks`、`deliveryOf` 有了呼叫者）。
  > **進度（2026-12-04，切片 4b；spec 修訂 S24）：上一則的 (b) 完成，仍然沒有呼叫者，所以不打勾。** `src/core/delivery/transitional-mask.ts` 的 `applyReplacements`：套用操作者遮過的替代值、拿掉被替換欄位的 `*_ref`、拿掉 `rowId`。`deliver` 的 request 多一個 `replacementsOf(id)`，只對交付的列問；交付的項目與摘要多 `redacted`。`scrubPii` 不在這裡（S24 第 2 項），屬 T014。與 `redactEventForExport` 的逐列比對走真的 `ingest()`。還沒做的仍是上一則的 (a)、(c)、(d)、(e)。
  > **進度（2026-12-04，切片 6）：切片 4a 那一則的 (c) 做了一種，(a) 的註記來源定了；仍然沒有呼叫者。** Q14 已裁定（裁定 17）：註記從鏈上的 `system:delivery_mark` 讀，讀取函式是 `readDeliveryMarks()`（T010 的註記）。「三種系統列一律交付」只做 `system:delivery_mark`：`deliveryOf` 不拿註記問它，四格測試在 `test/delivery/state.test.ts`。`system:delivery_rule` 與 `system:name_resolved` 今天沒有寫入者，仍然沒做。還沒做的：(a) 的其餘部分（讀列、組出 request）、(d)、(e)。
  > **進度（2026-12-04，切片 7；spec 修訂 S26）：切片 4a 那一則的 (a) 完成，仍然沒有呼叫者，所以不打勾。** `src/core/delivery/load.ts` 的 `loadDeliveryRequest({ rows, basis, scope, includeOutOfScope })` 從專案組出 `deliver` 的 request：快照是 `basis`（`takeExportSnapshot()`）當下與之前的每一列，兩個 tier；註記讀到同一個位置（`readDeliveryMarks(basis)`）。快照裡的列只帶判斷會讀的欄位（`judging-row.ts`：6 個信封欄位加 `data` 的 12 個鍵）。量測（本機一次、20 萬列合成資料、強制 GC 之後的 heap）：完整的列約 298 MB，判斷用的列約 93 MB。讀不完（說還有下一頁卻不給 cursor，或給同一個 cursor）丟錯；`readDeliveryMarks` 原本會安靜地停。`isCleared` 一律回答否（清除內容是 T083）；`replacementsOf` 是 `getSanitizedFields`。**沒有凍結、留給 T022 的兩件事**：遮蔽的替代值（側表沒有鏈位置）、`basis` 之後被保留期限移除的 logged 列。**還沒有做的**：上面修訂註記要的前後量測（要等有呼叫者，T015）；以 `json_extract` 取欄位在同一份資料上快 2.8 秒，但布林值會變成 0／1，等有前後數字再決定。計數檔：架構 allowlist 拿掉 `readDeliveryMarks`（有呼叫者了）、加入 `loadDeliveryRequest`（還沒有），11 條不變；出口表登記 `load.ts` 為 `delivery` 讀取者，`EXIT_BASELINE` 仍是 12。
  > **完成（2026-12-05，切換分支 [#1029](https://github.com/guan4tou2/REDLOG/pull/1029)；切片 D2–D5c）：打勾。** 匯出計畫（json、ndjson、timeline、HAR、bundle）在匯出 worker 上、API 的五個出口在各自的路由裡呼叫同一個 `deliver()`；`includeOutOfScope` 是請求的欄位。切片 4a 那一則的 (a)、(b)、(d)、(e) 完成，(e) 照裁定 18 與 T031、T032 同一次合併。(c) 只剩 `system:delivery_rule` 與 `system:name_resolved`：今天沒有寫入者，跟它們的寫入者（T010、T033）一起做。CHK037 的前後量測與 Q19 的量測在 `verification.md`。修訂註記要求的「先回報再合併」：2026-12-05 回報（中位數 842 ms → 1,572 ms），擁有者回覆「CI 綠就合併」（裁定 32）；#1029 以 `050137bb` 合併。
- [x] T014 `src/core/delivery/writers/`：json、ndjson、timeline、har、bundle 只吃 `DeliveryStream`；`DeliverySummary` 依 FR-045 寫入各格式。刪除 `redact-export.ts`、bundle 內的排除與 sanitize 交換（`bundle-export.ts:347-416,437-475`）、`scope-sanitize.ts` 的 `isPersonalDomain`／`scopeMaskReplacements` 的交付用途。
  > **修訂註記（2026-12-03 深夜，修訂 S19；Analyze）**：刪掉 `redact-export.ts` 與 bundle 內的 sanitize 交換之後，Phase 1 到 Phase 4 之間沒有任何程式把遮蔽過的值寫進輸出，T050 的遮蔽引擎在 Phase 4。plan D33 補上過渡：`deliver` 帶一個步驟，做今天 `redactEventForExport` 在沒有傳範圍時做的事，T052 刪除它。RED：一列有遮蔽替代值的事件，匯出成 json 與 bundle，輸出含替代值、不含原值，被替代的內文欄的 `*_ref` 不在輸出；寫手切換前後同一個案例都綠。
  > **註記（2026-12-04，切片 4b；spec 修訂 S24）**：(1) 操作者資訊清洗（`scrubPii`）留在寫檔的那一層：`deliver` 產出的是列，`scrubPii` 作用在寫出去的文字上（`EventFileWriter.write`）。這一項搬 writer 時它跟著搬，支援的格式不變（plan D33 第 3 項）。(2) `BODY_REF_FOR` 今天在 `redact-export.ts`，`transitional-mask.ts` 與 `bundle-export.ts` 從那裡匯入（另有三個測試檔）；刪 `redact-export.ts` 時把表搬到 `src/core/delivery/`。(3) 讀程式看到、還沒有執行確認的一件事：bundle 自己的那一份替代值交換（`bundle-export.ts:360–368`）不拿掉被替換欄位的 `*_ref`（`redactEventForExport` 會拿掉），之後又從交換後的資料收集要複製的 body 指標（`:389–396`）。刪掉它之前先寫一個測試確認今天 bundle 實際交出什麼，再決定這一項的 RED。
  > **註記（2026-12-04，裁定 18；Q19）**：T014–T017（writer、匯出計畫、API 路由、對話框改接 `deliver()`）不單獨合併進 `main`，等 Phase 2 的回答畫面（T031、T032）一起合併。擁有者對 Q19 回覆「一起合併」（[2026-12-04 DECISIONS §2](../../docs/records/2026-12-04/DECISIONS.md)）。在那之前照常合併沒有呼叫者的部分：`deliver`、列與註記的讀取、過渡遮蔽、`groups.ts`、交付紀錄。切換的那一步合併之前，先量 Q19 的推論（沒有設範圍的專案匯出 0 列）：它到今天還是推論，不是量到的。
  > **完成（2026-12-05，切片 D3ab、D3c、D5）：打勾。** writer 沒有搬進 `src/core/delivery/writers/` 這個目錄：json、ndjson、timeline（`export-events-file.ts`）、HAR（`har-export-stream.ts`）與 bundle（`bundle-export.ts`）原地改成只寫 `deliver` 交出的列，各帶 FR-045 的摘要。`redact-export.ts`、bundle 內的排除與 sanitize 交換、`scope-sanitize.ts` 的範圍遮蔽刪除。Q19 已量：沒有設範圍的專案，擷取的列一列都不交出，標記與 `system` 列照 FR-021 末列交付（`verification.md`）。
- [x] T015 `export-planning.ts`：計畫由 `deliver` 的摘要產生；`ExportCounts` 改為 `{inScope, outOfScope, includedOutOfScope, unanswered, operatorExcluded, cleared, reclassified}`；`validateExportSources` 比對交付狀態摘要（Edge Cases）。
  > **完成（2026-12-05，切片 D2、D8）：打勾。** `ExportCounts` 照這一行，另加 `deliveredByDecision`（裁定 30，修訂 S43）；`reclassified` 是 0（FR-106 沒有做）。`validateExportSources` 對選到的每一列問 `deliver`，寫出時件數、證據摘要或交出列 id 的摘要與計畫不同就拒絕。
- [x] T016 `api-server.ts`：`GET /api/events`、`/api/events/search`、`/api/http-body/:sha`、`/api/terminal/replay`、`/api/export/har`、`/api/export/bundle` 全部經 `deliver`；回應帶 `excluded`（FR-037、FR-045）。T002 的 API 出口翻綠。
  > **註記（2026-12-04，裁定 29；修訂 S42）**：兩個匯出路由另外在鏈上寫交付紀錄：`POST /api/export/bundle` 的 seal 帶 `delivery`，`GET /api/export/har` 先算好回應本文的雜湊、寫一列 `system:export_sealed`，再送出回應；seal 寫不進去就回錯誤。`destination` 是 `'api'`。四條讀取路由照 FR-113 第 3 項只在回應帶 `delivery`，不上鏈。
  > **完成（2026-12-05，切片 D5、D5b、D5c）：打勾。** 六條路由經 `deliver`，四條讀取帶 `excluded` 與 `delivery`，兩條匯出路由寫 seal（裁定 29）。`single-exit` 的「尚未經 `deliver()`」清單是空的；`no-withheld-api.property` 的每個 API 出口是一般的 `it`。讀取只把被問的列的閉包交給 `deliver`（D5b），註記一句查詢讀出（D5c）。
- [x] T017 [US1] `ExportMenu.tsx`：包含區段（FR-031）取代 `:601-606` 的三列與 `maskScope` 開關（`:529-530`）；「這次包含」勾選；完成畫面一行摘要（FR-036）。`test/ui-copy.test.ts`、對話框快照（主動作唯一，SC-008）。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：(1) 勾「這次包含」之後「範圍外」一列的數字不變（FR-031 的 S19 註記）。(2) FR-035 的「立即重新解析」對「這次包含」與改目的地兩項屬於這個任務；回答待確認的那一半在 T032。(3) Gate 的 e2e 是 T025。
  > **完成（2026-12-05，切片 D2、D8；e2e 是 T025）：打勾。** 包含區段（範圍內／交付／範圍外加「這次包含」／待確認／已排除／已清除／分類改變）取代遮蔽開關與舊的三列；完成畫面列出扣下的理由。「交付」一行是裁定 30（D8）。
- [ ] T018 [US3] 活動紀錄的一個鍵（FR-010，「不納入交付」）、右鍵選單的選取延伸（FR-011）、列上的「不交付」符號（FR-015 修訂 S5：不收合）、閱讀器第一行（FR-016）、目標頁照常計數並帶符號（FR-017 修訂 S5）。先讀 `src/renderer/src/lib/shortcuts.ts` 全檔與 `useListKeyboard` 確認 `p` 未被佔用，衝突時另選並記入 plan D14。（修訂 S13，R27）右鍵選單的「以後一律」：選取的列都是本機 shell 指令且工作目錄相同時，多一個對象「那個資料夾」（FR-013）。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：「以後一律」寫的是規則，規則在 T033 才有。Phase 1 的右鍵選單沒有「以後一律」；它與 S13 的「那個資料夾」一起移到 T033／T038 之後做，仍屬於 FR-013。
  > **註記（2026-12-04，裁定 28；修訂 S41）**：檢查器的「不匯出」開關不等這個任務：它在切換的那一次合併裡改成寫 `system:delivery_mark`（開＝不交付，關＝撤回）。這個任務的其餘部分（活動紀錄的鍵、右鍵選單、列上的符號、閱讀器第一行、目標頁）照舊。
- [ ] T019 [P] 查詢語言鍵 `delivery:`（FR-006）與 `operator` 讀取的搜尋預設排除個人列（FR-007），經 `parseQuery` 同一份契約。
  > **Superseded（2026-11-13，修訂 S5）**：不排除。T019 只做查詢鍵 `delivery:`（值含 `operator-excluded`）；另加 RED：同一個文字搜尋在一列被排除前後回傳相同的 id 集合。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：這個任務等 074 的 `parseQuery` 契約（plan「順序」），不在 Phase 1 的 Gate。上面那一條 RED 跑在操作者自己的路徑（IPC 的搜尋），不是 `GET /api/events/search`：後者是交付出口，被排除的列在那裡會被扣下（FR-113、T016）。
- [x] T021 [P] RED：I4 出口表（FR-113 第 1、2 項）：`test/delivery/single-exit.test.ts` 加一張表，列出 `api-server.ts` 每個 `route ===`／`route.match`、每個回傳事件內容的 `ipcMain.handle` 頻道、`cli/redlog-cli.js` 每個子指令，各標 `deliver`／`operator`／`no-event-content:<理由>`；表外一條即失敗，標 `deliver` 而不經 `deliver()` 也失敗（今天 6 條 API 路由與 2 個 IPC 頻道為紅，是 T001 的基準）。
  > **修訂註記（2026-12-03 深夜，修訂 S19；於 `main@8b9989e9` 量測）**：`api-server.ts` 有幾條路由不在 FR-113 的三張清單裡：`POST /api/marker`（`:579`）、`POST /api/loot/scan`（`:595`）、`POST /api/http-verify`（`:616`）、`POST /api/screenshot`（`:630`）、只在測試開啟的 `POST /api/events/seed`（`:340`）、`POST /api/sanitize`（`:850`，Phase 4 刪）。這張表給每一條貼標，標籤由讀那一段處理函式決定，不由路徑名推測；`no-event-content` 的每一項寫一句理由。今天的數量：`api-server.ts` 的路由約 30 條、`ipcMain.handle` 166 個（14 個檔）、CLI 子指令約 20 個；表的第一版記下實際數字。
  > **進度（2026-12-04，切片二）：API 與 CLI 完成，IPC 未做，所以不打勾。** `api-server.ts` 的路由 **33 條**、CLI 子指令 **18 個**，全部在表裡（上面註記的「約 30 條」「約 20 個」是估計）。路由：`deliver` 7 條（FR-113 的六條加 `/api/scope`，見 FR-113 的 S20 註記）、`capture` 5 條、`no-event-content` 21 條，各帶一句理由。子指令：`deliver` 4 個（`search`、`events`、`replay`、`export`）、`capture` 4 個、`no-event-content` 10 個。今天沒有任何一處呼叫 `deliver()`，七條路由都在「尚未經 `deliver()`」的清單，清單只能縮短；一條的處理區塊開始呼叫 `deliver()` 而沒有從清單刪掉，也會失敗。子指令呼叫的每一條路由（`request(` 與 `requestRaw(`）都對回這張表：標 `no-event-content` 的子指令呼叫 `deliver` 路由即失敗。以第三種寫法加的路由（不是 `route ===` 也不是 `route.match`）會失敗，不會消失。**還缺**：`ipcMain.handle` 166 個不在表裡。原本要放一個 `it.todo` 標示缺口，拿掉了：Vitest 的 JUnit 報告把 todo 算進 `skipped`，CI 的 skip 基線會擋；缺口寫在測試檔開頭的「看不到的」清單。
  > **完成（2026-12-04，切片二之二）：IPC 這一半補上，打勾。** `ipcMain.handle` **166 個**（14 個檔）全部在表裡：`deliver` 2 個（`data:resolveExportPlan`、`data:executeExportPlan`，都在「尚未經 `deliver()`」的清單）、`capture` 6 個（為了把一列寫進紀錄而存在的頻道）、`operator` 36 個、`no-event-content` 122 個，各帶一句理由。改設定或狀態、順帶記一列 `system:*` 的頻道不是 `capture`，是 `no-event-content`，與 API 那張表對 `POST /api/bookmarks`、`/api/recording` 的標法一致。標 `no-event-content` 或 `capture` 的頻道與路由，處理區塊裡出現任何讀取原語，就要在例外表寫出讀了什麼、回應為什麼不帶內容（IPC 12 項，路由 2 項），而且要點名區塊裡的每一個讀取原語。三個標籤是開檔之後才改成 `operator` 的：`scope:getLastRecompute` 的回應帶上一次重算新標記與清除的目標名稱（`src/core/scope-recompute-run.ts:273,278`）；`terminal:list` 帶每個窗格執行中的指令文字（`src/main/terminal-manager.ts:227`）；`events:setNote` 回傳存下的備註。**表看不到的**，測試檔的檔頭也寫了：處理函式再往下一層的讀取；15 個 `ipcMain.on`／`once` 的單向訊息；主行程推給視窗的訊息。推送會帶事件內容（`events:new-batch` 帶新列，`terminal:data:<id>` 帶終端機輸出）；7 個 `webContents.send` 的位置都送到主視窗或 HUD 視窗，沒有一個送到外掛的宿主。測試記下每個檔的位置數，多一個或少一個就失敗，要求重讀接收者。
  > **更新（2026-12-04，裁定 19；spec 修訂 S25）**：`GET /api/scope` 不再回傳 `violations`，從 `deliver` 改回 `no-event-content`。路由的標籤：`deliver` 7 → 6 條、`no-event-content` 21 → 22 條；「尚未經 `deliver()`」的清單 7 → 6 條。`EXIT_BASELINE`（12）與 `IPC_DELIVER_BASELINE`（2）沒有變。
- [ ] T022 I4 交付紀錄（FR-113 第 3 項）：RED `test/delivery/delivery-record.test.ts`（截到 `chainHead` 重跑，摘要相同）；`src/core/delivery/record.ts`；`system:export_sealed` 的 `delivery` 欄，非 bundle 格式在檔案寫完後也寫一列 seal；API 讀取回應帶 `delivery`；計畫指紋涵蓋 `basis`（FR-041）。072 登記 `export_sealed` 的新欄位（072 T010 同一處）。
  > **修訂註記（2026-12-03 深夜，修訂 S19；於 `main@8b9989e9` 量測）**：(1) 兩個 verifier 各有白名單，名單外的欄位讓整份驗證回 `UNSUPPORTED`：seal 的 `SEAL_DATA_KEYS`（`bundle-verify.ts:66`、`tools/redlog-verify.py`）與第 4 版 manifest 的 `V4_MANIFEST_KEYS`（`bundle-verify.ts:51`）。seal 加 `delivery` 欄時，兩個 verifier 的名單在同一個變更加入，並有一個測試用新 seal 跑兩個 verifier。(2) Phase 1 的 bundle 把計數放在 manifest 既有的 `exportPlan.counts`（鍵已在名單內，形狀隨 T015 改）；manifest 不加新的頂層欄位，那是 T041 的第 5 版。對話框數字對 bundle 的比對（US1、T025）讀這個欄位。(3) `basis.scopeVersion` 在 Phase 10 之前是 `null`；「截到 `chainHead` 重跑」的測試把當時的範圍快照一起傳入（FR-113 的 S19 註記 (b)）。(4) `stubIdsSha256` 的定義與 seal 的寫入順序見 FR-113 的 S19 註記 (a)、(c)。(5) 非 bundle 格式也寫一列 seal、seal 多一個欄位，都是鏈上的新內容：實作前逐項對出它的裁定依據，對不出來的先問擁有者。
  > **進度（2026-12-04，切片 8；spec 修訂 S28）：前半完成，仍然沒有呼叫者，後半沒有做，所以不打勾。** `src/core/delivery/record.ts`：`idListSha256`（排序後的 id，UTF-8 位元組升冪，每個後面一個 LF）與 `recordDelivery(loaded, summary)`（回傳 `basis` 與 `result`）。`DeliverySummary` 多 `selectedIdsSha256`、`stubIdsSha256`；`loadDeliveryRequest` 多回傳 `chainHead`。Gate `test/delivery/delivery-record.test.ts` 綠（5 案：同一個 `basis` 重跑相同、兩種列順序相同、較晚的 `basis` 不同、兩個釘住現況的案例）。**後半還沒做**：`system:export_sealed` 的 `delivery` 欄、非 bundle 格式的 seal 列、兩個 verifier 的名單、API 回應的 `delivery` 欄、計畫指紋涵蓋 `basis`、072 的登記。上一則註記的第 5 點仍然成立：那些是鏈上的新內容，實作前先問擁有者；到 2026-12-04 為止還沒有問。`recordDelivery` 在 architecture allowlist 裡，接上呼叫者的那個修改把它拿掉。
  > **裁定 25（2026-12-04，修訂 S35）**：第 5 點的「非 bundle 格式也寫一列 seal」由擁有者裁定 (A)，限 app 的匯出。它跟 T014 一起做：seal 的內容要 `deliver()` 的摘要。「seal 多一個欄位」（bundle 既有的 seal 加 `delivery`）還沒有問。
  > **裁定 26（2026-12-04，修訂 S36）**：「seal 多一個欄位」由擁有者裁定 (A)：bundle 既有的 seal 也帶 `delivery`。第 5 點的兩件都有了裁定依據；`/api/export/*`、CLI 匯出、Exporter 批次寫 seal 仍待問。
  > **裁定 29（2026-12-04，修訂 S42）**：`/api/export/*` 與 CLI 匯出寫 seal 由擁有者裁定 (A)，照 FR-113 第 3 項：`POST /api/export/bundle` 的 seal 帶 `delivery`，`GET /api/export/har` 每次回應寫一列 seal。實作在 T016（切片 D5）。第 5 點列的三件只剩 Exporter 批次（Phase 8）。
  > **進度（2026-12-05，切片 D4、D5）：後半做完，只剩 072 的登記，仍不打勾。** 非 bundle 格式的 seal、bundle 與 API 匯出的 seal 帶 `delivery`、兩個 verifier 的名單、讀取回應的 `delivery`、計畫指紋涵蓋 `basis` 的測試都在。沒有做的：072 登記 `export_sealed` 的新欄位（與 T010 同一處，T010 也還沒做）；Exporter 批次在 Phase 8。
- [x] T023 [P] RED（修訂 S9，R23）：`test/delivery/state.test.ts` 加格：範圍外的 `dns_query`、`dns_response` → `ask`／`undetermined`，組 `host:`；範圍外的 `ssh -D`、`sshuttle -r`、`chisel client`、`ligolo -connect` → `ask`，組 `host:<樞紐>`；同一主機的 `nmap` 與 HTTP 列 → `withhold`／`out-of-scope`；勾「這次包含範圍外」不改變前兩者。今天沒有 `deliveryOf`，全紅；T011–T013 翻綠，樞紐的格等 T061。
  > **修訂註記（2026-12-03 深夜，修訂 S19）**：樞紐的格在 Phase 1 以 `it.fails` 標示並寫 T061。這個任務原本不在 Phase 1 的 Gate 行裡；Gate 行的 S19 註記把它與 T024 加進去。
  > **完成（2026-12-04，切片 3c）**：`state.test.ts` 的 T023 區塊。範圍外的 `dns_query`、`dns_response` 是 `ask`／`undetermined`，勾「這次包含範圍外」之後仍是；同一主機的 shell 指令與 HTTP 列是 `withhold`／`out-of-scope`，勾了之後是 `deliver`／`included-this-export`；勾了不改變待確認、已排除、已清除。四個樞紐指令各一格 `it.fails`，標 T061。問題組的鍵（`host:`）不在這裡，T031 斷言。
  > **更新（2026-12-04，裁定 21；spec 修訂 S30）**：Q17 選 (A)。`scope-recompute-run.ts` 的摘要列不再寫 `newly_flagged_targets`、`cleared_targets`；`test/scope-recompute-run.test.ts` 多一案。`state.test.ts` 裡摘要列的那一案不再標「today:」；`scope_cleared` 的那一案仍標「today:」：它的列寫出主機，裁定沒有涵蓋。
- [ ] T024 [P] [US3] RED（修訂 S17；R31–R33，FR-008）：`test/delivery/operation-unit.test.ts`：US3 情境 3、5、6、7、8 各一案例——標請求列／回應列，整次往返扣下，另一個 `flow_id` 不受影響；標一則 `ws_message`，整條連線扣下，含之後送達的訊息；標 `tool_call`／`tool_result`，同一個工作階段的另一列扣下，另一個工作階段的同一個 `tool_use_id` 不受影響，工具呼叫引起的 shell 指令不受影響；`clear` 任一列，整筆回到原狀；`tcp_*`、`dns_*`、AI 訊息列逐列。排除規則只符合一筆操作的其中一列時，整筆扣下。T002 的 property test 加一條：同一筆操作的列不會一半交付、一半 `operator-excluded`。
  > **修訂註記（2026-12-03 深夜，修訂 S18）**：再加 US3 情境 9、10 與三組案例。(1) 註記順序：`withhold`→`clear`（不同列）之後不是 `operator-excluded`，重建投影與新列送達後仍然不是；`withhold`→`clear`→`deliver`：只有被涵蓋的列是 `deliver`；最後一筆是 `withhold` 時整筆扣下。(2) 晚到與沒有結束的操作：沒有結束列的指令、沒有結果的工具呼叫、沒有回應的請求、還開著的 WebSocket，被扣下之後其餘的列送達即扣下。(3) 缺身分欄位的列：不配對，釘住現況。另斷言同一筆操作的兩列可以有不同的範圍結果（請求 `deliver`／`in-scope`、回應 `ask`），而且規則扣下一筆操作時不蓋過其中一列生效中的 `deliver`。上一句的 property 只對「沒有任何一列帶生效中的 `deliver` 註記」的操作成立。
  > **進度（2026-12-04，切片 3c）：情境 3、5–10 與註記順序、晚到的列、缺身分欄位的列都寫了；規則的兩案與 property 沒有，所以不打勾。** `test/delivery/operation-unit.test.ts`。沒有寫的：「排除規則只符合一筆操作的其中一列時整筆扣下」「規則不蓋過生效中的 `deliver`」等 T033 有規則可以餵；property 等 T002（`fast-check`）。情境 5 的 HAR 與 body 引用在 T013。檔尾一個區塊走真的 `ingest()`：`ssh -D` 的指令列與 pipeline 寫出的 `pivot` 推導列，從 SQLite 讀回來再問 `deliveryOf`。
- [ ] T020 刪除：`do_not_export` 表與 `db/do-not-export.ts`、IPC `events:toggleDoNotExport`／`events:isDoNotExport`、`TimelineEventInspector` 的切換鈕與四個 i18n 鍵；`scope.personalDomains` 設定鍵與其讀者；`export.preview.dropped`、`personalDropped`、`maskScope*`、`policy*` 等 i18n 鍵；`verify:i18n` 會指出斷言它們的測試，一併改寫（CLAUDE.md「Changing behaviour」）。
  > **修訂註記（2026-12-03 深夜，修訂 S19；Analyze）**：`scope.personalDomains` 的讀者不只在交付這一側。規格 021（Verified）的 FR-001、FR-004 讓時間軸、搜尋、Transcript、HTTP History 與 Loot 預設隱藏對這些網域的列，並有一個篩選控制項可以顯示；它的 FR-005 寫明不改匯出政策。刪掉設定鍵就拿掉這個檢視篩選。找不到擁有者對「刪除這個檢視篩選」的裁定（spec.md 矛盾表的 S19 一列）。這個任務在問過擁有者之前，只刪交付這一側的讀者，設定鍵與檢視篩選留著。
  > **註記（2026-12-04，裁定 28；修訂 S41）**：交付這一側提前到切換的那一次合併：`do_not_export` 表、`db/do-not-export.ts`、IPC `events:toggleDoNotExport`／`events:isDoNotExport` 刪除，檢查器的開關改寫註記，既有的標記不搬。`scope.personalDomains` 與規格 021 的檢視篩選照上一則註記，仍待問。
  > **進度（2026-12-05，切片 D7a、D7b、D9；裁定 31）：交付這一側的表與 IPC 做完，仍不打勾。** IPC 刪除、檢查器的開關改寫註記（D7a）；表與 `db/do-not-export.ts` 刪除（D7b）。裁定 31 取代上一則的「既有的標記不搬」：新版第一次開啟舊專案時，把表裡的標記寫成鏈上的註記，同一個交易刪表（D9，`src/core/delivery/carry-over.ts`）。還在的：`scope.personalDomains` 設定鍵與它的讀者、規格 021 的檢視篩選（待問）；i18n 鍵 `export.preview.personalDropped`、`export.preview.policy*`；檢查器開關的四個 `timeline.doNotExport*` 鍵照裁定 28 留著（開關還在）。
- **Gate**：五道 gate；T001 為 0 違規；T002、T003（單面）、T005 綠；T006–T009、T021、T022 綠且各自的突變被殺死（SC-011）；e2e「預覽＝位元組」一支（`e2e/export-delivery-counts.spec.ts`，CI）。
  > **修訂註記（2026-12-03 深夜，修訂 S19；Analyze）**：這一行照字面在 Phase 1 做不到：T002、T003、T009、T023 各有等後面 Phase 的格。成立的讀法：T001 為 0 違規；T002、T003、T005、T009、T023、T024 的 **Phase 1 子集**綠（子集寫在各任務的 S19 註記），其餘的格以 `it.fails` 留在同一個檔並標任務編號；T006–T008、T021、T022 綠；T006–T009 的突變以人工方式殺死並把輸出記在 `verification.md`（CI 的突變步驟是 T056）；e2e 一支是 T025。T019 等 074 的 `parseQuery` 契約，不在這個 Gate。
  > **註記（2026-12-04，裁定 18）**：這個 Gate 裡要靠切換才成立的兩項（「T001 為 0 違規」與 e2e「預覽＝位元組」）等 T014–T017 合併，也就是與 Phase 2 的 T031、T032 同一步。沒有呼叫者的部分與它們各自的 gate 不受影響。
  > **進度（2026-12-05）**：要靠切換的兩項成立：T001 為 0 違規（`single-exit` 的清單是空的，D5）；e2e 一支（T025）在 CI 綠。Gate 的其餘項目照上上一則註記，這一次沒有逐項重新核對。
- [x] T025 [US1]（修訂 S19 新增；原本只寫在 Gate 行、沒有任務）`e2e/export-delivery-counts.spec.ts`：匯出對話框「包含」區段的每個數字，等於完成畫面摘要的數字，等於輸出檔的數字（json 的頂層 `delivery`、bundle manifest 的 `exportPlan.counts`）；一列標「不納入交付」之後三者一起變。只在 CI 跑（本機不開 Electron 視窗）。
  > **完成（2026-12-05，切片 E）：打勾。** 一個有範圍的專案，範圍內、範圍外、沒有主機的列各有；對話框、完成畫面與檔案（json 的 `delivery`、bundle `manifest.json` 的 `exportPlan.counts`）三處相同，標記一個指令前後各比一次。CI 從 `fdd7f550` 起綠。

## Phase 2 — 待確認就地分組回答；規則（修訂 S3：原標題另有「私人終端機」）

- [x] T030 [P] `test/fixtures/delivery/engagement-a.ndjson`（2,000 列）、`engagement-a-day2.ndjson`（+500）與標註；`scripts/measure-delivery-questions.mjs`（plan D15）。RED：門檻（SC-003）。
  > **完成（2026-12-04；裁定 27，修訂 S40）**：樣本由 `test/fixtures/delivery/generate-engagement-a.mjs` 產生（另有範圍檔 `engagement-a.scope.json`），`test/delivery/question-measure.test.ts` 量並斷言，腳本印出三個數字。第一次量測 42／6／50。裁定 27：第一次的門檻不計每一列都是 `dns` 列的組，量到 25（綠）；第二次 6（綠）；分錯 50 列，`it.fails`，等 T104。
- [x] T031 `src/core/delivery/groups.ts`（FR-025）；「依終端機分開」。
  > **進度（2026-12-04，切片 9；spec 修訂 S29）：FR-025 的八種鍵做了五種，沒有呼叫者，所以不打勾。** `src/core/delivery/groups.ts` 的 `questionGroups(request, { split? })`：單位是操作；鍵 `ai:`、`host:`、`cmd:`、`file:`、`kind:`；每組帶 `key`、`ids`、`sessions`、`hint`；依列數與鍵排序；「依終端機分開」。四個既有模組各多一個 export：`deliveryContext`（`deliver.ts`）、`hostGroupOf`（`scope-evaluator.ts`）、`firstSimpleCommand`（`target-extractor.ts`）、`programName`（`terminal-class.ts`）。`test/delivery/groups.test.ts` 35 案；`load.test.ts` 多一案，從專案載入之後分組。**還沒有的三種鍵**：`rule:`（T037 加規則時一起加）、`conflict:`（T060）、`remote:`（今天沒有 producer 寫 `remote:*`，也沒有任務）。呼叫者是 T032。allowlist 多 `questionGroups` 一項，少 `determinedTarget` 一項：`groups.ts` 用到它，gate 要求移除對不上的項目；它上線的呼叫者仍然要等 T032。分組好不好（問題數、分組錯誤的列數，SC-003）還沒有量，那是 T030。
  > **完成（2026-12-05，切片 D6）：打勾。** 呼叫者是 T032：`buildExportPlan` 有待確認的列時分組。沒有的三種鍵屬於別的任務：`rule:`（T037）、`conflict:`（T060）、`remote:`（沒有 producer）。
- [ ] T104 [P]（修訂 S40，裁定 27）降低問題組的分錯：在 `engagement-a` 上，依組回答後與標註不一致的列 ≤ 20（SC-003 的第三個數字；第一次量測 50）。量到的成因：同一個程式同時用在工作與雜事，成了一個 `cmd:` 組（`python3` 20 列、`cat` 14、`vim` 14）；工作的 AI 工作階段裡一則私人提問（2 列）。完成時 `test/delivery/question-measure.test.ts` 的 `it.fails('T104: …')` 改回一般案例。分組的改動會讓 FR-025 的鍵不同，動手前先寫設計並問擁有者。
- [x] T032 [US2] `ExportMenu.tsx`：待確認行展開為問題組（FR-026、FR-035）；回答寫 `delivery_mark{reason:'answer'}` 並重新解析計畫。
  > **完成（2026-12-05，切片 D6、E2、D8）：打勾。** 待確認一行展開為問題組；回答經 `delivery:answer` 寫 `delivery_mark{reason:'answer'}`（每列最多 5,000 個 id，超過時共用 `batch`，一個交易），對話框立刻重新解析（FR-035）。回答「交付」的列在包含區段的「交付」一行（裁定 30）。「以後一律」是 T038。
- [ ] T033 [US8] `src/core/delivery/rules.ts`：排除規則兩層（修訂 S10）：專案層在 `delivery.rules[]`（`action: deliver | withhold`），機器層在 `delivery.excludeRules[]`（修訂 S4，原 `personal.rules[]`；機器層的過渡：073 Phase 4 前存在 `~/.redlog/delivery-exclude-rules.json`，0600，073 落地時搬入，不留兩份）、專案層 `delivery.rules[]`；`since`；`system:delivery_rule`（FR-020、FR-023、FR-024）。「以後一律」勾選（FR-013）。（修訂 S13，R27）`match.kind` 的 `path`：本機 shell 指令列的 `cwd` 與本機 AI 列的工作路徑，以路徑區段為單位的前綴；RED 先寫 US8 情境 9 與「`/a/b` 不符合 `/a/bc`」「遠端 hook 的列不符合」兩個向量。spec Q9 裁定前，`system:delivery_rule` 的 `pattern` 照 FR-024 現有條文。
  > **註記（2026-12-04，T002 完成時；修訂 S39）**：T002 的產生器（`test/delivery/no-withheld-world.ts`）今天沒有規則，因為規則還不存在。這個任務實作規則時，把兩層的規則加進產生器，oracle 照 FR-004 (3a)、(3b) 判，T002 的每一個出口跟著多跑規則扣下的列。
  > **修訂註記（2026-12-03 深夜，修訂 S19；Clarify 第 2 題、Checklist CHK014）**：FR-010 的鍵在「選取的列都已經是 `operator-excluded`」時寫 `clear`。這些列若是被規則扣下的，`clear` 不改變狀態（規則仍然成立，FR-004 (3a)），操作者按了鍵卻沒有任何變化。Phase 1 沒有規則，不會發生；這個任務實作規則時要定義這個情況，定義前先問擁有者。
  > **修訂註記（2026-12-03 晚，修訂 S14、S15；R28、R29）**：Q9 已裁定 (B2)：每條排除規則帶 `salt`，鏈上寫 `pattern_salted_sha256`，兩層都不寫 `pattern`（FR-024、plan D30）；072 登記的 `system:delivery_rule` 欄位隨之改。Q10 已裁定 (C)：新增排除規則的同一個交易，對目前專案 `created_at < since` 的符合列寫一列批次註記（FR-020、plan D31）；RED 先寫 US8 情境 10、11。
  > **修訂註記（2026-12-03 深夜，修訂 S18）**：「同一個交易」改為 plan D31 的兩步：先在一個 SQLite 交易寫 `add` 與批次註記，再寫規則檔；兩步都成功才回報成功。RED：在兩步之間注入失敗，斷言回報失敗、下一次開專案補一列 `remove`、批次註記仍在且可撤回；符合的舊列 5,001 筆時分成兩列、同一個 `batch`。`selectorSalt` 存在專案資料庫的本機表、不重新產生；RED：鏈上有 `host` 選擇器的註記而鹽不在時，時間界內帶主機的列是 `ask`，`health()` 計數，沒有新的鹽被寫入。
- [ ] T034 [US8] 設定「資料與隱私」分組中既有位置的一列「排除規則」：檢視、刪除規則（修訂 S4、S6：原為「私人」一列、可改動作）。不新增頁面。（修訂 S10）每條顯示層級（本專案／所有專案）；不能改層級。
- [ ] T037 [P] RED（修訂 S11，R25）：`test/delivery/rule-scope-conflict.test.ts`：US8 情境 7、8——客戶 A 建立機器層規則 H，客戶 B 的範圍含 H：`ask`／`rule-scope-conflict`，組 `rule:<id>`，標籤含規則與範圍項目；B 的專案層排除規則 H：`withhold`／`operator-excluded`；機器層規則＋B 的專案層交付規則：`ask`／`rule-scope-conflict`；機器層規則＋範圍外：`withhold`／`operator-excluded`；回答後註記勝。FR-093 加突變「衝突時規則勝」「衝突時範圍勝」，兩者都必須被殺死。T011、T033 翻綠。
- [ ] T038 [US8] RED 後實作（修訂 S10，R24）：`ExportMenu.tsx` 每組的「以後一律」：回答「不交付」時勾選旁的層級值（預設「本專案」，兩項選單）；回答「交付」時沒有層級；US8 情境 5、6；對話框快照（主動作唯一、沒有新增說明文字，SC-008）。
  > **修訂註記（2026-12-03 晚，修訂 S15；R29）**：勾「以後一律」不交付時，既有的符合列由 T033 的同一個動作涵蓋；對話框不多任何勾選或文字（US8 情境 11）。
- [ ] T039 [P] RED（修訂 S14；R28，FR-098）：`test/delivery/rule-text-not-delivered.test.ts`：三種排除規則兩層各一，樣式與鹽帶記號；一筆 `host` 選擇器的註記；一筆從篩選建立的「不交付」註記。對 FR-040 的每一個出口與格式，輸出不含任何樣式、主機、查詢字串或鹽；用原文與鹽算得出鏈上的雜湊。T033 翻綠。
  > **修訂註記（2026-12-03 深夜，修訂 S18）**：斷言的對象是政策資料與由它產生的欄位（FR-098 的修訂列出）；fixture 讓記號只出現在規則、選擇器與被扣下的列。另加一個反向案例：一列交付的列自己的文字含有某條規則的樣式字串、但不符合該規則，它照常交付、文字不變——規則的樣式不是遮蔽清單。
- [ ] ~~T035~~ [US8] 來源列綁定控制項的「私人」值（FR-014）；需要 075 每個 shell 一列的來源列與 073 FR-041 的停止原因（等待 075 Phase 3–6；之前不實作，不以其他介面代替）。
  > **Superseded（2026-11-13，修訂 S3）**：私人終端機取消，本任務不做。
- [ ] T036 刪除 076 FR-050／T071 計畫中的 `private` 動詞與 hook 中的 `redlog private`（若已實作）；協調者修改 071／073／076 的條文後執行（R11）。（修訂 S3）也包括終端機狀態檔的停止原因 `private` 與它在 hook、relay、`terminal-enrollment.ts` 中的分支（若已實作）；071／073／075／076 的指標已加。
- **Gate**：SC-003 的三個數字在 CI 印出且達標；決策表含規則的格全綠。
  > **註記（2026-12-04，裁定 27；修訂 S40）**：「達標」照裁定 27 讀：第一個數字不計每一列都是 `dns` 列的組。第三個數字（分錯）是 `it.fails`，等 T104，所以這個 Gate 在 T104 之前不成立。三個數字由 `question-measure.test.ts` 每次印進 CI 紀錄。

## Phase 3 — Stub 與 bundle 的唯一格式

- [ ] T040 [P] RED：`test/evidence-vectors.test.ts` 新案例（US5 的每一個竄改）；兩個 verifier 同結果。
- [ ] T041 `evidence-rules.ts`：`BUNDLE_VERSION = 5`、seal 新版、stub 的形狀與規則、`window` 與 `complete-chain`（FR-042）；刪除 `projection`、`transformedEventIds`、`sanitized*`、`personalDropped`、`doNotExportDropped` 欄位與 v4 白名單（`bundle-verify.ts:45-49`）。
- [ ] T042 `bundle-verify.ts` 與 `tools/redlog-verify.py`：stub 的連結檢查、扣下摘要的輸出行（FR-043）；不再接受第 5 版以外的 bundle。
  > **修訂註記（2026-11-13，072 修訂 D1）**：第 5 版另含 `kinds.json` 與 `intervals.jsonl`（072 FR-060–FR-065）。T040 的向量、T041 的必要檔清單與 T042 的 verifier 與 072 T063、T065 同一個 PR 或配對 PR；T043 的 writer 呼叫 072 T064 的產生步驟。依 072 Q6 的答覆，不另做一次改版。
- [ ] T043 bundle writer：交付範圍內每個位置寫完整列或 stub；附件跟著列（FR-046，`contains-withheld`）。
  > **修訂註記（2026-12-03，DECISIONS §1 裁定 1、3 與 §7 裁定 8）**：「附件跟著列」這一半已經先做，記在規格 040 的修訂（FR-006）：`withheldAttachments` 對今天被扣下的列回答，預覽、計數、驗證與 bundle writer 都問它。錄影只跟「不匯出」標記走；個人網域的列不讓錄影被扣下（裁定 8），截圖則兩種列都跟。T043 剩下的是完整列或 stub，以及把同一個函式接到本規格的交付狀態。先做的版本以整份錄影為單位，不是 FR-046 寫的分段；要不要細到分段，T043 決定。接到交付狀態之前要先有 Q11 的答覆：四種扣下的理由裡哪幾種讓錄影整份不附。
  > **修訂註記（2026-12-03 晚，修訂 S16；R30）**：Q11 已裁定 (B)：只有 `operator-excluded` 的列讓錄影整份不附，單位照 FR-008。manifest 與匯出面不把附上的錄影寫成依範圍篩選過（FR-046）；加一個案例：錄影裡有 `out-of-scope` 與 `unanswered` 的指令、沒有 `operator-excluded` 的列時，錄影照附。
- [ ] T045 [P] RED（I5，FR-114）：T040 的向量加 US5 情境 4（`evidence.selection`：`filtered` 時兩個 verifier 都印說明行、`all` 時不印、竄改 `selection` 失敗）；沒有鏈的四種格式的 adapter 斷言 `DeliverySummary` 一律存在（計數為 0 也帶）。T041–T043 翻綠。
- [ ] T044 app 內驗證（`chain-anchor.ts` 的 `verifyChainFullAsync`、證據頁）認得清除過的列（FR-044；與 Phase 7 一起生效）。
- **Gate**：T040、T045 綠；SC-004。

## Phase 4 — 遮蔽引擎（076 Q4 的前提之一）

> **順序（2026-12-06，裁定 43，修訂 S47）**：T050、T051 與 T052 裡沒有鏈的四個出口排在 Phase 2、Phase 3 之前；T052 的 bundle 部分、T053、T055 留在 Phase 3 之後。切片 R1（純引擎與測試）、R2（接進 `deliver` 與四個出口）、R3（T054）見 spec 修訂 S47。

- [ ] T050 [P] RED：`test/delivery/redact.property.test.ts`（FR-092）；報告 11 的 I1–I12 各一案例。
  > **修訂註記（2026-12-06，修訂 S46）**：產生器要產出巢狀的形狀，並另加固定案例：(a) 由書籤轉成的標記，值在 `/bookmark/context/lastCommand`；(b) `agent:tool_call` 的 `/tool_input/command`；(c) 標頭的兩種存法：物件（值在鍵 `Authorization` 底下）與 `[名稱, 值]` 成對的陣列；(d) 陣列元素（`/answers/0/data`）；(e) 不改寫的表：`_causes`、`markerId`、`*_ref` 的 `sha256`、`system:delivery_mark` 的 `selector.ids` 在植入後不變；(f) 鍵含 `/` 與 `~` 的 Pointer 在兩個 verifier 都找得到同一個葉；(g) 有替代的列沒有 `data.redactions`，沒有替代的列與鏈上位元組相同；(h) 第 64 層的包裝字串裡的值被替換。
  > **進度（2026-12-06，切片 R1，修訂 S50）**：引擎層級的一半完成。`test/delivery/redact.test.ts`（固定案例：S46 的 (a) 到 (h)，其中 (f) 只驗 Pointer 能解析，兩個 verifier 的部分隨 T053；I1、I2、I5、I9、I12）與 `test/delivery/redact.property.test.ts`（7 個性質，各 300 次，固定種子）。還沒做：「每個出口」與「預覽計數等於實際替代數」（R2）；I3、I4、I6、I7、I8、I10、I11。
- [ ] T051 `src/core/delivery/redact.ts`：規則集（FR-050）、`policyVersion`、結構規則、十六進位規則、loot 值、PII；`scanWrite` 給寫入路徑的 P1、P2、P3、P7（只算 span）。
  > **修訂註記（2026-12-06，修訂 S46）**：走訪整棵 `data`（第 1 點）；不改寫的表與它的測試（第 2 點）；規則拿得到葉的鍵（第 3 點）。`scanWrite` 仍只算最上層欄位（第 8 點）。2026-12-06 起 `src/core/ingest.ts` 的 `detectRedactions` 另掃 `marker` 的 `title`、`notes`、`url`（PR #1046，`EXTRA_REDACTED_FIELDS`）；`scanWrite` 接手時要帶著這一項。
  > **修訂註記（2026-12-06，裁定 44，修訂 S48）**：規則集不含高熵規則。`scanWrite` 照今天的寫入規則算位置（高熵在內），交付不讀。`loot` 規則在值的來源確認之前不算防線（S48 第 3 點）：R2 先定來源並驗證。
  > **進度（2026-12-06，切片 R1，修訂 S50）**：`src/core/delivery/redact.ts` 已有走訪、不改寫的表、葉的名稱、JSON Pointer、三條規則（denylist 字面值、loot 值、標頭名稱），沒有呼叫者。還沒做：其餘規則、`policyVersion`（S50 第 8 點）、`unredactable`、`scanWrite`。
- [ ] T052 `deliver` 每個出口套用 `redactForDelivery`；sidecar 重掃；`http-bodies/<sha>.redacted`；`system:redacted`（FR-051–053）。
  > **修訂註記（2026-12-06，修訂 S48 第 4 點）**：提前的四個出口在 T055 之前同時套用既有的 `sanitize` 結果（`replacementsOf`）與新引擎，先前者後後者。Q31 已裁定（裁定 45，修訂 S49）：放行清單在交付時不算，引擎的輸入沒有它。
- [ ] T053 verifier：遮蔽列的替代雜湊核對與報告行（FR-053）；共用向量。
  > **修訂註記（2026-12-06，修訂 S46 第 4 點）**：`replacements[].field` 是從 `data` 起算的 JSON Pointer；`bundle-verify.ts` 與 `tools/redlog-verify.py` 各自解析，共用向量含巢狀葉、陣列索引與要跳脫的鍵。
- [ ] T054 [US6] `ExportMenu.tsx` 遮蔽區段（FR-032）：數字、就地展開的清單、PII 項；附件清單的「無法遮蔽」（FR-054）。
  > **修訂註記（2026-12-06，修訂 S46）**：「遮蔽 N 個欄位」的 N 是葉的數目，等於 `replacements` 的筆數。展開的清單怎麼稱呼一個巢狀葉（例如由書籤轉成的標記的「當時的上一個指令」）還沒有定：S46 只定了檔案裡的寫法，沒有定畫面上的字。動工前依 `docs/UIUX-STANDARD.md` 提案。
- [ ] T055 刪除：`sanitize.ts`、`sanitized_events` 表、`/api/sanitize`、`redlog-cli sanitize`、`system:sanitized` 的寫入、`operator-pii.ts` 的獨立入口；`docs/redaction-design.md` 改寫為「寫入時偵測、交付時遮蔽」。
- [ ] T056 突變檢查（FR-093），CI 步驟；正式產物不含突變分支的 gate。
- **Gate**：T050、T056 綠；FR-074 的 (b) 成立。

## Phase 5 — 名稱與位址

- [ ] T060 `scope-evaluator.ts`：範圍項目分型（名稱／位址）；`classifyTarget(name?, address?, at, scope, mappings)` 依 FR-101 與 plan D17；目標頁改用它（FR-107）。決策表逐格（FR-102）。
- [ ] T061 `target-extractor.ts`：`ssh` 的最終目的地（`-J`、`-o ProxyJump`、`ProxyCommand` 指名的主機是跳轉，`:31`）；`sshuttle`／`chisel`／`ligolo` 的樞紐主機不作為被包裝工具的目標；`proxychains` 經 `wrappers` 解析（FR-022 第 3、4 項）。T004 翻綠。
  > **補充（2026-12-04，T004 的量測）**：這一項還要做一件原文沒寫的事：讓互動工作階段的 `session_output`、`session_end` 承接開啟它的那條指令的目標。今天它們存成 `target_via: none`（T012 的更正註記）。這是擷取端 `ingest()` 的改動，不只是 `target-extractor.ts`。要翻正的 `it.fails` 是 `session-target.test.ts` 的兩個（互動輸出、`ssh -J`），另補巢狀跳轉一案。樞紐與 `proxychains` 兩案今天已經成立。
  > **進度（2026-12-04，裁定 20；spec 修訂 S27）：上面補充的那一件事提前做完了。** `ingest.ts` 在既有的三條規則之後多一條：`session_output`、`session_end` 承接同一個 `terminalId` 的 `session_start` 列存下的目標，記 `target_via: command`。**這一項還剩**：`ssh` 的最終目的地（跳板不是目標）、樞紐主機、`proxychains`，以及 `target_basis: session-command` 的標示。
- [ ] T062 `hooks/mitmproxy-addon.py`：HTTP 流記錄 `server_addr`（`server_conn.peername`）與 `server_addr_via: direct | upstream`；SNI／Host／URL 不一致時記錄；先以真實 mitmdump 確認直接連線時 `peername` 可靠（plan UNCONFIRMED）。
- [ ] T063 `src/core/delivery/mappings.ts`：`observed-dns`（`dns_response`）、`observed-http`（T062）、`hosts-file`、`lookup` 的讀取與「早於 t 最接近」（FR-103）。
- [ ] T064 `src/main/services/hosts-file-watch.ts`：只把提到範圍項目的條目寫成 `system:name_mapping`（FR-104）。
- [ ] T065 `src/main/services/scope-resolve.ts`：FR-105 的全部條件；`network.offline` 時呼叫路徑不存在（注入的解析器計數 = 0，SC-010）；`system:name_resolved`；範圍設定中的「解析範圍內的名稱」動作；開關 `network.resolveScopeNames` 的預設依 Q5。
- [ ] T066 FR-106：`delivery_state` 記住每列上次交付時的關係；匯出面「分類改變」行。
- [ ] T067 [P] 072 登記 `system:name_mapping`、`system:name_resolved`、`system:redacted`、`system:content_cleared`。
- [ ] T068 [P] 閱讀器第一行的對應來源字（FR-016）。
- **Gate**：US7 的測試；SC-010。

## Phase 6 — 不記錄（R3，選用）

> **暫緩（2026-11-13，DECISIONS §8 第 6 項）**：不排入第一版。任務保留，重新排入前不要動手。
>
> **取消（2026-11-13 深夜，spec 修訂 S6）**：只保留一套錄製流程（DECISIONS §12）；唯一的「不收集」是 Spec 071 的暫停。擁有者已確認取消（不是暫緩）；任務依慣例保留於下，不做。

- [ ] T070 [P] RED：hook 共用向量（071 格式）：`skip` 命令規則、`followShellHistory` 的 bash／zsh 各規則、`ignoredups` 永遠不遵循。
- [ ] T071 app 寫 `~/.redlog/personal-skip.json`；`hooks/redlog-relay.py`、`shell-bash-hook.sh`、`shell-zsh-hook.zsh` 在觀察點讀它與歷史設定；略過用掉序號並計 `ignored-rule`／`shell-history-rule`（需要 071 FR-050 加這兩個原因）。PowerShell：只有 `skip` 命令規則。
- [ ] T072 addon 與接收端的 `host` skip 規則在 commit 前評估（FR-081）；AI 的 `ai-path` 經 `excludedPaths`。
- [ ] T073 075 狀態讀數的「略過 N」（FR-018）。
- **Gate**：T070 綠；US8 情境 2、3。

## Phase 7 — 清除內容（R4）

- [ ] T080 [P] RED：清除後掃描（FR-096，臨時 home）；trigger 例外的單元測試（plan「清除的範圍」UNCONFIRMED 一項）。
- [ ] T081 `event-write.ts`：`no_update_events_hash` 的例外與 `content_clear_authorized` 表（FR-062）。
- [ ] T082 `src/core/delivery/clear.ts`：FR-061 的每一個儲存、`system:content_cleared`、checkpoint、選用 VACUUM。
- [ ] T083 [US10] 活動紀錄與閱讀器右鍵選單的「清除內容」，以既有 `ConfirmDialog` 的輸入確認；確認中列出 FR-065 的項目與連帶失去的回放。
- **Gate**：T080 綠；SC-006。

## Phase 8 — 擴充功能的讀取與 Exporter 目的地（依 076）

> **暫緩（2026-11-13，DECISIONS §8 第 2、4 項）**：Exporter 目的地不排入第一版；擴充功能的讀取等 076 Phase 6，而它等本規格 Phase 4。任務保留。

- [ ] T090 [US9] 076 的 L0 讀取 API、L2 面板資料、Exporter 批次只經 `deliver`；`reads.withheld`；Exporter 不得含 `operator-excluded`（FR-070–073；修訂 S4，原 `personal`）。等待 076 Phase 6 與 Exporter 的 Phase。
- [ ] T091 [US9] 匯出面目的地選單加入本專案已啟用的 Exporter（FR-033）；選它時格式固定為對齊列；`system:export_shipped` 帶 `withheld`。
- [ ] T092 FR-074 的核心檢查：三個條件任一不成立時拒絕啟用 `command`／`content` 層級。
- [ ] T093 076 對齊列的最後一列 `kind = "redlog:delivery"`（FR-045；076 契約 §7 由協調者加入後）。
- **Gate**：US9 的測試；SC-009。

## Phase 10 — 範圍版本與事件當時的授權（修訂 S2；擁有者順序第 3 項）

在 Phase 1–4 之後；T100 與 073 Phase 4 協調（同一個 `config-store`）。

- [ ] T100 [P] RED：`test/delivery/scope-history.test.ts`（FR-119）：擁有者的 14:00／14:30 例子；建立時帶範圍、從未改過；關著時手改 `config.yaml`；只改 `scopeFile` 內容。今天第一案的 `scopeAtEvent` 不存在、後三案鏈上沒有範圍——全紅。
- [ ] T101 FR-115：`logConfigDiff`（`src/main/index.ts:708-724`）在有效範圍改變時寫 `scope.effective` 與 `basis:'saved'`；`config-store` 在開專案（`startProject`）、套用存檔、建立匯出計畫前比對磁碟的 `snapshotScope` 與鏈上最後的 `scope.effective.to`，不同就先寫 `basis:'observed'`。072 登記 `config_changed` 的新鍵與欄位。
- [ ] T102 FR-117：`src/core/delivery/scope-history.ts` 的版本重放與 `scopeAtEvent`；閱讀器第一行「當時範圍外」「當時無法確認」（FR-016）；查詢鍵 `scope-then:`（074 的查詢契約；074 未落地前不做這一半）。
- [ ] T103 FR-116、FR-118：`DeliveryRecord.basis.scopeVersion`；建立計畫時快照 `hash` 不在鏈上即失敗；`deliver` 的 `scopeBasis`（API 與 CLI 參數；匯出面依 Q8）。
- **Gate**：T100 綠；SC-012。

## Phase 9 — 文件與驗收

- [ ] T095 `docs/domain/glossary.md` 新增術語（spec Domain References；修訂 S4：Personal Rule 改為 Exclusion Rule，另加 Delivery Record、Scope Version；不收「Personal」一詞）；`docs/audit-trail.md` 另寫 `evidence.selection` 與範圍版本各證明什麼；`docs/USER-GUIDE` 的匯出一節依匯出面改寫；`docs/audit-trail.md` 寫 stub、遮蔽與清除各證明什麼、不證明什麼。
- [ ] T096 `verification.md`：每個 SC 的證據；實機：真實 mitmdump 的 `server_addr`、hosts 檔監看（macOS／Linux／Windows）。
- [ ] T097 刪除清單 gate（FR-097）：把下列名稱加入 `scripts/verify-specs.mjs` 的 forbidden alias。

## 刪除清單（R8：刪除，不包裝）

| 刪除 | 由什麼取代 | Phase |
|---|---|---|
| `do_not_export` 表、`db/do-not-export.ts`、IPC `events:toggleDoNotExport`／`isDoNotExport`、Inspector 的切換鈕與 i18n 鍵 | `system:delivery_mark`、活動紀錄的一個鍵 | 1 |
| `scope.personalDomains`、`isPersonalDomain`、`excludedPersonal`、`personalDropped` | 排除規則（`host`；修訂 S4，原「機器層私人規則」） | 1 |
| `redact-export.ts`（`redactEventForExport`、`BODY_REF_FOR` 的交付用途） | `deliver`＋`redactForDelivery` | 1／4 |
| `bundle-export.ts` 內的排除、sanitize 交換、scope 遮罩 | `deliver` | 1 |
| `scopeMaskReplacements`、`scopeBodyRefsToDrop` 的交付用途、`maskOutOfScope`／`scopeOnly` 請求欄位、匯出面的 `maskScope` 開關 | 範圍外預設不交付＋「這次包含」 | 1 |
| `sanitize.ts`、`sanitized_events` 表、`system:sanitized` 的寫入、`/api/sanitize`、`redlog-cli sanitize` | 交付時遮蔽、`system:redacted` | 4 |
| `operator-pii.ts` 的獨立入口、`scrubPii` 的格式限制 | 遮蔽規則集的 `pii` | 4 |
| bundle v4 的 `projection`、`transformedEventIds`、`sanitized*`、`doNotExportDropped` 與 verifier 對它們的理解；所有舊版 bundle 的讀取 | 唯一格式（stub、`window`、`withheld`） | 3 |
| `redlog private` 與任何終端機的私人／清除動詞 | 列動作「清除內容」；不想被記錄用暫停（修訂 S3：原文另有「來源列的『私人』」） | 2（R11） |
| `TimelineEventInspector.tsx:483-484`、`Timeline.tsx:1661-1666` 宣稱 layer 4 的註解 | — | 1 |
| （修訂 S3）終端機狀態檔的停止原因 `private` 與 hook／relay 的對應分支（若在本規格合併前已實作）；`delivery_mark.reason: 'private-terminal'` | 暫停（Spec 071 FR-080–FR-084） | 2 |
