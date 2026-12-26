# Feature Specification: AI 原始副本經預覽與核准放進一份匯出

**Feature Branch**: `feat/t21-sidecar-export-approval`
**Created**: 2026-12-25
**Status**: Draft
**Input**: issue #14（總待辦 T2.1，[2026-12-24 總待辦](../../docs/records/2026-12-24/MASTER-BACKLOG.md)）；擁有者 2026-12-25 的決定（[當日紀錄](../../docs/records/2026-12-25/DECISIONS.md) §2，取代 2026-12-02 §6 第 2 題）；[Spec 077](../077-personal-content-and-delivery/spec.md) FR-046、FR-053、FR-054。

> 本檔只寫可觀察的行為與對外契約。實作安排、被否決的做法與測試在 [plan.md](plan.md)。

## 問題

AI 擷取把每段已授權的對話原樣存成 `<專案>/agent-transcripts/<agent>-<session>.jsonl`（以下稱「原始副本」）。交付時，收件人有時要看 agent 實際說了什麼；結構化事件只是摘錄。2026-12-02 的裁定讓原始副本永遠不進匯出，於是唯一的做法是把整個專案資料夾交出去，而那份副本沒有遮蔽。

## 決策與範圍

### 擁有者決定的（2026-12-25 §2）

1. 原始副本仍是本機證據，照原樣保存；預設不在任何匯出裡；沒有「一律附上」的全域設定。
2. 一份匯出只能經兩步帶原始副本：遮蔽後的預覽，再由操作者對這一份匯出明確核准。
3. 預覽的位元組就是匯出的位元組，出自同一條程式路徑。
4. 核准是鏈上的簽章列，也記在 manifest；兩個 verifier 核對它。
5. 遮蔽、扣下與「不交付」標記照常適用。
6. 一次核准只涵蓋一份匯出。
7. 只有操作者在 app 介面裡能核准。
8. 既有 bundle 與驗證向量照舊驗證。

### 本規格自行決定的

| # | 決定 | 理由（細節在 plan.md） |
|---|---|---|
| D1 | 只有**整個專案**的計畫 bundle（`format: 'bundle'`、`subset.kind: 'all'`、v5）能帶原始副本。HAR、JSON、NDJSON、Markdown、縮小的選取與時間範圍都不能 | 原始副本是整個檔案，無法裁剪成選定的列；v5 是唯一有 seal、`system:redacted` 與 stub 的格式，verifier 才有東西核對 |
| D2 | 原始副本帶的是**快照前綴**：最後一列 `agent:transcript_snapshot`（鏈上、`_ingest.producer` 為 `in-process` 或沒有 `_ingest`）在計畫快照內記下的 `cumulative_bytes` 與 `cumulative_sha256`。快照之後寫入的內容不出去 | 計畫的快照是這份匯出的邊界；前綴的雜湊在鏈上，verifier 能把檔案綁回一列已簽的快照列 |
| D3 | 只要這份計畫扣下**任何一列**（任何種類、兩層：操作者標為不交付、範圍外、未回答、已清除，依 `deliver()` 的計數），每個 session 都顯示為「有被扣下的列」，不能核准；寫入者在 bundle 自己留下 stub 或略過 logged 列時也拒絕（`raw-transcripts-withheld`） | 原始副本含有 agent 執行過的指令與讀到的內容，這些也在別種列裡（例如 agent 的 Bash 指令是一列 shell 列），而被扣下的列不一定綁得到某個 session。只看 session 自己的 agent 列會讓一列被扣下的 shell 指令經由原始副本出去（#271 審查 H1）；照擁有者第 5 點，扣下與「不交付」不能經由原始副本繞過 |
| D4 | 遮蔽用與 bundle 列相同的政策（denylist、外掛字面值、快照時的 loot 值；bundle 不做操作者個資遮蔽，Spec 077 S58 第 7 點）。每一行能解析成 JSON 的（物件、陣列或純值）都以解析後的值、放在中性的 `transcript` 鍵下遮蔽，**鍵也遮蔽**，再一律以 `JSON.stringify` 從遮蔽後的值寫回；不是 JSON 的行以整行文字遮蔽。不是 UTF-8 的檔不提供（狀態「不是文字」） | 同一份政策讓 `policyVersion` 可比；中性鍵避免「某欄在列上豁免」被套到對話內容。從解析後的值寫回，`\u` 轉義在規則之前就被讀出，重複的鍵只留下 JSON.parse 留下的那個（#271 審查 M1）；預覽顯示文字，不是文字的位元組無法照它出去的樣子顯示（L3） |
| D5 | 核准列 `system:raw_transcripts_approved` 在**核准時**寫上鏈，由主行程的 IPC 處理器以目前的操作者身分寫入（簽章同其他列）。處理器只接受主視窗頂層頁面的請求；它在主行程重新準備檔案，以主視窗為擁有者顯示原生確認對話，列出每個 session、行數、被遮蔽改過的行數、位元組數與每條規則的次數，預設按鈕是「取消」；只有操作者在那個對話按下放入才寫列（#271 審查 M2）。它帶 `exportId`（核准時產生，之後成為 seal 的 `exportId`）、計畫的 `planId` 與 `planFingerprint`、`policyVersion` 與逐檔的 `path`、`sessionId`、`agentKind`、`bytes`、`sha256`（遮蔽後）、`sourceBytes`、`sourceSha256`（快照前綴）、`replacements`（每條規則的次數） | 「誰、何時、哪些、摘要、政策版本」全在一列已簽的列上；綁定 `exportId` 與計畫讓它無法用到另一份匯出 |
| D6 | bundle 在 `events.jsonl` 的匯出邊界之後，依序寫 [核准列][`system:redacted`（若有）][seal]。核准列與 seal、`system:redacted` 一樣不與前一列連結，但雜湊與簽章照常檢查；`tiers.chained` 計入它 | 與 S58 第 2 點的做法相同；verifier 讀得到它而不改鏈的頭 |
| D7 | manifest 新增 `rawAgentTranscripts: { approvalId, files }`，`files` 與核准列的 `files` 完全相同；被選入的檔案不列入 `unredactable`；沒選入的檔案照舊以 `raw-transcripts-not-requested` 宣告於 `omittedAttachments` | 收件人不必讀列也看得到；兩處相同讓任一邊被改都被發現 |
| D8 | 舊的「整個資料夾原樣附上」選項（`includeAgentTranscripts`，v4、不遮蔽）保留給釘住的 v4 向量；正式程式沒有呼叫者；v5 照舊拒絕它 | 擁有者第 8 點：pre-change 向量一個位元組都不改 |
| D9 | 預覽在主行程計算（不在 export worker）；只讀到快照前綴 | 核准與 seal 都在主行程寫；大型 transcript 的停頓是已知限制（plan） |

### 改寫的既有敘述

| 位置 | 原文 | 改為 |
|---|---|---|
| Spec 077「本規格自行決定的」第 11 點 | AI 原始 transcript 不是附件：任何交付都不含它 | 不是附件；只經本規格的預覽與核准出去 |
| Spec 077 FR-046 | AI 原始 transcript 永遠不附 | 不經這條規則；由本規格 FR-004 處理 |
| Spec 077 FR-054 | 任何交付都不含原始副本，也不提供附上的選項 | 預設不附；經本規格的預覽與核准後，遮蔽過的副本可隨單一 bundle 出去 |
| Spec 077 plan D13 | 擁有者裁定任何交付都不含它 | 由本規格的 D3 處理 |
| 設定頁 `settings.agents.rawCopy`、`README.md`、`docs/USER-GUIDE.md` | 沒有任何匯出包含原始副本 | 預設不在任何匯出裡；只有預覽並核准後，遮蔽過的副本才隨那份匯出出去 |

## 使用者情境

### US1 預覽並核准（P1）

操作者匯出整個專案的 bundle，看到一個預設關閉的「AI 對話記錄」區塊。打開後，每個 session 一列：agent、session id、狀態（可選入／有被扣下的列／快照後已變更／檔案不在）、位元組數、行數、被遮蔽改過的行數與每條規則的替代次數。可展開看遮蔽後的內容。操作者勾選要帶的 session，按下核准；確認對話列出這些 session。核准後匯出照常進行。

1. **Given** 沒有打開這個區塊，**Then** 匯出與今天相同：bundle 裡沒有 `agent-transcripts/`，manifest 沒有 `rawAgentTranscripts`。
2. **Given** 預覽顯示 session A 的內容，**When** 核准並匯出，**Then** bundle 的 `agent-transcripts/<A>.jsonl` 與預覽的位元組完全相同。
3. **Given** 核准後放棄這次匯出或取消核准，**Then** 下一份匯出不帶任何原始副本。

### US2 收件人核對（P1）

1. **Given** 一份帶原始副本的 bundle，**When** 用 app 的「驗證證據包」或 `tools/redlog-verify.py` 驗證，**Then** 報告多一行：幾個 AI 對話檔由哪位操作者的哪一列核准放入、以哪個政策版本遮蔽、摘要相符。
2. **Given** 有人改了其中一個檔、加了一個沒核准的檔、刪了核准列、把核准列換成別的匯出的，**Then** 驗證失敗（exit 1），並指出是哪一種。

## 需求

- **FR-001** 預設不帶。只有操作者在一份匯出的預覽裡選入並核准的 session 才會出去。沒有全域設定。
- **FR-002** 預覽與匯出出自同一個函式（`prepareRawTranscripts`），讀同一個快照前綴、套同一份政策。匯出時重算一次，與核准列的 `files` 逐欄比較（canonical JSON）；不同就整份匯出失敗（`raw-transcripts-changed`），不會出去一份與預覽不同的檔。核准列記下的遮罩政策版本（`policyVersion`）與匯出時的不同，代表內建遮罩規則在核准後改了：整份匯出失敗（`raw-transcripts-policy-changed`），介面說明遮罩規則變了、需要重新核准。
- **FR-003** 核准時，主行程用操作者送來的 `{path, sha256}` 重算；摘要與重算不同時拒絕（`raw-transcripts-changed`）。操作者沒看過的位元組不能被核准。
- **FR-004** D3：有被扣下的列的 session 不能被選入。
- **FR-005** 核准列只能由 app 內的程式寫：`system` 列對 API、外掛憑證與 spool 一律拒絕（`external-event-policy.ts`；登記表 `system:raw_transcripts_approved` 的 writers 是 `in-process`）。匯出時只用這次 app 行程在核准時記下的列 id；直接塞進資料庫的列不會被用到。
- **FR-006** 寫入者拒絕：核准列不存在或不是核准列（`raw-transcripts-approval-missing`）；欄位不合格式或雜湊與內容不符（`raw-transcripts-approval-malformed`）；已有同一個 `exportId` 的 seal（`raw-transcripts-approval-used`）；計畫 id 或指紋不同（`raw-transcripts-approval-mismatch`）；不是整個專案的 v5 計畫 bundle。
- **FR-007** 兩個 verifier 對 v5 bundle：
  1. `agent-transcripts/` 底下的任何檔（列在 `files` 的或只在磁碟上的）沒有被核准列列出 → 失敗（`RAW TRANSCRIPT NOT APPROVED`）。
  2. manifest 有 `rawAgentTranscripts` 而沒有核准列 → 失敗（`RAW TRANSCRIPT APPROVAL MISSING`）。
  3. 核准列的 `exportId` 不是 seal 的、`planId`／`planFingerprint` 不是 manifest `exportPlan` 的、manifest 的區塊與核准列不同 → 失敗（`RAW TRANSCRIPT APPROVAL MISMATCH`）。
  4. 檔案的位元組數或 SHA-256 與核准列不同 → 失敗（`RAW TRANSCRIPT MISMATCH`／`MISSING`）。
  5. 核准列的 `sourceBytes`／`sourceSha256` 沒有對上 bundle 裡任何一列快照列 → 失敗（`RAW TRANSCRIPT UNBOUND`）。
  6. 核准列有不認得的欄位或更新的版本 → malformed（exit 2，與其他不認得的格式相同）。
  7. 核准列或 manifest 的 `rawAgentTranscripts` 有不是寫成整數的數字（`1.0`、`8e1`）→ 失敗（`RAW TRANSCRIPT APPROVAL MALFORMED`／`MISMATCH`）。寫入者只寫整數；JavaScript 把 `1.0` 讀成 1，Python 讀成浮點數，這條讓兩個 verifier 判斷相同（#271 審查 M3）。
  8. bundle 裡任何位置的符號連結 → 失敗（`BUNDLE LINK`）。連結會讓核對讀到 bundle 外的檔（#271 審查 L4）。
  9. 核准列在同一個物件裡把一個鍵寫了兩次，或 v5 manifest 有重複的鍵 → 失敗（`RAW TRANSCRIPT APPROVAL MALFORMED`／`MANIFEST MALFORMED`）。兩邊的 JSON 讀法都留下最後一個，但一邊讀文字、一邊讀解析後的值，判斷曾經不同（#271 複審）。
- **FR-008** v4 與更舊的 bundle 的判斷不變。釘住的向量 `test/fixtures/pre-key-history/`、`test/fixtures/pre-scope-basis/` 與 `golden-pre071` 一個位元組都不改，照舊驗證。三組內嵌 verifier 的產生向量隨 verifier 重新產生（`REDLOG_WRITE_DEPTH_VECTORS=1`、`REDLOG_WRITE_PROVENANCE_VECTORS=1`、`REDLOG_WRITE_BASIC_PATHS=1`）：`test/fixtures/depth-vectors/`、`test/fixtures/provenance-vectors/`、`test/extensions/basic-paths.golden.json`；重新產生前，舊檔以新的 verifier 驗證結果相同。
- **FR-009**（PR 2）匯出對話框的介面：en 與 zh-TW；載入中、空、錯誤狀態；鍵盤操作與焦點；確認對話列出選入的 session。核准被拒時說明原因：計畫扣下了列（`raw-transcripts-withheld`）、不是文字（`raw-transcripts-not-text`）、預覽之後變了（`raw-transcripts-changed`，可重新載入）。
- **FR-010** 主行程的確認對話只印出符合嚴格字元集（`[A-Za-z0-9._:-]`，至多 64 字；UUID 符合）的 session id、agent 與規則名稱，其他一律以「未具名」或 `?` 代替：快照列的 id 可以是任何短字串，含換行的 id 會在對話裡多寫一行（#271 複審）。核准只接受主視窗的頂層 frame；沒有 frame 也拒絕。

## 已知限制

- 每一行 JSON 都以 `JSON.stringify` 重新序列化：超過 2^53 的整數會失去精度，空白與轉義的寫法改變，重複的鍵只留最後一個；鍵的順序保留。遮蔽讓兩個鍵相同時，後者加上 ` #2`。預覽顯示的就是這個結果。
- 計畫扣下任何一列時，整份匯出都不能帶原始副本；要帶，先讓計畫不扣下任何列。
- 預覽與匯出前的重算在主行程讀整個前綴；很大的 transcript 會讓主行程停頓。
- Windows 上 bundle 目錄的 ACL 未在本規格驗證（記到 #163）。
