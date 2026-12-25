# Implementation Plan: AI 原始副本經預覽與核准放進一份匯出

**Spec**：[spec.md](spec.md)

## 拆成兩個 PR

1. **核心**：決定紀錄、本規格、Spec 077 的改寫；遮蔽與準備（`src/core/raw-transcripts.ts`）；核准列；bundle 寫入者；兩個 verifier；IPC 處理器（`data:rawTranscriptPreview`、`data:approveRawTranscripts`、`data:withdrawRawTranscripts`）；測試與 TS／Python 對照向量。
2. **介面**：preload 橋、匯出對話框的預覽與核准、en／zh-TW 字串、e2e、截圖。

## 模組

| 檔案 | 內容 |
|---|---|
| `src/core/evidence-rules.ts` | 核准列與 manifest 區塊的欄位表、`readRawTranscriptApproval`、`rawTranscriptManifestProblem`、`rawTranscriptLine`；兩個 verifier 與寫入者共用 |
| `src/core/delivery/file-mask.ts` | `fileDeliveryPolicy`：檔案格式與 bundle 共用的遮蔽政策，抽成可單獨取用 |
| `src/core/raw-transcripts.ts` | `rawTranscriptSessions`（每個檔的最後一列快照列、狀態、被扣下的列數）、`maskTranscript`、`prepareRawTranscripts`、`writeRawTranscriptApproval` |
| `src/core/bundle-export.ts` | `rawTranscripts: { approvalEventId }` 選項；讀回核准列並驗它的雜湊；重算並比較；寫檔、manifest 區塊與邊界之後的核准列 |
| `src/core/bundle-verify.ts`、`tools/redlog-verify.py` | 同一套規則（spec FR-007） |
| `src/main/ipc/data-export.ts` | 三個處理器；`planId → 核准` 的表只存在主行程記憶體裡，`executeExportPlan` 取走後刪除 |

## 遮蔽

`maskTranscript` 依 `0x0a` 切位元組，不先解碼整個檔：沒被改的行保留原始位元組（包括不合法的 UTF-8）。每一行若是 JSON 物件就以 `{transcript: obj}` 交給 `redactForDelivery`，否則以 `{transcript: 行的文字}`。被改的行以 `JSON.stringify` 寫回。

## 重放與偽造

- 核准時產生 `exportId`，它成為 seal 的 `exportId`；寫入者在資料庫已有同 `exportId` 的 seal 時拒絕；verifier 要求核准列的 `exportId` 等於 seal 的。
- 核准列綁定 `planId` 與 `planFingerprint`，verifier 比對 manifest 的 `exportPlan`。
- 寫入者重算核准列的雜湊（`chainedRowCanonical`），資料庫裡被改過的列被拒絕。
- 核准列在 bundle 裡帶操作者的簽章；簽章的 bundle 裡被改的核准列由簽章檢查失敗。沒有簽章的 bundle（沒有金鑰的操作者）能被持有者整份重算；那時只有 seal 的 manifest 摘要擋得住，這與其他列相同（`notAuthenticated`）。

## 被否決的做法

- **在 seal 裡記核准**：seal 的欄位是固定的集合，舊 verifier 會把多出的欄位當成不認得；獨立一列讓舊的 v5 bundle 不受影響。
- **匯出時才寫核准列**：那樣核准與匯出沒有時間差，但「誰在何時核准」會等於 seal 的時間，而且 export worker 的資料庫是唯讀的。
- **帶整個檔（含快照之後的內容）**：快照之後的內容沒有鏈上的雜湊，verifier 無從綁定。
- **在 export worker 裡預覽**：預覽與核准都要主行程的資料庫連線；先求正確，效能列為已知限制。

## 測試

- `test/raw-transcript-approval.test.ts`：寫入者（預覽＝bundle 位元組、manifest、核准列、被扣下的 session）、寫入者的拒絕（重放、別的計畫、不是核准列、資料庫被改、檔案變了、沒看過的摘要、不是 v5 計畫 bundle）、外部寫入者被拒、17 組 TS／Python 對照向量。
- `test/raw-transcript-ipc.test.ts`：IPC 經真的 export worker 從預覽到 bundle 與驗證；取消核准；格式限制；不合格式的請求。
- `test/bundle-v5-writer.test.ts`：舊選項在 v5 照舊被拒（訊息改寫）。
- 釘住的 fixture（`pre-key-history`、`pre-scope-basis`、`provenance-vectors`、`golden-pre071`）不改，照舊驗證。
