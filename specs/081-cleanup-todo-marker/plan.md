# Implementation Plan: 事後清理待辦是標記的一種類型

**Spec**：[spec.md](spec.md)

## 順序

1. 本規格合併後，才開始 C3.4 PR 2 的「事後清理待辦」部分。
2. D5 的 Markdown 清理清單依賴 PR #317（`markdown` 格式）。#317 合併前，核心的寫入、拒絕與讀取可以先做；清理清單等 #317。

## 一張實作 PR 的內容

| 檔案 | 改動 |
|---|---|
| `src/main/ipc/markers.ts` | `marker:create` 重建資料時加 `category`；不是 `"cleanup"` 時拒絕（`invalid-category`） |
| `src/preload/index.ts` 與 `api-contract` | `markers.create` 的型別加 `category?: 'cleanup'` |
| `src/core/marker-text.ts` 或新的葉模組 | `MARKER_CATEGORIES = ['cleanup']`、`isCleanupTodo(row)`；讀 `_ingest.producer` 的方式與 `evidence-rules.ts` 的 `castsAreTheTerminals` 相同，但沒有 `_ingest` 的列一律不算（`category` 是新欄位，蓋章之前的列不會合法地帶它） |
| `src/core/external-event-policy.ts` | `isExternalEventAllowed` 或 `appendRefusal` 對帶 `category` 的 `marker` 列回答拒絕；`legacy-handoff` 本來就不收 `marker` |
| `src/core/api-server.ts` | `POST /api/marker` 不改（未知欄位已被拒絕）；`POST /api/events` 的拒絕訊息寫明 `category` |
| `src/core/marker-amend.ts` | 不改；測試確認帶 `category` 的修訂被拒絕 |
| `src/core/export-plan.ts`、PR #317 的 `session-markdown.ts` 旁 | `subset.kind: 'cleanup'` 只配 `markdown`；新的寫入者 `cleanup-markdown.ts` 只收 `deliver()` 交付的列，沿用 #317 的跳脫函式；`test/delivery/serializer-sites.test.ts` 的 baseline 若要加一，在 PR 說明並交給安全審查 |
| `src/renderer/src/components/EventMarker.tsx` | 類型選擇；唯讀時停用（UI v2 PR 2 承接畫面） |

## 測試

- `test/cleanup-marker.test.ts`：spec 驗收 1–7、11。
- `test/cleanup-markdown.test.ts`：驗收 8、9。
- `test/bundle-verify-cleanup.test.ts` 與 Python 對照：驗收 10。產生一份含事後清理待辦的 v5 bundle，兩個 verifier 都跑。
- 既有的釘住向量測試照常通過（驗收 12）。

## verifier

兩個 verifier 都沒有讀 `marker` 列的 `data`（`grep -c marker` 在 `bundle-verify.ts` 與 `tools/redlog-verify.py` 都是 0，`origin/main@e246c0f0`）。`category` 只是被雜湊的一個欄位，不需要新規則。驗收 10 是確認，不是改動。

## 安全審查

匯出在第二審查者清單上。新的出口（清理清單的寫入者）與外部入口的新拒絕都要在 PR 說明。
