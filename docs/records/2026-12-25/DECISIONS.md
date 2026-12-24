# 2026-12-25 的決定

> **寫於**：`main@f21c3704`。
> 這份紀錄只記裁定，不記實作。擁有者沒有附原文；以下是協調者轉達的選擇。

## 1. 通道區間取代 pivot 偵測器（#176）

### 背景

#243 從已記錄的指令列讀出通道（`ssh -L/-R/-D`、`chisel`、`ligolo-ng`、`socat` TCP、`sshuttle`），依該列記錄的 `shell` 讀 POSIX 或 PowerShell 語法；讀不出字面的指令列（變數、替換、`~`）不做任何主張；送到背景的工具（`-f`、`sshuttle -D`、POSIX `&`）不記結束。它不存列。

同一批指令早已由 `src/core/pivot-detector.ts` 在 ingest 時以正規表示式讀過，並寫入推導列 `pivot:*`（開始時一列，持續 2 秒以上的 `command_end` 再寫一列 `pivot:closed`）。兩者並存違反 UIUX-STANDARD §26 第 5 條（同一個概念只有一份實作）。#243 的說明列出兩個選項：(1) 兩者並存；(2) 停寫 `pivot:*`，改以新的讀法為唯一一份。

### 裁定

擁有者選擇 **選項 2**：

1. 自本日起不再寫入新的 `pivot:*` 列。停寫由 ingest 的變更執行，該變更合併後生效。
2. 已寫入的 `pivot:*` 列仍然有效：雜湊鏈不變、照常驗證；種類保留為 legacy，舊專案照常讀得到，時間軸的 pivot 泳道與圖例照常顯示它們。
3. 通道區間只在讀取時由指令列（`shell:command_start`／`shell:command_end` 的指令字面、時間、結束碼、`shell`）推導，只供顯示；不存列、不進鏈、不進匯出。
4. HUD 與儀表板的「使用中的 pivot」改讀同一份推導，遵守同樣的規則：不推測結束；送到背景的工具寫「未記錄結束」。

### 尚未處理

- `src/core/delivery/state.ts` 的 `isRecordedPivotSetup`（判定範圍外的 pivot 設定為 `ask`）原直接呼叫 `detectPivot`；後續的 delivery 變更已改用新的讀法 `tunnelsInCommand`（依列的 `data.shell`），`pivot-detector.ts` 已刪除（Spec 077 FR-022 第 4 項的修訂）。
- `proxychains` 不是通道，新的讀法不認它；舊偵測器的 `pivot:proxied` 停寫後，`proxychains` 包裝的指令只剩它本身的指令列與目標。
- 純互動式 `ssh host`（舊的 `pivot:interactive`）不再單獨標記。

### 依此修訂的文件

Spec 072（FR-006、FR-010、User Story 7 第 2 項〔UX-005〕）、Spec 074（O4、FR-104）、Spec 077（推導列的交付規則）、`docs/event-schema.md`、`docs/audit-trail.md`、`docs/api-reference.md`。
