# 大型輸入的記憶體耗盡與主執行緒停頓

> **狀態**：current（部分已結；#19、#23 未結）  
> **範圍**：大檔案、長訊息與大專案在 main process 的記憶體與阻塞  
> **最後核對**：2026-12-25 於 `main@fa46fbfb` 讀 `src/core/cast-slice.ts`、`src/main/services/tailer-host.ts`、#220 與 CHANGELOG 的 P0-G

## 發生了什麼

- **錄影切片 OOM**：`cast-slice.ts` 曾整檔 `readFileSync` 再 `split('\n')`，峰值記憶體約檔案大小的 4 倍；兩個同時的 50 MB replay 撐破 Electron 的 8 GB 上限（v0.6.95 P1-11）。另一次是算出了 `oversized` 卻仍整檔讀入，500 MB 的 cast 讓 main process OOM（v0.6.93 P0-G）。
- **篩選時主執行緒停頓**：Timeline 篩選框有字、事件同時進來時，main process 一次停幾秒，shell hook 送的事件逾時。在 Windows 11 實機上量到（[records/2026-12-24 Windows native checks](../records/2026-12-24/WINDOWS-NATIVE-CHECKS.md)），#220 修正。
- **大專案開啟、捲動與匯出**：#19（未結）記錄大型專案開啟約 30 秒、捲動掉幀、匯出 90 秒以上且阻塞主執行緒；#23（未結）記錄 loot 掃描 5 MB、70k 筆的 HAR 匯出、bundle 匯出與活動紀錄的即時停頓。

## 根因

讀取的成本跟著整個檔案或整個專案的大小走，而不是跟著被問的範圍走，而且在 main process 上同步執行。#220 的三個查詢在回答前先建出整個專案的「輸出另成列的指令」清單，一個 id 與一百個 id 的成本相同。

## 守衛

- 錄影：串流逐行讀，只留範圍內的事件，預覽上限 `MAX_CAST_BYTES`（[cast-slice.ts](../../src/core/cast-slice.ts)，[test/cast-slice.test.ts](../../test/cast-slice.test.ts)）。
- AI 訊息：事件的 `full` 欄每回合最多 100 KiB，超過標 `truncated: true`，原文留在 sidecar（`tailer-host.ts` 的 `MAX_FULL_BYTES`）。
- API：請求 20 MiB 上限與 JSON 深度掃描（[api-request.ts](../../src/core/api-request.ts)，[test/api-request.test.ts](../../test/api-request.test.ts)）；loot 掃描最多 128 KiB 字元。
- 篩選查詢：[test/search-owning-command.test.ts](../../test/search-owning-command.test.ts)、[test/timeline-query-match-store.test.ts](../../test/timeline-query-match-store.test.ts)、[test/earlier-matches-settle.test.tsx](../../test/earlier-matches-settle.test.tsx)（#220）。
- 內容讀取走有界的 Read／Find（`content-contract.ts`），不把整檔送進 renderer（[Architecture §3](../ARCHITECTURE.md#3-data-model)）。
- 重的讀取移到 worker：query、export、integrity worker（[Architecture §7](../ARCHITECTURE.md)）。仍在 main process 上的部分見 #23。

效能數字不是 CI gate；量測方法與基準在 [records/2026-12-23](../records/2026-12-23/PERF-19-BUNDLE-PLAN-SINGLE-PASS.md) 與 [records/2026-12-24](../records/2026-12-24/PERF-19-TIMELINE-SCROLL.md)。

## 牽涉的模組

- [src/core/cast-slice.ts](../../src/core/cast-slice.ts)
- [src/core/db/event-queries.ts](../../src/core/db/event-queries.ts)、`src/renderer/src/lib/timelineQueryMatchStore.ts`
- [src/main/services/tailer-host.ts](../../src/main/services/tailer-host.ts)
- `src/core/bundle-export.ts` 與 export worker
