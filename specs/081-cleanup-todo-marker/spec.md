# Feature Specification: 事後清理待辦是標記的一種類型

**Feature Branch**: `docs/spec-cleanup-marker`
**Created**: 2026-12-25
**Status**: Draft
**Input**：擁有者 2026-12-25 的裁定（[當日紀錄](../../docs/records/2026-12-25/DECISIONS.md) §4 第 4 點與「擁有者確認」第 2 點，隨 PR #304 合併）；UI v2 改版規格 §13.7（`docs/records/2026-12-25/UI-V2-REDESIGN-SPEC.md`，同在 PR #304）。本規格是 C3.4 PR 2 的前置條件。

> 本檔只寫可觀察的行為與對外契約。實作安排在 [plan.md](plan.md)。

## 問題

測試結束前，操作者要清掉自己留下的東西：上傳的 webshell、建立的帳號、改過的設定。今天只能寫成一般標記，混在其他標記裡，交付時也沒有一份清單給客戶。

## 決策與範圍

### 擁有者決定的（2026-12-25 §4）

1. 事後清理待辦在 UI v2 裡，是 `m` 快速標記表單的一種類型。
2. 它沿用既有的 `marker` 種類，加上 `data.category: "cleanup"`，不改動任何既有種類。
3. 它和其他標記一樣在雜湊鏈上。
4. Markdown 匯出列出清理清單。
5. 唯讀專案（封存專案與匯入紀錄包）不寫入任何東西。

### 本規格自行決定的

| # | 決定 | 理由 |
|---|---|---|
| D1 | `category` 只有一個合法值 `"cleanup"`。沒有這個欄位就是一般標記 | 最小的表示；既有的標記列一個位元組都不變 |
| D2 | 只有 app 行程內的 `marker:create` 能寫 `category`。`POST /api/marker` 照舊拒絕它；`POST /api/events`、agent-tools 與交接目錄（spool）寫入帶 `category` 的 `marker` 列時也拒絕 | 清理清單會交給客戶。只讓操作者在 app 介面寫入，外部程序不能往清單塞項目 |
| D3 | 讀取端只把核心蓋章為 `in-process` 的列（`_ingest.producer`）當成事後清理待辦。其他來源的列即使帶 `category`，也當成一般標記 | D2 之前寫入的列、匯入的資料庫或手動改過的列，不能因為帶了欄位就進清單 |
| D4 | 類型不能修訂。`marker:amended` 照舊只改 `title` 與 `notes`（`AMENDABLE_FIELDS`）；帶 `category` 的修訂被拒絕（`invalid-changes`） | 修訂是對同一個標記的更正；改類型等於另一個標記，另寫一筆 |
| D5 | 清理清單由匯出路徑寫出，經過同一個計畫、預覽、`deliver()` 遮蔽與扣下、摘要檢查與檔案 seal。它是 `markdown` 格式（PR #317 新增）的新子集 `subset.kind: 'cleanup'` | 不另開一條繞過交付規則的出口；PR #317 已經有 Markdown 的寫入者與跳脫規則 |
| D6 | 與既有的 `cleanup:*` 種類（`cleanup:file_shred`、`cleanup:log_clear`、`cleanup:history_clear`、`cleanup:attr_hide`、`cleanup:timestomp`）無關，也不改它們 | 那些記錄已經做過的清理動作；本規格記錄還要做的事 |

### 不在本規格

- 「已完成」狀態。第一版只列項目；要記完成，操作者修訂備註。
- `m` 表單與 UI v2 的其他畫面細節（UI v2 改版規格 §13.6、§13.7）。
- 專案層級的完整 Markdown 報告。日後有這種匯出時，清理清單成為其中一段，規則與本規格相同。

## 使用者情境

### US1 記下一項事後清理待辦（P1）

操作者在 Feed 按 `m`，表單頂部選「事後清理待辦」，寫標題「刪除 /var/www/html/shell.php」與備註，按寫入。

1. **Given** 選了「事後清理待辦」，**When** 寫入，**Then** 資料庫多一列 `marker:` 種類的鏈上列，`data.category` 是 `"cleanup"`；雜湊鏈驗證通過。
2. **Given** 沒選類型，**When** 寫入，**Then** 這一列沒有 `category`，與今天的標記相同。
3. **Given** 封存專案或匯入的紀錄包，**Then** 「事後清理待辦」選項停用；主行程也拒絕寫入。

### US2 交付清理清單（P1）

1. **Given** 專案有 3 項事後清理待辦，**When** 操作者匯出清理清單，**Then** `.md` 檔有「事後清理待辦」一段，逐項列出時間（UTC）、目標、標題與備註，依時間排序。
2. **Given** 其中 1 項標為不交付，**Then** 清單只剩 2 項，結尾寫明扣下 1 筆與原因。
3. **Given** 一項的備註含遮蔽詞，**Then** 檔案裡是遮蔽後的文字。

## 需求

- **FR-001 資料契約**：`marker` 列的 `data` 新增選填欄位 `category`。唯一合法值是字串 `"cleanup"`。種類仍是 `marker:`（`subtype` 不變），種類登記表不新增項目。
- **FR-002 `marker:create`**：IPC 處理器重建資料時，允許的欄位從 `contentAnchor`、`title`、`notes`、`atTimestamp`、`url`、`_causes` 加上 `category`。`category` 不是 `"cleanup"` 時拒絕（`invalid-category`），不靜默丟棄。preload 的 `markers.create` 型別加上 `category?: 'cleanup'`。
- **FR-003 `POST /api/marker`**：允許的欄位照舊是 `title`、`notes`、`target_id`、`targetId`。帶 `category` 的請求以既有的未知欄位錯誤（400）拒絕。
- **FR-004 其他外部入口**：`POST /api/events`、agent-tools 與 spool 寫入的 `marker` 列，`data` 帶 `category` 時拒絕。API 以 400 回答並寫明欄位名稱；spool 檔照既有的拒絕路徑處理。
- **FR-005 雜湊鏈**：事後清理待辦是一般的鏈上列。`category` 是 `canonical(row, data)` 的一部分，被雜湊與簽章涵蓋。
- **FR-006 讀取**：讀取端以 `isCleanupTodo(row)` 判斷：`agentType` 為 `marker`、不是修訂（`subtype !== 'amended'`）、`data.category === "cleanup"`，且 `_ingest.producer` 為 `in-process`。其他情況都是一般標記。
- **FR-007 修訂**：`amendMarker` 的 `AMENDABLE_FIELDS` 不變。帶 `category` 的修訂以 `invalid-changes`（`unknown field(s): category`）拒絕。修訂後的標記類型不變。
- **FR-008 Markdown 清理清單**：`markdown` 格式接受 `subset.kind: 'cleanup'`。檔案內容：
  1. 標題列寫專案、計畫 id 與指紋。
  2. 「事後清理待辦」一段，每項一列：UTC 時間、事件 id、目標、標題、備註。標題與備註取修訂後的最新內容。
  3. 單行欄位與記錄的文字沿用 PR #317 的跳脫規則（去除控制字元、bidi 與零寬字元，行內程式碼的分隔符比內容長一個反引號）。
  4. 結尾寫交付的項數、扣下的項數與每種原因的筆數，以及交付紀錄。
  5. 清單為空時，段落寫「沒有事後清理待辦」，結尾照常。
- **FR-009 交付與遮蔽**：
  1. 清單只含 `deliver()` 交付的列。範圍、「不納入交付」、未回答的問題與已清除照常扣下。
  2. `title`、`notes`、`url` 是標記的遮蔽欄位（`MARKER_TEXT_FIELDS`），寫入時與交付時都遮蔽。`category` 是固定值，不遮蔽。
  3. 一項被扣下時，它的修訂也不出現。
  4. 選了操作者個資清洗時，整個檔案照 JSON 的做法清洗。
- **FR-010 其他格式**：Bundle、JSON、NDJSON 照原樣帶這些列，含 `category`。HAR 與 Timeline 格式不變。
- **FR-011 唯讀**：封存專案與匯入紀錄包裡，`marker:create` 照既有規則不寫入（`ingest` 的 `project-archived`）。介面停用「事後清理待辦」選項。清理清單的匯出照常可用，因為它不寫入任何列。
- **FR-012 verifier**：兩個 verifier（`src/core/bundle-verify.ts`、`tools/redlog-verify.py`）不讀標記的 `data` 欄位，所以不需要改。實作的 PR 要以測試確認：含事後清理待辦的 v5 bundle，兩個 verifier 都判定通過，判定與不含它時相同。
- **FR-013 既有資料**：既有專案、既有 bundle、釘住的向量（`test/fixtures/pre-key-history/`、`test/fixtures/pre-scope-basis/`、`golden-pre071`）一個位元組都不改，照舊驗證。

## 驗收

1. 從 app 寫入一項事後清理待辦，資料庫列的 `data.category` 是 `"cleanup"`，`_ingest.producer` 是 `in-process`，鏈驗證通過。
2. 不選類型寫入的標記沒有 `category`，`data` 與今天的寫法逐鍵相同。
3. `marker:create` 帶 `category: "other"`，回傳 `invalid-category`，沒有寫入。
4. `POST /api/marker` 帶 `category`，回 400，沒有寫入。
5. `POST /api/events` 寫一列帶 `category` 的 `marker`，回 400，沒有寫入。
6. 直接放進資料庫、`_ingest.producer` 不是 `in-process` 而帶 `category: "cleanup"` 的列，`isCleanupTodo` 回 false，不出現在清單。
7. 修訂帶 `category`，回 `invalid-changes`；修訂標題後，類型不變。
8. Markdown 清理清單：3 項時列出 3 項，依時間排序；1 項標為不交付後列出 2 項，結尾寫扣下 1 筆；遮蔽詞被替換；清單為空時寫「沒有事後清理待辦」。
9. 清理清單的探測向量（HTML、`javascript:` 連結、遠端圖片、假標題、反引號、bidi 與控制字元、零寬字元）與 PR #317 的結果相同：沒有一項以原樣出現。
10. 含事後清理待辦的 v5 bundle：TS 與 Python verifier 都 exit 0，報告與不含時的同一份專案相同（列數不同除外）。
11. 封存專案裡 `marker:create` 不寫入；清理清單的匯出成功。
12. FR-013 的釘住向量照舊驗證，fixture 不改。

## 已知限制

- 第一版沒有「已完成」狀態。
- 事後清理待辦只能從 app 介面寫入；CLI 與本機 API 都不能。
