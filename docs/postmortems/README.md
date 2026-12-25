# 事故回顧索引

> **狀態**：current  
> **範圍**：會重犯的關鍵回歸：發生了什麼、根因、現在擋住它的守衛、牽涉的模組  
> **最後核對**：2026-12-25 於 `main@7870fa4e` 核對：每份列出的守衛檔與模組路徑都存在

改下表「模組」欄列出的程式之前，先讀那一份。每份只寫可查證的事實：出處是 [CLAUDE.md](../../CLAUDE.md)、[Architecture「這個 codebase 會咬人的地方」](../ARCHITECTURE.md#這個-codebase-會咬人的地方)、[records](../records/README.md)、CHANGELOG 與已合併的 PR。尚未解決的項目標「未結」，進度只看 [目前狀態](../CURRENT-STATUS.md) 與 [工作計畫](../WORK-PLAN.md)，這裡不維護狀態。

| 事故 | 模組 | 結案 |
|---|---|---|
| [TDZ：只在打包後才出現的崩潰](tdz-packaged-crash.md) | `src/renderer/src/components/Timeline.tsx`、`App.tsx`、`TargetView.tsx`、`hooks/useVisibility.ts` | 已結；守衛只有 e2e |
| [本機 API 的跨站請求與 DNS rebinding](local-api-cross-site.md) | `src/core/api-server.ts`、`src/core/api-request.ts` | 已結：#284 |
| [shell hook 的每指令延遲](hook-latency.md) | `hooks/`、`src/core/hooks-manager.ts` | 未結：#25 |
| [大型輸入的記憶體耗盡與主執行緒停頓](large-input-oom-and-stalls.md) | `src/core/cast-slice.ts`、`src/core/db/event-queries.ts`、`src/main/services/tailer-host.ts`、bundle 匯出 | 部分已結；#19、#23 未結 |
| [AI tailer 的暫停與 compaction 邊界](tailer-pause-compaction-boundary.md) | `src/main/services/tailer-host.ts`、`src/core/resumable-sha256.ts`、`src/core/db/event-write.ts` | 已結（#290） |

## 新增一份

檔名描述事故，不寫日期。四節：發生了什麼、根因、守衛（測試或 gate 的檔案路徑）、牽涉的模組。寫完在上表加一列；模組欄的路徑會被 [CLAUDE.md](../../CLAUDE.md) 的規則引用，路徑改了就更新這裡。
