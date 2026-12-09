# 後續工作計畫

> **狀態**：current
>
> **範圍**：近期工作順序、相依性與待決策項目。已交付的行為與驗證版本見[目前狀態](CURRENT-STATUS.md)。
>
> **最後核對**：2026-12-07，依 `main@2a00fd86` 的 Spec 077 修訂 S47、S48、S55、S56、各規格任務與 GitHub 追蹤單整理。

## 交付遮蔽

草稿 [#1058](https://github.com/guan4tou2/REDLOG/pull/1058) 已完成四種檔案格式與一般 API 讀取的遮蔽，並補上欄位預覽、附件標示與 Q35 的插件限制。正式狀態見[目前狀態](CURRENT-STATUS.md)，測試與剩餘切片見 [077 驗收](../specs/077-personal-content-and-delivery/verification.md)及[任務](../specs/077-personal-content-and-delivery/tasks.md)。

| 順序 | 剩餘工作 | 驗收重點 |
|---|---|---|
| 1 · 077 Phase 2 | 驗收完整交付流程與跨平台結果。T104 已依用途分組，樣本有 2 列誤分。 | 預覽、輸出與快捷鍵使用同一判定。通過所有出口的政策原文與鹽檢查，樣本誤分至多 20 列。 |
| 2 · 072／074 | 已建立區間宣告與 SQLite 重建核心。目標彙總已移到唯讀 worker。已補齊種類登記表與兩份附檔的產生邏輯。仍需串接區間查詢與 Bundle v5 writer。 | 074 T056 的區間重建可對任一有序子集執行。兩份附檔均只使用交付後的資料。 |
| 3 · 077 Phase 3／4 | 同一次升級交付 Bundle v5、鏈上佔位紀錄、遮蔽摘要、附件狀態與雙驗證器。 | TypeScript、Python 用同一份向量核對連結、計數、遮蔽替代值與附檔一致性。 |
| 4 · 077 T055 | 依 Q32 把既有手動替代值遷入新機制，再移除舊清洗入口。 | 用舊專案驗證替代值、雜湊與原稽核事件關聯完整保留。 |
| 5 · 驗收 | 以 Electron 與支援本機 socket 的環境驗證實際匯出及 API。 | 驗證實際視窗、預覽與產物一致，並確認三個平台的 CI。 |

## 其他工作如何接續

| 工作 | 依賴與下一個可查驗的結果 |
|---|---|
| 擷取完整性（071）與後續架構（072–076） | 071 的直接寫入遷移先按 T037 的檔案群對帳。T038／T039 收斂寫入契約。074 承接讀取工作執行緒，076 的擴充功能讀取等待 077 遮蔽前提。跨規格配對沿用[規格索引](../specs/README.md)與 [071 任務](../specs/071-event-provenance-and-ingestion-contract/tasks.md)。 |
| 名稱與位址（077 Phase 5） | SSH 跳轉與工作階段目標已驗收。續做直接連線位址、時間化名稱對應及範圍分類，再驗證目標頁與交付一致。 |
| 範圍版本與匯入／匯出 | 擁有者排定在交付邊界之後處理。077 Phase 10 需能重建事件當時的授權，並記錄交付採用的範圍版本。之後再接匯入／匯出操作流程。[優先順序原文](records/2026-11-13/DECISIONS.md) |
| 時間軸（078） | S4 補只有開始事件、限定時間、資料尚未載完或讀取失敗時的呈現。S5 補 e2e、效能量測及介面規格核可。[078 任務](../specs/078-timeline-command-intervals/tasks.md) |
| 首次使用與 shell 擷取 | 12 月 1 日已處理八張決定單的方向。[#874](https://github.com/guan4tou2/REDLOG/issues/874) 是總入口，各子單留言記部分完成項。例：#855 需要原始指令才能重現，#878 留有 shell 停錄後的狀態回報與原生驗收。[決定紀錄](records/2026-12-01/DECISIONS.md) · [#855](https://github.com/guan4tou2/REDLOG/issues/855) · [#878](https://github.com/guan4tou2/REDLOG/issues/878) |
| 效能與原生驗收 | 079 待在原 Windows 11 主機、以原專案副本量測單次停頓是否在 1 秒內。大型專案整體操作另由 [#660](https://github.com/guan4tou2/REDLOG/issues/660) 追蹤，已有一份待合併的 [Windows 19.8 萬事件量測 PR #742](https://github.com/guan4tou2/REDLOG/pull/742)。安裝與錄製流程按候選版本、平台在 [062](../specs/062-recording-workflow-consolidation/manual-acceptance.md)、[064](../specs/064-recording-first-workspace/contract-acceptance.md) 回填實測證據。[079 驗收](../specs/079-body-index-catch-up-in-slices/verification.md) · [跨平台總單 #457](https://github.com/guan4tou2/REDLOG/issues/457) |

其餘工作按[開放 issue](https://github.com/guan4tou2/REDLOG/issues?q=is%3Aissue%20is%3Aopen)查詢。2026-12-09 逐張盤點了當時的 53 張：各自還剩什麼、建議的處理順序與待回答的事在[開啟中的 issue：盤點與改善計畫](records/2026-12-09/ISSUE-PLAN.md)；順序定案後寫回本頁。10–11 月的批次、19 張 issue 當時的歸屬，以及 062／064 驗收分工，保存在[整理前的計畫（固定版本）](https://github.com/guan4tou2/REDLOG/blob/2a00fd867a927df60736be951b85ce0f1592e3f4/docs/WORK-PLAN.md)。
