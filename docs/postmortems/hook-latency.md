# shell hook 的每指令延遲

> **狀態**：current（未結：#25）  
> **範圍**：shell hook 加在每一條指令上的時間  
> **最後核對**：2026-12-25 於 `main@fa46fbfb` 讀 #25、#143、#209、#231 與 `test/zsh-latency.pty.test.ts`

## 發生了什麼

#25（未結）記錄 hook 讓每條指令多 173–229 ms，app 沒開時仍有 195 ms。spec 052 原本的數字（每指令平均 479–616 ms）是測試 driver 的時間，含它每個提示字元後自己的 250 ms drain，旁邊也沒有不裝 hook 的 shell 對照，所以說不出 hook 本身加了多少（`test/zsh-latency.pty.test.ts` 的開頭註解）。

## 根因

已找到並修掉的部分：

- PowerShell 在 RedLog 不在時每條指令等滿兩次逾時（#143）；自己的期限被當成丟棄（#231）。
- bash 的不記錄狀態沒有上限，每次 relay 啟動載入太多（#209）。

其餘的延遲仍在 #25 追蹤；根因尚未全部確認。

## 守衛

- [test/zsh-latency.pty.test.ts](../../test/zsh-latency.pty.test.ts)：以同一個 driver 跑裝 hook 與不裝 hook 的 shell，報差值，並有一個今天的數字不得超過的上限。需要 `REDLOG_PERF=1` 才跑：共用 CI runner 上的計時不當 gate，所以 CI 不擋這一類回歸。

## 牽涉的模組

- [hooks/](../../hooks/)（zsh、bash、PowerShell hook 與 relay）
- `src/core/hooks-manager.ts`（安裝的內容）
