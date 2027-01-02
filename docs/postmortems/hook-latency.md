# shell hook 的每指令延遲

> **狀態**：current（未結：#25）  
> **範圍**：shell hook 加在每一條指令上的時間  
> **最後核對**：2027-01-02 於 `main@f5e2fce` 之上量測（Linux；macOS 只有高負載下的數字）

## 發生了什麼

#25（未結）記錄 hook 讓每條指令多 173–229 ms，app 沒開時仍有 195 ms。spec 052 原本的數字（每指令平均 479–616 ms）是測試 driver 的時間，含它每個提示字元後自己的 250 ms drain，旁邊也沒有不裝 hook 的 shell 對照，所以說不出 hook 本身加了多少（`test/zsh-latency.pty.test.ts` 的開頭註解）。

## 根因

已找到並修掉的部分：

- PowerShell 在 RedLog 不在時每條指令等滿兩次逾時（#143）；自己的期限被當成丟棄（#231）。
- bash 的不記錄狀態沒有上限，每次 relay 啟動載入太多（#209）。

2027-01-02 在 Linux 重量後再找到的兩處：

- 要錄輸出的指令，每一道都先啟動一個 python3 並編譯 `redlog-relay.py`，指令結束後再輪詢等它收尾。這是剩餘延遲的主要部分。現在每個 shell 在第一個提示字元之後啟動一個 `warm` 程序，隨時備好一個已開好 pty 的 relay（`hooks/shell-common.sh` §"The warm relay"）。每道指令仍有自己的 relay 與 pty；備用的那個不在、不可用或一秒內不回應時，照舊當場啟動一個。
- bash 每個提示字元 fork 兩次（`$(trap -p DEBUG)`、`$(declare -p PROMPT_COMMAND)`），歷史暫存檔每次截斷又逼 ext4 寫出。

同一台機器（Linux 6.18 x64、4 CPU）、同一工具、每種狀態 100 道指令，前後交錯各兩輪，hook 比裸 shell 多出的毫秒數（p50／p95，取兩輪中較差的一輪）：

| 狀態 | zsh 5.9 前 | zsh 5.9 後 | bash 5.2 前 | bash 5.2 後 | bash 3.2 前 | bash 3.2 後 |
|---|---|---|---|---|---|---|
| recording | 131.4／161.2 | 4.8／8.0 | 146.0／160.6 | 8.0／9.7 | 143.7／163.0 | 11.9／14.3 |
| native | 3.4／3.9 | 3.2／3.8 | 9.8／11.6 | 5.4／6.5 | 13.4／15.9 | 7.8／11.1 |
| no-project | 3.3／3.9 | 3.1／4.3 | 9.9／11.0 | 6.1／6.9 | 13.7／16.2 | 7.5／9.9 |
| down-spool | 131.1／152.0 | 4.7／7.8 | 140.8／159.1 | 8.2／10.1 | 142.2／152.2 | 11.9／13.8 |
| down-no-project | 2.5／3.1 | 2.5／3.2 | 9.8／10.8 | 6.4／9.2 | 13.7／15.7 | 8.5／10.9 |
| stopped | 1.1／1.2 | 1.3／1.8 | 6.4／7.3 | 3.3／3.9 | 7.8／9.0 | 6.7／7.9 |

第二輪審查修正之後重量 recording（100 道指令，與修正前交錯各兩輪，取較差的一輪）：zsh 5.0／8.3，bash 5.2 為 8.5／10.6，bash 3.2 為 13.1／16.6；同時量的修正前版本是 5.1／8.7、8.4／10.9、13.1／16.1。修正沒有讓它變慢，差別是機器當時的狀態。所以 bash 5.2 的 p95 要當作在 10 ms 上下，不是穩定低於。

bash 3.2.57 是在同一台 Linux 從 GNU 原始碼編譯的，不是 macOS 的 `/bin/bash`。它剩下的成本分散在直譯的 hook 程式，沒有單一大宗；讀小檔改成逐行讀，分類檔沒變時不再複製與比對 6 KB 的簽章。

macOS（Darwin 27.3.0 arm64、10 核心、每種狀態 200 道指令，擁有者於 2027-01-02 量測）。當時負載 20–45，CPU 被其他程序占用，**不能當驗收數字**：

| 狀態 | zsh 5.9.3 | bash 3.2.57 |
|---|---|---|
| recording | 11.4／72.1 | 14.1／34.5 |
| native | 2.4／5.7 | 5.1／37.2 |
| no-project | 2.3／-3.4 | 7.5／19.8 |
| down-spool | 10.9／103.0 | 10.9／52.5 |
| down-no-project | 6.1／2.9 | 9.0／50.2 |
| stopped | 3.0／8.2 | 11.1／145.3 |

同一台 Mac 的 recording 前後對照（60 道指令，只完成一輪；修改前負載約 32，修改後 77–88）：zsh 332.5／1247.3 → 13.2／51.8，bash 3.2 為 154.6／237.2 → 16.3／59.8。

還沒達到 10 ms 的：bash 3.2 錄輸出的指令。還缺：macOS 在低負載下的驗收數字，以及 Windows PowerShell。shell 剛開、備用 relay 還沒好之前的第一道指令仍是舊的成本。這幾項結清前 #25 不算完成。

## 備用 relay 跟 shell 一樣老

備用 relay 從啟動到用上可能隔好幾天。`redlog-relay.py` 原本在指令執行中才 import 幾個模組；這段期間 Python 被升級或移除，import 就失敗，relay 中斷，畫面停住，紀錄是空的（#495 第二輪審查，macOS 與 Linux 都重現）。現在 `load_for_forks` 在第一次 fork 前載入全部；標準函式庫已經不在時，備用 relay 立刻拒絕，由 shell 用現在的 Python 當場啟動一個。**在 relay 或 sender 裡新增 import 時，要一併加進去。** 送出事件的 sender 有同一個問題（會把同一筆再送一次），也一併修了。

## 守衛

- [test/zsh-latency.pty.test.ts](../../test/zsh-latency.pty.test.ts)：以同一個 driver 跑裝 hook 與不裝 hook 的 shell，報差值，並有一個今天的數字不得超過的上限。需要 `REDLOG_PERF=1` 才跑：共用 CI runner 上的計時不當 gate，所以 CI 不擋這一類回歸。
- [test/warm-relay.pty.test.ts](../../test/warm-relay.pty.test.ts)：以計數而非計時守住「備好之後，指令不再啟動 relay 程序」，CI 會跑。同時守住輸出完整、備用 relay 被殺掉後仍照錄、shell 結束後不留程序與目錄，包括 shell 已結束但還沒被回收的情況（#495 審查時在 macOS 發現它會空轉），以及執行中 Python 被移除、目錄被清掉或被別人佔用、server 被 SIGSTOP 的情況。

## 牽涉的模組

- [hooks/](../../hooks/)（zsh、bash、PowerShell hook 與 relay）
- `src/core/hooks-manager.ts`（安裝的內容）
