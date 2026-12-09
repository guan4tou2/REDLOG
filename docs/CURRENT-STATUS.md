# 目前狀態

> **狀態**：current
>
> **範圍**：已合併的功能、發布版本與驗收證據。接續順序見[工作計畫](WORK-PLAN.md)。
>
> **最後核對**：2026-12-07，GitHub `main@2a00fd86`（[#1057](https://github.com/guan4tou2/REDLOG/pull/1057)）。

RedLog 已經用同一套交付判斷決定哪些紀錄可以匯出。新的遮蔽引擎能辨識巢狀欄位中的機密，但截至這個版本，匯出仍使用既有遮蔽流程。從舊專案轉來的書籤預設排除於交付之外。[交付切換 #1029](https://github.com/guan4tou2/REDLOG/pull/1029) · [書籤遷移 #1045](https://github.com/guan4tou2/REDLOG/pull/1045) · [遮蔽進度與限制](records/2026-12-07/DECISIONS.md)

## 版本與驗證

| 基準 | 核對結果 |
|---|---|
| 發布版 | `v0.19.0` 標籤指向 `30e718fc`（11 月 17 日）。下表列的是此版本之後合併到主線的工作。[發布說明](RELEASE-v0.19.0.md) |
| 開發主線 | `2a00fd86` 的 GitHub Actions CI 通過，含 Ubuntu、macOS、Windows 三個 unit 工作及 Ubuntu 三個 e2e 分片。本次執行共六項。指定版本安裝包與實機結果各自留在原驗收紀錄。[CI #2415](https://github.com/guan4tou2/REDLOG/actions/runs/47768961311) |
| 規格 | 共 79 份。44 份 Verified、6 份 Implemented、27 份 Draft、2 份 Withdrawn。統計採各份 `spec.md` 宣告的正式狀態。Verified 的適用平台與版本見個別驗收紀錄。[規格索引](../specs/README.md) |

12 月 7 日核對時，GitHub 有 53 張開放 issue、1 個開放 PR。該 PR 是 Windows 效能量測。部分 issue 的修正已合併，仍需原機或真人驗收。[開放 issue](https://github.com/guan4tou2/REDLOG/issues?q=is%3Aissue%20is%3Aopen) · [量測 PR #742](https://github.com/guan4tou2/REDLOG/pull/742)

## 主線已合併的工作

| 工作 | 操作者現在會看到什麼 | 證據與界線 |
|---|---|---|
| 交付判斷（077） | 匯出與對應 API 讀取使用交付判斷，待確認的紀錄可在匯出畫面分組回答。舊專案的「不匯出」決定在升級時轉為鏈上註記。 | [切換與驗收條件](records/2026-12-05/DECISIONS.md)。沒有設定範圍時，擷取列會被扣下，標記與系統列依 FR-021 處理。 |
| 書籤與證據 | 證據頁的數字可連到對應內容。舊書籤轉為活動紀錄中的上鏈標記，保留原欄位與建立時間，另記遷移時間。修訂跟隨原標記的交付決定。 | [#1043](https://github.com/guan4tou2/REDLOG/pull/1043)、[#1044](https://github.com/guan4tou2/REDLOG/pull/1044)、[遷移與移除項目](records/2026-12-06/DECISIONS.md)。 |
| 交付遮蔽（077） | R1／R1b 的 13 條引擎規則已合併。R2a 可從來源紀錄重算內建 loot 規則找到的值，包含存於 sidecar 的長輸出。 | [引擎](../src/core/delivery/redact.ts)、[重算函式](../src/core/delivery/loot-values.ts)。兩者都還沒有產品呼叫端，跨列與巢狀遮蔽尚未在匯出檔生效。[R2a 合併紀錄](https://github.com/guan4tou2/REDLOG/pull/1057) |
| 來源與操作介面 | 開啟專案時不再自動啟動 HTTP 代理，啟用擷取或開啟擷取瀏覽器才啟動。AI 來源可在來源列安裝。首次開過時間軸後，來回切頁會保留該頁。 | [HTTP 擷取 #1042](https://github.com/guan4tou2/REDLOG/pull/1042)、[AI 安裝 #963](https://github.com/guan4tou2/REDLOG/pull/963)、[時間軸 #951](https://github.com/guan4tou2/REDLOG/pull/951) |
| 時間軸指令區間（078） | 每個終端機有自己的指令軌，可選取區間。S1–S3 已合併，S4 尚有結束時間不完整時的呈現要補，S5 仍有驗收工作。 | [S3 合併紀錄](https://github.com/guan4tou2/REDLOG/pull/835)、[逐項任務](../specs/078-timeline-command-intervals/tasks.md)。正式狀態為 Draft。 |
| 大型專案搜尋（079） | 開專案後分批重建本文索引，期間可搜尋已完成的部分，畫面顯示追趕進度。 | macOS 上 117 MB 測資分成 63 批，最長一批 86 ms。原 Windows 11 機器的停頓門檻仍待實測，正式狀態為 Implemented。[量測與未執行項目](../specs/079-body-index-catch-up-in-slices/verification.md) |

## 交付候選

草稿 [#1058](https://github.com/guan4tou2/REDLOG/pull/1058) 已接上 JSON、NDJSON、時間軸、HAR、事件清單／搜尋、本文下載及終端機回放的遮蔽。四種檔案的匯出預覽有欄位數與明細，證據包預覽可逐項排除無法遮蔽的附件。既有手動遮蔽在新匯出路徑仍生效，Q32 的資料遷移與舊入口退役隨 Bundle v5 切換。[驗收與限制](../specs/077-personal-content-and-delivery/verification.md)

候選版也加入專案與全機排除規則、建立規則時的舊紀錄補標、加鹽雜湊稽核，以及活動紀錄的多選與資料夾規則。當選取全數由規則排除時，清除標記會停用並顯示原因。

## 持續追蹤的驗收

- **擷取完整性（071）**：三種寫入入口產生一致的事件，能記錄目標如何決定。保留期清理與匯出流程的部分寫入點已移到共用入口，其餘群組在 T037 逐項追蹤。[入口等價 #798](https://github.com/guan4tou2/REDLOG/pull/798) · [071 任務](../specs/071-event-provenance-and-ingestion-contract/tasks.md)
- **終端機 hook**：沒有開啟專案時已減少轉送程序的成本，macOS 的 Bash 3.2 中斷後續錄也已有修正。仍開放的項目包括錄製時的指令延遲、WSL 停錄判斷與真人操作驗證。[效能修正 #914](https://github.com/guan4tou2/REDLOG/pull/914) · [Bash 修正 #982](https://github.com/guan4tou2/REDLOG/pull/982) · [延遲 #856](https://github.com/guan4tou2/REDLOG/issues/856) · [WSL #878](https://github.com/guan4tou2/REDLOG/issues/878)

## 對照舊版本

- 查舊候選的雜湊、安裝冒煙結果或本體索引 v11 的完整量測，可讀[整理前的狀態頁（固定版本）](https://github.com/guan4tou2/REDLOG/blob/2a00fd867a927df60736be951b85ce0f1592e3f4/docs/CURRENT-STATUS.md)。
- 查某項行為的決定日期、當時查過的平台及限制，從[日期紀錄索引](records/README.md)進入。跨平台工作流程的驗收分別記在 [062 原生操作驗收](../specs/062-recording-workflow-consolidation/manual-acceptance.md)與 [064 資料契約驗收](../specs/064-recording-first-workspace/contract-acceptance.md)。
