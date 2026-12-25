# Tasks: AI 原始副本經預覽與核准放進一份匯出

**Input**：[spec.md](spec.md)、[plan.md](plan.md)

## Phase 1 文件與核心（PR 1）

- [x] T001 決定紀錄 2026-12-25 §2；2026-12-02 兩處加註記；`docs/records/README.md`。
- [x] T002 `spec.md`、`plan.md`、`tasks.md`；`specs/README.md` 加一列；Spec 077 四處改寫。
- [x] T003 `evidence-rules.ts` 的欄位表與讀取規則；登記 `system:raw_transcripts_approved`。
- [x] T004 `raw-transcripts.ts`：session 清單、遮蔽、準備、核准列。
- [x] T005 `bundle-export.ts`：讀回核准、重算、寫檔與核准列。
- [x] T006 `bundle-verify.ts` 與 `tools/redlog-verify.py`：FR-007。
- [x] T007 `data-export.ts` 的三個 IPC 處理器。
- [x] T008 測試：`test/raw-transcript-approval.test.ts`、`test/raw-transcript-ipc.test.ts`；更新 `test/bundle-v5-writer.test.ts`。
- [x] T009 `README.md`、`docs/USER-GUIDE.md`、`docs/audit-trail.md`、`settings.agents.rawCopy`。

## Phase 2 介面（PR 2）

- [ ] T010 preload 橋與型別。
- [ ] T011 匯出對話框：預設關閉的區塊、逐 session 列、展開內容、計數、確認對話；載入中、空、錯誤狀態；鍵盤與焦點。
- [ ] T012 en／zh-TW 字串。
- [ ] T013 e2e：預覽、核准、匯出、驗證。
- [ ] T014 1600×1000 與 800×700、兩種語言的截圖。

## Phase 3 原生驗收

- [ ] T020 Windows：bundle 目錄的 ACL 與真的 agent transcript（#163）。
