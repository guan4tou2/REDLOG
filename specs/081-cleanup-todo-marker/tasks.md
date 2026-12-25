# Tasks: 事後清理待辦是標記的一種類型

**Input**：[spec.md](spec.md)、[plan.md](plan.md)

## Phase 1 規格

- [x] T001 `spec.md`、`plan.md`、`tasks.md`；`specs/README.md` 加一列。

## Phase 2 核心

- [ ] T010 `marker:create` 接受 `category`，拒絕其他值（FR-002）。
- [ ] T011 preload 與 api-contract 的型別（FR-002）。
- [ ] T012 外部入口拒絕帶 `category` 的 `marker` 列（FR-003、FR-004）。
- [ ] T013 `isCleanupTodo` 與讀取規則（FR-006）。
- [ ] T014 修訂不能改類型的測試（FR-007）。
- [ ] T015 兩個 verifier 對含事後清理待辦的 bundle 的確認測試（FR-012）。

## Phase 3 匯出（等 PR #317）

- [ ] T020 `subset.kind: 'cleanup'` 與 Markdown 寫入者（FR-008、FR-009）。
- [ ] T021 探測向量與扣下計數的測試（驗收 8、9）。

## Phase 4 介面（C3.4 PR 2）

- [ ] T030 `EventMarker` 的類型選擇與唯讀停用（FR-011）。
- [ ] T031 en／zh-TW 字串；1600×1000 與 800×700 的截圖。
