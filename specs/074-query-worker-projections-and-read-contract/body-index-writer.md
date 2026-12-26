# 設計備忘：`http-body-index.db` 的寫入者（T045，C3.1 第 1 項）

2026-12-26。這份備忘只回答一個問題：開專案時的 catch-up 若搬進 worker，body index 的 IMMEDIATE transaction 由誰持有。結尾提出一個建議；寫程式之前由擁有者決定。

## 今天的狀況（依 `origin/main` 2e5910f0 的程式碼）

- **寫入者全部在主行程**，共用一條連線（`getIndex()`，`timeout: 1000`）：
  - `sync()` 的 IMMEDIATE transaction：背景 catch-up（每片的列預算 30 ms，#389）和搜尋呼叫內的 inline sync（預算 100 ms）都走這裡。
  - ingest commit 之後的 `linkHttpBodyEvent`（`ingest.ts:462`，只處理 scanner 列）。
  - retention 的 `pruneHttpBodyIndex` 與 `pruneSavedFileIndex`。
  - `getIndex()` 的註解寫「Only main's own connection writes the index」。
- **heavy worker 只讀取，但連線可寫。** #366 之後，搜尋在 heavy worker 執行：
  - worker 的 `timeline.db` 連線是唯讀的，所以 `searchHttpBodyTermIds` 跳過 `sync()`，改從 TEMP 表讀水位以上的列（`readPlan`）。
  - 但 worker 仍以 `getIndex()` 開啟 index。這是可寫連線，`user_version` 不符時，`initializeIndex` 會寫入 schema。
  - 所以今天在升級的那一刻，可能已經有兩個寫入者。這是讀程式碼得出的結論，沒有測試覆蓋。
- **量測（#389，約 20 萬列合成專案，macOS）**：catch-up 每片中位數 38–39 ms，最長 51–54 ms（第一片）。整個 catch-up 約 3.2–3.4 s，期間主行程大約 60% 的時間在做切片。
- **規格已有方向**：FR-040 與 FR-092 規定三個衍生檔都只由 `heavy` 寫入。主行程改送 `derived-op` 訊息（plan.md 的 `{ t: 'derived-op'; op: 'link-body' | 'prune-body' | 'prune-saved' | … }`）。T045 就是這件事。

## 三個選項

### A. 寫入者留在主行程（現狀）

- **IMMEDIATE**：只有一條寫入連線。catch-up、inline sync 與 ingest link 在同一條 JS 執行緒上自然排隊，不會互相等鎖。
- **busy_timeout**：1000 ms 的設定只在別的連線持有寫鎖時才生效，今天實際上沒有人持有。
- **與 live ingest 的順序**：link 在 commit 之後同步執行。下一次搜尋看得到 link 的結果，或從 TEMP 讀到水位以上的列。
- **worker 當掉**：與 index 寫入無關。
- **代價**：
  - 主行程忙碌的總時間與專案大小成正比。
  - 一片約 40–55 ms，期間 IPC、API 與畫面的回應都排在切片後面。
  - 第一片仍超過 50 ms。

### B. heavy worker 是唯一寫入者（FR-040）

- **IMMEDIATE**：只有 heavy worker 的連線寫入。catch-up、inline sync、link 與 prune 都在這條執行緒上，按 heavy lane 的佇列順序執行。主行程只留唯讀連線，或完全不開 index。
- **busy_timeout**：
  - 只有一個寫入者，所以寫入者之間沒有等待。
  - WAL 模式下，讀取者不等寫入者。
  - 主行程若保留唯讀連線（給 `httpBodyIndexProgress`、`bodySearchCoverage` 與 retention 的 `eventIdsReferencingBody` 用），busy timeout 應設很短（例如 50 ms）。這樣卡住的 worker 不會讓主行程停頓 1 秒。也可以把這三個讀取一起搬進 worker。
- **與 live ingest 的順序**：
  - main 在 commit 之後送出 `link-body`；retention 刪檔之後送出 `prune-body` 與 `prune-saved`。
  - heavy lane 是 FIFO，所以同一個 body 的 link 與 prune 依 main 送出的順序執行。排在後面的搜尋也看得到前面的 link。
  - 正確性不依賴 link 的時機：水位以上尚未 link 的列，搜尋本來就從來源列讀取（`readPlan`）。link 只是讓 `eventIdsReferencingBody` 與搜尋少做事。
- **背壓**：
  - heavy 佇列上限是 16（FR-006），而 `derived-op` 不可以被 `busy` 拒絕或被 superseded。
  - 做法：link 與 prune 在 main 端合併成批，每批一則訊息，用一條不被取代、不計入上限的佇列送出。
  - 訊息若因 worker 重啟而丟失，就標記「下次 sync 需 recheck」。index 可以重建，丟失的 link 只會讓下一次 sync 多做一些事。
- **catch-up 仍要切片**：切片不再是為了主行程，而是為了 heavy lane 上的搜尋。一片持有寫鎖時，後面的搜尋要等它做完。片長可以放寬到 50–100 ms，以搜尋延遲為準。
- **worker 在一片中途當掉**：
  - IMMEDIATE transaction 沒有 commit，WAL 中未 commit 的 frame 讀取者看不到，下一次開啟就會丟棄。
  - 水位與它擔保的列在同一個 transaction 裡，一起回滾。重啟後的 worker 從上一個水位繼續。
  - 鎖的釋放：worker 被 `terminate()` 或丟出例外結束時，better-sqlite3 在 environment cleanup hook（`src/better_sqlite3.cpp:57`）關閉該執行緒開的資料庫，SQLite 隨之釋放鎖。這一點讀了原始碼，沒有實測。
  - 同一行程內的連線共用 SQLite 的 inode 鎖記錄，留下的鎖會擋住重啟後的連線，所以必須有一個測試釘住：在一片中途 terminate worker，新的連線能立刻 `BEGIN IMMEDIATE`。
  - 整個行程崩潰時，作業系統釋放檔案鎖，結果同上。
  - 重啟次數已有上限（5 分鐘內 5 次，之後 `service-unavailable`）。超過上限時，index 停在上一個水位，搜尋改從 TEMP 讀取（FR-038 的 `behind`）。
- **代價**：
  - 一次要搬五個寫入點：catch-up、inline sync、link、兩個 prune。
  - 加上 `derived-op` 的傳送與合併、`test/derived-single-writer.test.ts` 的模組圖掃描，以及上面的 terminate 測試。
  - 不能分兩次搬，分開就會變成 C。

### C. catch-up 在 worker，其餘寫入留在主行程

- **IMMEDIATE**：兩個寫入者搶同一把鎖。
- **busy_timeout**：main 的連線 `timeout: 1000`。worker 一片持有寫鎖時，ingest 的 `linkHttpBodyEvent` 與搜尋前的 inline sync 會在主行程上同步等鎖，最多 1 秒。這比今天的 40–55 ms 還糟。把 timeout 調短也沒用，只是把等待換成 `SQLITE_BUSY`，ingest link 失敗得更頻繁。
- **與 live ingest 的順序**：link 與 catch-up 交錯寫入，正確性仍靠水位，但沒有 FIFO 可以推理。
- **worker 當掉**：與 B 相同，但留下的鎖擋住的是主行程。
- **結論**：不採用。

## 建議

採用 B，作為 T045 的一個完整變更。heavy worker 是 `http-body-index.db` 唯一的寫入者；catch-up、inline sync、link 與 prune 都在 heavy lane 上，主行程只送 `derived-op`。在這個變更落地之前維持 A（#389 的 30 ms 切片），不做 C。

B 開工前要先有的三個測試（RED）：

1. `test/derived-single-writer.test.ts`：只有 worker 的模組圖會以可寫方式開啟 `http-body-index.db`。今天它會失敗：main 與 worker 都經由 `getIndex()`。
2. 在一片 catch-up 中途 terminate heavy worker：新的連線能立刻 `BEGIN IMMEDIATE`；水位等於上一片 commit 的值；重啟後走完的結果與一次走完相同。
3. 大量 ingest 時：`link-body` 不因 heavy 佇列滿而遺失或被取代；若遺失（worker 重啟），下一次 sync 補齊。
