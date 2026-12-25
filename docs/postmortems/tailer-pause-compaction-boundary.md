# AI tailer 的暫停與 compaction 邊界

> **狀態**：current（已結）  
> **範圍**：暫停期間與 compaction 之後，AI 對話逐字稿的哪些位元組會留在 RedLog  
> **最後核對**：2026-12-25 於 `main@fa46fbfb` 讀 `src/main/services/tailer-host.ts` 與 `test/tailer-pause-sidecar.test.ts`

## 發生了什麼

暫停表示這一段不屬於紀錄。tailer 在暫停期間停止寫事件，卻繼續把逐字稿的原始位元組附加到自己的 sidecar，私人對話仍留在磁碟上（`test/tailer-pause-sidecar.test.ts` 的開頭註解）。同一類的較早一次：v0.9.5 之前暫停只擋 `eventBus.publish()`，事件照樣寫進資料庫與 hash chain（CHANGELOG v0.9.5「Pause now means "do not record"」）。

## 根因

暫停的檢查放在個別輸出點，不在所有寫入共用的位置；sidecar 是另一條沒經過閘的寫入路徑。邊界也有時間問題：恢復後、重新啟動後、或來源被 compaction 改寫後，tailer 需要分得出哪些位元組是暫停期間寫下的。

## 守衛

- [test/tailer-pause-sidecar.test.ts](../../test/tailer-pause-sidecar.test.ts)：暫停期間的回合不留在 RedLog，恢復後也不補錄；暫停中開始、暫停後結束的行整行丟棄；重新啟動後不讀回暫停的部分；暫停後被 compaction 的逐字稿，第一行照常記錄；sidecar 被清理後不留下標記。
- 邊界存在 `agent-transcripts/.recording-boundary.json`，只是中繼資料；暫停的來源位元組從不附加到證據（`tailer-host.ts` 的 `saveBoundary`／`restoreBoundary`）。Windows 的檔案時間可能領先 `Date.now`，所以邊界取兩者較晚的一個。
- compaction：來源變短視為重設，寫一筆 `transcript_compacted`，之後的事件標 `post_compact`（[test/agent-tailer.test.ts](../../test/agent-tailer.test.ts)）。
- 寫入端的總閘：[event-write.ts](../../src/core/db/event-write.ts) 的 `insertEvent()` 在暫停時丟棄被動擷取，只放行 `PAUSE_EXEMPT_AGENT_TYPES`（`system`、`marker`）（CHANGELOG v0.9.5）。

## 牽涉的模組

- [src/main/services/tailer-host.ts](../../src/main/services/tailer-host.ts)
- [src/core/db/event-write.ts](../../src/core/db/event-write.ts)：`insertEvent()` 與 `PAUSE_EXEMPT_AGENT_TYPES`
