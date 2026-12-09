# 2026-12-09 #1063 合併前的獨立審查

這一份記四個相疊的草稿 PR 怎麼變成 #1063、兩份唯讀審查找到什麼，以及每一項的去向。審查由子代理讀程式完成，沒有執行測試；每一項的把握程度照審查的原文標示。

## 1. 四個草稿改開成一個 PR

| 草稿 | 內容 | #1063 裡的 commit |
|---|---|---|
| #1058 | 四種檔案格式與 API 讀取套用遮蔽；排除規則兩層；活動紀錄的排除範圍；HTTP 對端位址；問題組依指令用途分組 | `43dbb81f` |
| #1060 | Spec 072 的區間宣告與 Spec 074 的有序子集區間投影 | `10c12bff` |
| #1061 | 目標聚合移到專案的唯讀 worker | `241b4887` |
| #1062 | 145 個事件種類的登記；由交付後的列重建 `kinds.json`、`intervals.jsonl` | `da2e2acd` |

改開的原因：#1058 的 GitGuardian 檢查失敗。它把 commit `bb29c05c` 裡 `test/delivery/answer-groups.test.ts` 的一個測試用指令名稱讀成密碼（Generic Password），而這項檢查會掃 PR 的每一個 commit，後面再修也清不掉。做法照既有的慣例：不改寫歷史、不 force-push，以「`main` 與各草稿頂端合併後的樹」各建一個新 commit，只把那個指令名稱換掉。

```
git diff --stat $(git merge-tree --write-tree origin/main origin/feat/072-event-registry) feat/077-delivery-stack
 test/delivery/answer-groups.test.ts | 4 ++--
```

原本的 20 個 commit 留在四個草稿上可讀。同一天先合併了 #742（Windows 19.8 萬事件重測）與 #1059（三個相依套件），#1063 建在它們之後。

本機分支 `perf/077-r2a2-literal-prefilter`（遮蔽引擎略過不可能命中的字面值，切片 R2a-2）沒有另開 PR：它的內容已經在 #1058 裡，`git merge-tree` 合併後的樹與 #1063 相同。

## 2. 種類登記、區間投影與讀取 worker 的審查（#1060–#1062）

### 2.1 一項缺陷：區間投影把同一個專案的兩次開啟當成兩個命名空間

- **位置**：`src/core/projections/intervals.ts` 的 `recordScope` 用 `[engagementId, sessionId]`；`closeStart` 與 `closePair` 都以它過濾。
- **為什麼錯**：`sessionId` 是每次開專案時 `resetSession()` 產生的隨機 UUID（`src/core/db/event-write.ts`）。`_causes` 指的 `start_id` 本身就是全域唯一的事件 id，再加上 `sessionId` 的條件只會漏配。
- **會壞的情況**：`src/core/interrupted-commands.ts` 在下一次開啟專案時，替被切斷的指令寫一列 `shell:command_boundary`，`_causes` 指向上一次開啟時的 `command_start`。投影輸出一列 `start_id: null` 的孤兒結束，真正的開始留在 `end_basis: 'open'`。重啟後補送的 `command_end`、`http-flow`，以及以鍵配對的 `terminal-session`、`pivot`、`ai-session`、`process`、`connection` 都一樣：活過一次 RedLog 重啟的 shell、SSH 通道或 Claude Code 工作階段永遠配不起來。
- **測試把它鎖住了**：`test/intervals-subset.test.ts` 的「respects explicit links, capture namespaces…」斷言另一個 `sessionId` 的結束不會關掉 `_causes` 指名的開始。
- **把握程度**：審查標 CONFIRMED；協調者讀過 `recordScope`、`closeStart`、該測試與 `resetSession`，結論相同。
- **去向**：沒有在合併前修。今天沒有正式的呼叫者：`rebuildBundleCompanions` 在架構檢查的允許清單裡，Bundle v5 的寫入端還沒接。原作者把這個行為寫成了測試，改它等於改一項寫明的約定，所以記成 Spec 074 T056 的修訂註記，在 Spec 072 T064 接上 bundle writer **之前**必須處理：明確連結不該以 `sessionId` 過濾；以鍵配對的區間跨開啟時怎麼配，要在規格裡寫明。

### 2.2 不擋合併的發現

| # | 發現 | 把握 | 去向 |
|---|---|---|---|
| 1 | 子集裡以鍵配對的區間會把交付的開始配到**另一次**的結束：S1 交付、E1 扣下、S2 扣下、E2 交付，輸出 S1…E2。FR-062 要的是兩端各自為 null。沒有洩漏被扣下的內容，是簽進去的區間不對。投影看不到被扣下的列，所以一部分是規格層的限制 | CONFIRMED | Spec 074 T056 的修訂註記；規格要寫明這個限制或補上佔位資訊 |
| 2 | 切換專案後立刻刪除它，在 Windows 上可能失敗：`stopProject` 沒有等 `stop()`，舊 worker 最多再開著 `timeline.db` 1 到 5 秒，`rmSync` 會遇到 EBUSY／EPERM。失敗後索引項目還在，重試會成功 | PLAUSIBLE | Spec 074 T028 的修訂註記（三平台打包後的啟動與關閉一起驗） |
| 3 | `scripts/verify-packaged-resources.mjs` 用 `@electron/asar`，但它不是直接相依，靠 builder 的間接安裝被提升才找得到。這項檢查只在 tag build 跑，相依樹一變要到發版才會發現 | CONFIRMED | 下一次發版前補成 devDependency |
| 4 | 正式程式到不了、架構檢查又看不到的匯出：`stableKey`（只有測試用，遞迴呼叫被算成使用）、`Count`（被別處同名的識別字蓋住）、`ProjectQueryService.health()`；`KindFamily` 在兩個檔各寫一次 | CONFIRMED | 接 Bundle v5 時一併收掉 |
| 5 | `system:project_closed` 被當成區間的結束，但登記表裡沒有它；登記測試只查一個方向 | CONFIRMED | 規格本來就排在 Phase 5 |
| 6 | `src/main/index.ts` 裡真正出貨的 `readTargetAggregates` 沒有被測到（測試自己建了一份）；worker 的 bundle 每次 `npm run dev` 只建一次，改了 `query-worker.ts` 會跑到舊的 | CONFIRMED | 與匯出 worker 同一個已知陷阱 |

### 2.3 查過、沒有問題的部分

- 世代防護：worker 的每則訊息都要通過「同一次開啟、同一個 worker、沒有被中止、世代相同」才被採用。A → B → A 是三個不同的世代，第一個 A 的回覆會被丟棄。
- 每一個等待中的 promise 都會結束：回覆、`stop`、`restart`，或連續 5 次失敗後的 `service-unavailable`。
- worker 以唯讀開同一個 `timeline.db`，每個請求一個交易，請求之間不持有讀取交易，不擋 WAL checkpoint。
- 結果與原本相同：worker 呼叫的是同一個 `aggregateTargets()`。
- 兩個 worker 在開發與正式建置都會產生，並與既有的匯出 worker 同樣進 asar。
- 附檔只用遮蔽後的列，跳過佔位列；配對用的指令文字不會被輸出。
- 沒有平方成本；沒有新增 `skip` 或 `it.fails`。

沒有涵蓋：三個平台打包後 query worker 能不能啟動（074 T028 未完成；設計上沒有行程內的後備，載不到 `better-sqlite3` 時目標頁會一直是 `service-unavailable`）；登記表每一種的欄位值只透過測試的 golden 比對過。

## 3. 交付遮蔽的審查（#1058）

### 3.1 兩個出口在合併前修掉（`86ae30a1`）

| 出口 | 問題 | 修法 |
|---|---|---|
| `GET /api/http-body/<sha>` | relay 把每一段終端機輸出送兩份：整理過的文字在 `stdout`，同一批位元組原樣放在 `output_body`，ingest 一律以 base64 存進 body store。遮蔽換掉了文字，卻把原始那一份的參照留在列上：`GET /api/events` 顯示 `[REDACTED:…]`，同一列的 `output_body_ref.sha256` 拿去問 `/api/http-body` 仍然拿到原文（列要先被一次搜尋連進 body 索引） | `src/core/delivery/file-mask.ts`：原始位元組當文字讀一次，有東西會被換掉時，參照離開這一列；旁邊的文字被換掉時也一樣（色碼會把原始位元組裡的值切開，整理過的文字裡是完整的）。body 路由對「交付的列已不帶的參照」本來就回 404 |
| `GET /api/config` | 回傳整份專案設定。這個堆疊之後設定裡有 `delivery.rules`，含每條排除規則的樣式文字與鹽；兩者都拿到，就能從交付出去的規則列的加鹽雜湊反推被扣下的是哪個主機（FR-024、FR-098） | `src/core/api-server.ts`：回應不含 `delivery` |

兩項各有一個測試（`test/api-delivery-reads.test.ts`），拿掉修正後都是紅的。原始輸出那一項帶一個對照：沒有東西要換的原始輸出仍然拿得到，所以 404 來自遮蔽，不是路由找不到 body。

本機跑過：型別檢查、架構檢查、與這兩處相關的 55 個測試檔加上 `test/delivery/`、`test/kinds/`、`test/extensions/`（2,042 項通過）。13 項失敗都是沙箱不允許寫 `~/.redlog/api-token`；需要監聽埠的檔案（含 `no-withheld-api.property`、`api-http-body-scope`）在沙箱裡跳過，以 CI 為準。

第一項留下兩個已知的缺口，沒有在這次處理：

- 以 base64 存的 **HTTP** 二進位 body 仍照原樣送出。它無法遮蔽，屬於 FR-054 的「無法遮蔽」清單，隨附件一起做（T054）。旁邊的預覽文字被換掉時，既有的規則已經會拿掉它的參照。
- 一個值如果被切在兩段工作階段輸出之間，文字與原始位元組都不會命中。文字本身一直有這個限制。

### 3.2 不擋合併的發現

| # | 發現 | 把握 | 去向 |
|---|---|---|---|
| N1 | 主機規則只比一面：`rules.ts` 用 `determinedTarget(row)`（名稱，否則 `targetId`），不看 `server_addr`。FR-020 說主機規則要比名稱與位址兩面。對 IP 下的規則扣不下「名稱是 `vps.example`、直連對端是那個 IP」的 HTTP 列。方向是少扣 | CONFIRMED | Spec 077 T060 的修訂註記（Phase 5：名稱與位址） |
| N2 | 對 `host:` 問題組回答「交付，以後一律」會蓋過明確排除：`host:client.com` 變成 `*.client.com`，規則的順序在範圍之前，`excludeTargets` 裡的 `admin.client.com` 也被交付。照規格的順序沒錯，但沒有人被問過這件事 | CONFIRMED | **要擁有者決定**（§4） |
| N3 | 機器層規則的回填對目前專案裡較早的相符列一律寫 `withhold`，包含範圍內的列；R25／FR-004 (3b) 要的是轉成詢問。D31 說回填適用機器層規則，沒有排除範圍內的列。兩條規格互相拉扯 | CONFIRMED | **要擁有者決定**（§4） |
| N4 | 沒有 SNI 時 Host 標頭排在 URL 主機之前（`mitmproxy-addon.py` 取 `sni or host or url`）。明確代理的純 HTTP：`curl -x proxy http://other.example/ -H 'Host: app.client.com'` 會以 `app.client.com` 分類成範圍內。`http_host_mismatch` 有記下來，分類時沒有讀它 | PLAUSIBLE | Spec 077 T062 的修訂註記 |
| N5 | 範圍只列位址、列帶名稱、直連對端在範圍內時，`classifyScopeFaces` 回 `unknown`（詢問）；D17 的那一格寫的是範圍內。方向是多問，不是多放 | PLAUSIBLE | Spec 077 T060 的修訂註記 |
| N6 | 主程序的成本：每次 API 讀取都重建遮罩（`lootValuesAt` 走整個專案的 loot 來源，10 萬列時量過 100–280 ms），並同步讀、雜湊、掃描回傳列的每個文字 sidecar；`addDeliveryRule` 的回填在主程序的寫入交易裡走完整個快照；時間軸可見範圍一變就重讀全部交付標記與兩份規則檔；`resolveRules` 每列每條規則各解析一次指令。都沒有量測 | CONFIRMED（讀程式） | Spec 077 的效能量測項；先量再改 |
| N7 | 每個開過的專案都把同一個機器層 `rule_id` 與同一個 `pattern_salted_sha256` 寫進自己的鏈，兩個客戶的 bundle 因此可以連回同一台機器。規格要求寫這一列，沒有談可連結性 | CONFIRMED | **要擁有者決定**（§4） |
| N8 | `tasks.md` 把 T039 標成 `[x]`，但它指名的 `test/delivery/rule-text-not-delivered.test.ts` 不存在；涵蓋搬到兩個 no-withheld property 檔，而它們的出口清單沒有 `/api/config` | CONFIRMED | 3.1 的新測試補上了 `/api/config`；T039 的檔名在 tasks.md 更正 |
| N9 | 指令樣式規則用 `path.posix.matchesGlob`，預設不比對點開頭的檔名：`*exploit*` 比不到 `./exploit.sh`。這類規則只能手寫進設定檔，影響小 | CONFIRMED | Spec 077 T033 的修訂註記 |

### 3.3 出口清單

審查逐一列出的出口（R＝套用排除規則，M＝套用遮蔽引擎）：

| 出口 | R | M |
|---|---|---|
| `GET /api/events`、`/api/events/search` | 有 | 有 |
| `GET /api/export/har` | 有 | 有，並留封存紀錄 |
| `GET /api/http-body/<sha>` | 有 | 文字參照有；終端機的原始輸出自 `86ae30a1` 起有；HTTP 的二進位 body 沒有（見 3.1） |
| `POST /api/terminal/replay` | 有 | 有 |
| `POST /api/export/bundle`、計畫中的 bundle 匯出 | 有 | **沒有**：裁定 43 把 bundle 的遮蔽排在 Phase 3 之後 |
| `GET /api/config` | 不適用 | 自 `86ae30a1` 起不含排除規則 |
| 計畫中的 json、ndjson、timeline、HAR 匯出 | 有 | 有 |
| `/api/scope`、`/api/status`、`/api/capture`、`/api/count`、`/api/chain` 等 | 沒有事件內容 | — |
| CLI | 走上面的 API 路由 | — |
| IPC 的 `events:*`、`content:*`、複製 JSON | 操作者自己的畫面，不算交付 | — |

查過、沒有問題的部分：無效或未知的規則、未知的 `mode`／`kind`、讀不到的機器層檔案、壞掉的 denylist 樣式、sidecar 雜湊不符，全部是丟出錯誤並拒絕，不是放行。`system:delivery_rule` 上鏈、外部來源寫不進去、不受暫停影響，稽核資料裡沒有鹽與樣式。沒有改寫既有的上鏈列。上游代理不記對端位址。沒有元件宣告在另一個元件裡。沒有新增 `it.fails` 或 `skip`。

沒有涵蓋：`cli/redlog-cli.js` 與兩個驗證器；舊版 mitmproxy 上 `_http_destination` 會不會丟例外；AI 列有沒有 `data.cwd`（路徑規則要用）；匯出視窗與設定頁的文案對照 UIUX 標準。

## 4. 審查留給擁有者的三題

每一題各自成立。

1. **N2「以後一律交付」與明確排除誰優先**：對 `client.com` 的範圍外 DNS 問題組回答「交付，以後一律」之後，明確排除的 `admin.client.com` 也被交付。要不要讓明確排除永遠優先，或在回答時列出會被蓋過的排除項目。
2. **N3 機器層規則回填時遇到範圍內的列**：直接扣下（D31 的讀法），還是轉成詢問（R25／FR-004 (3b) 的讀法）。
3. **N7 機器層規則的可連結性**：同一台機器開過的每個專案，鏈上都有同一個 `rule_id` 與同一個加鹽雜湊。要不要每個專案各用一個鹽。

## 5. 合併後的狀態

- #1063 合併時，草稿 #1058、#1060、#1061、#1062 關閉，分支刪除；原 commit 在各 PR 頁面上仍可讀。
- 規格裡加了註記的任務：074 T028、T056；077 T033、T039、T060、T062。
- 沒有做的驗證：Electron 實際視窗、三平台打包後的 query worker、任何效能量測。

