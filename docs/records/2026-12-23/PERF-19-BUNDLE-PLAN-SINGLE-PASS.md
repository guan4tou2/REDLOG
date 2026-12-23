# #19 兩項：bundle 匯出的附件走訪，與 Timeline 每頁一次的交付狀態查詢

> **狀態**：record — 同一台筆電、同一份專案、改前改後各量一次，數字只屬於這台機器、這個時間點  
> **範圍**：[#19](https://github.com/guan4tou2/REDLOG/issues/19)。§1～§4 的起點是 [PERF-660-PLAN-SINGLE-PASS](../2026-11-13/PERF-660-PLAN-SINGLE-PASS.md) §2 留下的第一項：bundle 仍會重讀選中的事件。§5 是量測途中才發現的另一件事。  
> **基準**：`main@ac120d9`；改後是分支 `perf/export-preview-single-pass`。

## 1. 改了什麼

bundle 的預覽（`buildExportPlan`）在選出事件之後，還要列出附件並算四個附件數字。兩件事原本各自對「選中的事件」再走幾遍，而這個可迭代物件每走一次就把整個專案重讀一次：

- `listExportAttachments` 六遍（截圖、cast 與終端機的對應、cast 的歸屬、被引用的 cast、HTTP body、artifact）。
- `countExportAttachments` 兩遍。
- `validateExportSources`（寫出前的重驗）把上面兩者原樣再做一次。

現在兩者都是逐筆餵入的 fold：`attachmentListingFold`（`src/core/export-attachments.ts`）與 `attachmentCountsFold`（`src/core/export-plan.ts`），掛在選取迴圈裡吃已核可的事件，結束時才解 cast 與終端機的對應。舊的兩個函式不再有正式程式的呼叫者，移到 `test/helpers/export-attachment-folds.ts`，既有測試照舊經由它們驗證清單與計數。

資料庫走訪次數（`test/export-plan-single-pass.test.ts`，每次走訪以一次無 cursor 的 `queryEventsPage` 開始）：

| | 改前 | 改後 |
|---|---:|---:|
| 整個專案的 bundle 預覽 | 12 | 4（與 NDJSON 相同） |
| 限定一個 session 的 bundle 預覽 | 19 | 6（比同範圍的 JSON 多 2：歸屬 cast 用的快照、被擋下的附件） |
| 寫出前的重驗（扣掉 loot） | 11 | 3 |

三個數字在改前的程式碼上都會讓對應的測試失敗。

沒有丟棄、抽樣或截斷任何東西。

## 2. 沒有改的

- 限定範圍（Activity／session／selection／時間範圍）的 bundle 仍要另外讀一次整個快照：cast 屬於哪個終端機，要看範圍以外的事件。
- 被擋下的附件（`withheldAttachments`）仍是自己的一遍。
- 寫出（execute）本身、檔案複製、雜湊，都沒有動。
- 事件格式（JSON／NDJSON／timeline／HAR）的預覽在 #660 已是單遍，這次沒有動。

## 3. 輸出沒有變

- `test/export-plan-golden.test.ts`／`test/fixtures/export-plan-golden.json` 沒有改，27 例通過：`bundle-all`、`bundle-masked`、`bundle-exclude`、`bundle-range`、`bundle-session` 的附件清單雜湊、`attachmentDigest` 與 `counts` 與改前相同。
- 198k 專案上，改前改後的 `selectedEvidenceDigest`（`fc994c0e…`）與 `attachmentDigest` 相同（§4）。這份專案的附件清單是空的，所以後者只證明「都是空的」。
- 獨立對抗審查（`reviewer`，只讀程式、沒有執行）逐項比對 cast 來源、cast 歸屬的鍵與內容、被引用的 cast、計數與重驗的控制流程，沒有找到會讓輸出不同的輸入。它指出一個只在壞資料上出現的差異：某列的 `castSegments` 含 `null` 時兩版都會丟例外，但整個專案的 bundle 在重驗時現在會早於「交付規則已變」的拒絕丟出。
- golden 的 fixture 沒有 `castSegments`、沒有 basename 是空字串的 `io.ref`、沒有空的終端機 id；這三種情況的相等只有審查的推論，沒有測試固定。

## 4. 量測

- **機器**：#19 與 #660 的同一台筆電（i7-1265U、Windows 11 build 26300、Node 22.23.1、接著電源、Defender 即時保護開啟）。量測時這台機器上還有別的工作在跑，使用者也在操作，絕對值只供參考。
- **專案**：`measure-app.mjs create` 建立、`seed-project.ts … 18000` 植入，198,360 列（chained 90,366、logged 108,000），`timeline.db` 約 603 MB。**磁碟上沒有截圖、cast 或 body 檔**，附件數是 0。
- **每個數字只量一次**（規劃器的 bundle 量了兩到三次，列在表內）。

### 4.1 App 內端到端（`measure-app.mjs export … bundle`，production-like 環境）

| | 改前（`main@ac120d9` 的 `out/`） | 改後 |
|---|---:|---:|
| 預覽（resolve） | 63.0 s | 17.2 s |
| 寫出（execute，含重驗） | 128.1 s | 30.7 s |
| 主程序 event loop 最長停頓 | 55 ms | 25 ms |
| 停頓超過 100 ms 的次數 | 0 | 0 |
| 視窗畫格最長間隔 | 18.5 ms | 19.6 ms |
| 主程序 working set 峰值 | 2,323 MiB | 898 MiB |
| 產物 | 0.5 MiB | 0.5 MiB |

兩次的 `included` 是 369 與 373、`examined` 是 198,369 與 198,373：每次開啟專案都會多寫幾筆系統事件，所以不是同一份位元組，差 4 列。

### 4.2 只量規劃器（`bench-export-plan.ts`，無 Electron，專案副本）

| | 改前 | 改後 |
|---|---:|---:|
| bundle 預覽 | 65.3 s、68.6 s、67.8 s | 20.3 s、18.4 s |
| NDJSON 預覽 | 17.6 s | 18.9 s |

每次的 `included` 366、`examined` 198,366、`unanswered` 198,000。單純分頁讀完整個專案一遍是 388 頁、5.1 s。

## 5. Timeline 每顯示一頁，主程序停約 1.2 秒

### 5.1 怎麼看到的

`measure-app.mjs project` 在改後的 build 上跑第一輪，透過 bridge 的每一個呼叫都有約 0.8 s 的底價：`queryPage first 200` 788 ms、`distinctAgentTypes` 805 ms。同樣的呼叫不經過 App 直接量（`bench-first-page.ts`）是 3 ms 與 5 ms。差的那 0.8 s 不是查詢本身，是在等主程序。

把主程序剖面加到這一段（`main-bridge.cpuprofile`）：16.9 s 裡有 12.65 s 在 `delivery:activitySelection` → `activitySelectionStatus` → `deliveryClosure` → `rowsOfOperations` 的讀取。Timeline 每顯示一頁就問一次「這些列哪些被排除在交付之外」（`useDeliveryExclusions`），這個問題在主程序上同步回答，其他請求排在它後面。

### 5.2 原因

`src/core/delivery/load.ts` 的 `closureLookup` 用四道以操作 id 為鍵的查詢，並照抄各自部分索引的 WHERE 條件。照抄只讓索引**可用**，不保證規劃器**選它**：旁邊還有一個 `rowid <= ?`，規劃器改走 `agent_type` 的索引，對該類型的每一列算一次 `json_extract`。

`bench-delivery-status.ts`（無 Electron，專案副本，Timeline 第一頁的 200 列）：

| 查詢 | 改前的計畫 | 改前 | 改後 |
|---|---|---:|---:|
| HTTP flow（`events_logged`，108,000 列 scanner） | `idx_events_logged_agent_subtype_ts` | 886 ms | 1 ms |
| 指令（`events`，shell 列） | `idx_events_type` | 329 ms | 0 ms |
| 整個 `activitySelectionStatus` | | 1,199、1,242、1,138 ms | 26、10、11 ms |

改法是在四道查詢上寫 `INDEXED BY`（`idx_events_shell_command`、`idx_events_logged_http_flow`、`idx_events_logged_stream_flows`、`idx_events_tool_use`），與 `src/core/db/stored-links.ts` 既有的做法相同。每道查詢改前改後回傳的列數相同（92、108、108、34、36）。`test/delivery/closure-load.test.ts` 新增一例檢查四道查詢的計畫與回傳列數；它在改前的程式碼上失敗。

沒有改的三道（`events_logged` 的 shell 與 agent、`events` 的 scanner）本來就沒有對應的索引，`load.ts` 的註解寫明是刻意的；這份專案上它們是 0 ms，因為那一層沒有那種列。

### 5.3 App 內（`measure-app.mjs project`，同一個專案）

| | 修正前（2 輪） | 修正後（3 輪） |
|---|---:|---:|
| 點擊專案 → `view-root` | 0.86、0.84 s | 0.88、0.81、0.83 s |
| 點 Timeline → 第一批點 | 11.4、11.1 s | 1.23、1.23、1.19 s |
| 點 Timeline → range status | 12.2、14.2 s | 1.30、1.30、1.25 s |
| `queryPage first 200` | 788、874 ms | 16、10、12 ms |
| `count all` | 1,193、1,311 ms | 484、479、582 ms |
| `aggregateTargets` | 1,822、1,884 ms | 546、571、608 ms |
| `distinctHosts` | 1,374、1,444 ms | 600、592、636 ms |
| 文字查詢（「ffuf」，50 列） | 1,591、1,688 ms | 905、917、994 ms |
| 搜尋頁輸入 → 結果 | 2.78、2.77 s | 2.77、2.76、3.00 s |
| 捲動 120 步 frame p50 | 16.7、16.7 ms | 16.6、16.7、16.6 ms |
| 捲動 frame p95 | 17.3、18.9 ms | 35.5、118.7、106.2 ms |
| 捲動 long task | 3 個（163、182 ms） | 6、7、7 個（734、901、716 ms） |
| 捲動當下已載入的事件 | 29,000 | 57,000、55,000、55,000 |
| 整輪量測 | 97、107 s | 41 s（另兩輪未計時） |

**捲動的 p95 在修正後比較高，這不是修正讓捲動變慢。** 修正前主程序被佔住，Timeline 的後續分頁到得很慢（捲動時只載入 29,000 筆），renderer 沒有東西要畫，畫格自然平順；修正後分頁照常到達，renderer 邊捲邊畫。修正後的 106～119 ms 與 2026-11 紀錄（[PERF-660-WINDOWS-198K](../2026-11-13/PERF-660-WINDOWS-198K.md) §2：112～192 ms）在同一個範圍，所以 #19 的「捲動 p95」仍然沒有改善，是 renderer 端的工作。

2026-11 的紀錄在「Timeline 首批點 → range status」量到 3.3～5.1 s。這個查詢屬於 Spec 077，而 Spec 077 是 2026-12 的工作（`test/kinds/kind-literal-ratchet.test.ts` 記 T011 在 2026-12-04），所以當時還沒有它；修正前的 11～14 s 應該是之後才出現的。沒有拿中間的版本來量，所以「哪一個變更帶進來」沒有確認。

## 6. 這次才看到的另外兩件事

1. **植入的專案，預設匯出只選到三百多列。** 198,000 列是「未回答」（Spec 077 的交付規則：沒有人為它們做過決定），預設不交付。所以 2026-11 的紀錄（[PERF-660-WINDOWS-198K](../2026-11-13/PERF-660-WINDOWS-198K.md) §3：bundle 198,429 列、559 s、283 MiB）用預設請求已經無法重現，上表的「寫出」幾乎只是重驗與幾百列的輸出。要重測「寫出 20 萬列」得先讓植入的資料帶上交付決定，這次沒有做。
2. **`measure-app.mjs` 量完會卡住。** 腳本用 production-like 環境，結束時 `app.close()` 會碰到「Quit RedLog?」（#346 的離開確認），沒有人回答就一直等，下一次對同一個 home 啟動會失敗。這次第一輪就是這樣停了約 15 分鐘。腳本現在在量完之後自己回答「Stop and quit」，App 仍走平常的離開流程。

## 7. 沒量到的

- **帶附件的 bundle**。這份專案沒有任何附件檔，檔案複製、雜湊與附件清單的檔案系統檢查都沒有量到。
- **寫出 20 萬列的 bundle**，原因見 §5 第 1 點。因此 #19／#23 留著的「bundle 匯出時主程序停頓 51 s 與 0.37 s」仍然沒有結論：這次兩輪的最長停頓是 55 ms 與 25 ms，但寫出的只有三百多列，不是同一件事。
- 匯出途中取消、匯出途中切換專案。
- 獨立驗證器（`tools/redlog-verify.py`）沒有跑。
- 冷快取的專案開啟：這幾輪都是暖的，「點擊專案 → `view-root`」0.8 s 不能和 2026-11 的 27 s 或 3～4 s 比。
- 交付狀態查詢在**真實專案**上的成本。植入的資料裡 scanner 全在 logged、shell 全在 chained，比例是固定的；真實專案的比例不同，修正前的秒數也會不同。
- `measure-app.mjs` 的 IPC 計時（`openIpc`、`timelineIpc` 等）這幾輪都是空的：腳本靠 `ipcMain._invokeHandlers` 包住每個 handler，在 Electron 45.8.2 上沒有包到。沒有修。
- macOS 與 Linux。
