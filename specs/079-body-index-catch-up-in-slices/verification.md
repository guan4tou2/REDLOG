# Verification: 保存內容索引以有界切片追趕，搜尋頁說明進度

狀態為 Implemented，不是 Verified：issue #881 的驗收要在原本的 Windows 11 機器、以原專案副本重量，本機做不到（見「未執行」）。

## RED

先寫測試，再實作。兩輪都由實作者（Codex，`gpt-6.2-sol`）在實作前執行並回報，訊息如下。

- `test/http-body-index-catch-up.test.ts`（第一輪）：9 項中 8 項失敗，`TypeError: idx.startHttpBodyIndexCatchUp is not a function`；「沒有驅動時一次搜尋做完」通過，因為那是既有行為。
- `test/http-body-index-lifecycle.test.ts`：種子 1–3 全部失敗，`TypeError: idx._syncSlice is not a function`。
- 審查修正（第二輪）：`httpBodyIndexProgress` 在第一片之前回 40（應為 0）、走完後多一筆新列時回 1（應為 0）；`latestSnapshots` 的計畫是 `SEARCH events USING INDEX idx_events_type (agent_type=? AND rowid<?)`；收緊豁免後，走訪盡頭的清理被檢出為 `SCAN body_event_refs`。4 項失敗。
- `test/search-coverage-behind.test.tsx`：8 項中 7 項失敗（兩個語系與 Activity 都沒有進度列、hook 不輪詢）；既有 coverage 列的 snapshot 通過。
- `test/api-stalled-loop-delivery.test.ts` 是特徵化測試（記錄今天的行為，沒有對應的修正），不適用 RED。
- 審查後的修正（第三輪）：計畫測試在舊的取列語句上找不到 `SEARCH events USING INTEGER PRIMARY KEY (rowid=?)`；「停在被取代的 transcript 前綴」的測試在關掉批次迴圈時得到「已追上」（應為未追上）。四條未被守住的路徑各以暫時拿掉該行確認新測試會紅：拿掉盡頭的清理 → `ghost` 參照留下；拿掉 `restart = true; continue` → 只讀 0 列（應從零重走 40 列）；拿掉 catch 裡的 `behind = false` → 進度仍回 `{rows: 39, total: 40}`；拿掉逐片的範圍清理 → 已走過的 `response-23` 留在索引中，差分測試的種子 1–5 也分別在第 46、51、25、27、41 步變紅。四次還原後 `src/core/http-body-index.ts` 的 diff 與雜湊相同（實作者回報；我另以 grep 確認四行都在）。
- `test/api-server.test.ts` 的新案例（API 回 `behind`）：實作者的 sandbox 不能綁連接埠，RED 未執行；GREEN 由我在 sandbox 外執行。

## GREEN

2026-11-30，macOS（darwin），Node 24.12.0，sandbox 外執行，`--maxWorkers=2`，一次一個 vitest。

- `npm run typecheck`、`npm run verify:specs`、`npm run verify:architecture`（481 個來源檔、333 個模組狀態宣告、136 個 project-legacy）、`npm run verify:i18n` 通過。
- 一次執行 182 個檔（body 索引、搜尋與 API 的 32 個、掃描整棵樹的測試、`test/kinds/`、`test/extensions/`、`test/alert/`、`test/db/`、所有渲染 `SearchPanel`／`ActivityResults` 的檔），審查修正之後：176 個通過、5 個跳過、1 個失敗；2,307 項通過、140 項既有的 `it.fails`、29 項跳過、9 項失敗。
  - 跳過：本機沒有 `out/main/index.js` 與 renderer 建置產物（`built-main`、`built-renderer`）、沒有 `pwsh`。
  - 失敗的 9 項都在 `test/shared-filter-views.test.tsx` 的 HTTP History 案例，`TypeError: Cannot read properties of null (reading 'useReducer')`：這個 worktree 位於主 checkout 之下，`@tanstack/react-virtual` 解析到 `../../../node_modules/react`，與 worktree 自己的 `react-dom` 是兩份 React。上一個 commit（尚無任何 renderer 變更）同樣失敗；本分支沒有動 `HttpHistoryPanel` 或它匯入的檔。由 CI 判定。
- `REDLOG_LIFECYCLE_SEED=4-12`：9 個種子通過（實作者執行；我重跑的是預設的 1–3）。`REDLOG_DIFFERENTIAL_SEED=6-30`：25 個種子通過（我執行）；預設的 1–5 在上面那一次執行內。
- 完整的 `npm test` 未在本機執行；e2e 與 app 未在本機啟動。三個平台的單元測試與 e2e 由 CI 執行。

### 工作量（`PRINT_WORK=1 test/query-work-counts.test.ts`）

欄位：`[語句, 回傳列, UDF, JSON.parse, lstat, open, 掃描型語句]`。前六欄只有冷的文字搜尋變動，1 萬列與 10 萬列的差值相同。第七欄在每一個會同步的讀取（冷、暖的文字搜尋與兩個跨 exchange 的讀取）都少 2：每層的取列語句現在帶 `LIMIT`，計數器不把帶 `LIMIT` 的語句算作掃描型——變的是分類，不是工作（沒有預算時那個 `LIMIT` 是 -1，索引照樣整個掃過）。只算 coverage、只有條件、Activity 兩頁逐位元不變。

| | 之前 | 之後 |
|---|---|---|
| 1 萬列 | 1042, 479, 0, 231, 1003, 200, 18 | 1050, 482, 0, 231, 1003, 200, 18 |
| 10 萬列 | 10042, 4408, 0, 2103, 10003, 2000, 18 | 10050, 4411, 0, 2103, 10003, 2000, 18 |

- 語句 +8：零水位的寫入、`walk` 列的寫入與刪除（3），歸零後重算 `sourceState` 的兩層計數與 logged 尾列的 id（3），該片範圍清理的選取與刪除（2）。盡頭清理的兩句取代原本全表清理的兩句。
- 回傳列 +3：重算 `sourceState` 的三列。
- 掃描型語句：重算的兩個計數 +2，兩層的取列語句因帶 `LIMIT` 不再計入 −2，淨值不變。暖搜尋 18 → 16、跨 exchange 的兩個讀取 18 → 16 與 9 → 7，都是後者。
- `JSON.parse`、lstat、open 不變：每個來源列與每個檔案仍只讀一次。

### 本機時間（不是 gate）

負載約 4.5–5，臨時腳本量測，未留在 repo：

| 情況 | 結果 |
|---|---|
| 一個 10 MiB 純文字本體，一次連結 | 0.24 s |
| 一個 10 MiB 全含 `\uXXXX` 的本體，一次連結 | 0.42–0.46 s |
| 2,000 個 37 KB 本體（74 MB），一次走完（改動前） | 2.1 s |
| 3,183 個 36.7 KB 本體（117 MB，三分之一含跳脫），切片重建 | 63 片、合計 4.2 s、最長 86 ms、中位數 65 ms（審查修正前：67 片、4.6 s、最長 89 ms） |
| 4.8 萬列內容列、24 萬列總數，本體檔不存在：取列語句到第一列 | 審查修正前 157–182 ms；之後 3.8 ms |
| 同上，整趟走訪（真的 driver、真時鐘） | 62 片、合計 3.3 s、最長 57 ms、中位數 53 ms。修正前每片只前進 1 列，審查推估整趟約 50 分鐘（未跑完） |
| 同上，prune 之後的第一次搜尋 | 107 ms，`behind` 為 46,586／48,000（100 ms 內重走約 1,400 列） |

### 獨立審查（2026-11-30）

推送後由另一個唯讀的審查代理對 `sync()` 做對抗式檢查。它確認了一個嚴重問題（每片排序整個尾端，見上表）、一個靜默回不完整答案的讀取端（`GET /api/events/search`）、四條拿掉後測試仍綠的路徑；三項都已修正。它打不破的：切片與一次走完的等價、水位不超前於索引、追趕中搜尋不回錯誤命中、`behind` 的真偽、driver 不會同時跑兩條鏈、rollback（最後一項只靠讀碼：沒有測試覆蓋「切片走訪中途 `SQLITE_FULL`」）。它指出、未在本規格處理的設計後果列在 spec 的「已知限制」。

**第二次審查（2026-11-30）**。在這台 Mac 上用實際的追趕驅動與時鐘量測。一般內容列指向不存在的本體檔，連結成本最低。只處理一列的切片中位數用來估計首列前的成本。修正後，背景的 50 ms 預算從首列起算，每批最多取 4,096 個 rowid。40 萬列的單列切片中位數由 43.5 ms 到 44.2 ms，相差 0.7 ms，批次上限保留 4,096。這是兩次執行的比較，差值也包含執行間的波動。回歸測試以假時鐘模擬取首列前的耗時，舊版只處理 1 列，修正後處理 5 列。issue #881 的 Windows 機器與原專案這次未量測。

| 一般內容列 | Transcript 快照列 | 單列切片中位數，前 → 後（ms） | 修正前每片列數 | 修正後每片列數 | 修正後每片耗時（ms） |
|---:|---:|---:|---:|---:|---:|
| 50,000 | 0 | 6.1 → 7.2 | 約 1,025 | 1,472–1,608 | 57–68 |
| 200,000 | 0 | 21.8 → 27.2 | 約 500 | 1,183–1,562 | 74–90 |
| 400,000 | 0 | 43.5 → 44.2 | 約 130（首片 1，耗時 67 ms） | 1,461–1,608 | 94–119 |
| 600,000 | 0 | 未量測 → 67.9 | 未量測 | 1,320–1,577 | 115–153 |
| 20,000 | 20,000 | 30.7 → 32.1 | 未量測 | 1,275–1,491 | 84–92 |
| 20,000 | 60,000 | 未量測 → 92.5 | 未量測 | 1,293–1,608 | 143–167 |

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

切片縮短索引重建造成的單次停頓。等待時間仍受取到首列的成本與單一參照的大小影響；上述送出與重放路徑沿用既有行為。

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
