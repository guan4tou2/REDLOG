# Windows 11 實機檢查：WSL NAT、PowerShell hook、監看與定時截圖（2027-01-02）

接續 [2026-12-24 的紀錄](../2026-12-24/WINDOWS-NATIVE-CHECKS.md)。那台機器的 WSL 是 mirrored，**NAT 沒有測**；這一台是 NAT。

| 項目 | 值 |
|---|---|
| 對象 | `main@5d50f736` 加上同一個 PR 的 bash hook 修正，**開發版 build**。不是安裝版。整套單元測試用 `main@f5e2fce3` |
| OS | Windows 11 Pro 10.0.26340，x64，8 個邏輯核心 |
| Shell | Windows PowerShell 5.1；WSL 的 kali-linux（bash 5.2.37、zsh 5.9）與 Ubuntu-24.04（沒有 zsh） |
| WSL 網路 | NAT（`.wslconfig` 沒有 `networkingMode`） |
| 家目錄 | app 每次都用暫存的家目錄 |

腳本在 [`windows-native-checks/`](windows-native-checks/)，沿用 2026-12-24 的 `harness.mjs`。

## 結果

| # | 項目 | 結果 | 對應 |
|---|---|---|---|
| 1 | NAT 下的內建 WSL 分頁與外部 WSL 終端 | 通過；狀態文字有一處與實際不符（§1） | #101、#111 第 1 項、#102 |
| 2 | Kali 原廠 bashrc，hook 後面再接 `history -a` | **原本不通過**，已修正（§2） | #36 |
| 3 | PowerShell hook：每道指令的延遲、app 被強制結束、連接埠有人接但不回應 | 通過（§3） | #25 |
| 4 | 監看的資料夾被刪掉再建回來 | 自動接著記錄（§4） | #4 |
| 5 | 定時截圖 | 只驗到螢幕鎖定時不截（§4） | — |
| 6 | RedLog 沒開時在 Git Bash 打 `redlog attach` | **原本說錯原因**，已修正（§6） | — |
| 7 | 測試會寫進開發者自己的 `~/.redlog` | 已修正（§5） | — |

### 1. WSL NAT

`wsl.getNetworkMode()` 回傳 `not-configured`。Ubuntu 與 Kali 各開一個內建分頁，另開三個外部 Kali bash
（原廠、`history -a` 接在 hook 後面、`myprecmd` 接在前面）。27 道指令有 27 組開始與結束，沒有重複的結束，
每一列只有自己的輸出，`false`、`(exit 3)`、`exit 3` 的結束碼都對，50 秒後 `pending/` 是空的。

- **狀態文字與實際不符，沒有改。** 外部終端的 `redlog status` 說「their output is not」，設定頁也說外部終端的指令
  「arrive without their output」。實際上由 auto-relay 執行的指令帶著輸出存進來了（`echo ok-stock` 的 `stdout` 是
  `ok-stock`，`captured_by: auto-relay`）。沒有經過 relay 的，例如 `(exit 3)`，是 `not-captured`。
- 第一次跑的時候機器同時在跑整套單元測試。那一次 Kali 有一道指令出現兩列 `command_end`（一列完整，一列
  `truncated`／`drain-timeout`）。機器空下來之後重跑沒有再出現，原因沒有查。

### 2. Kali 的 `PROMPT_COMMAND`

Kali 的 `.bashrc` 有 `PROMPT_COMMAND="PROMPT_COMMAND=echo"`，會在提示字元執行期間把整個值換掉。hook 後面再接
`PROMPT_COMMAND="$PROMPT_COMMAND; history -a"` 時，`_redlog_arm` 看到的值已經是 `echo`，認不出後面還有一段要跑，
於是打的第一道指令被記成 `history -a`。現在改成提示字元一開始就記下後面有沒有別的片段。

新增的測試在 Kali 上，用舊的 hook 會失敗，用新的會通過；整個檔案 33 個案例在 Kali 與 Ubuntu 都通過。

### 3. PowerShell 5.1

在 RedLog 外面的 ConPTY 裡，從按下 Enter 到下一個提示字元：

| 狀態 | 中位數 | 最長 | 次數 |
|---|---|---|---|
| 沒有 hook | 47 ms | 173 ms | 10 |
| 錄製中 | 36 ms | 180 ms | 10 |
| `REDLOG_SENDER=off` | 38 ms | 212 ms | 5 |
| app 被強制結束，`api-port` 還在 | 33 ms | 63 ms | 5 |
| 連接埠有人接但不回應 | 48 ms | 196 ms | 4 |

次數少，只能說看不出 hook 增加了延遲，不能拿來比大小。錄製中的 10 道都有開始與結束，順序正確。
app 不在時打的 9 道（其中 4 道打完就關掉視窗）在 app 重新開啟後全部補進來，`pending/` 是空的。
關掉視窗時還沒送出的 8 筆留在 `outbox/`，由下一個 PowerShell 接手。

### 4. 監看與定時截圖

- 刪掉被監看的資料夾會留下 `file_deleted`，建回來之後的新檔案照常記錄。沒有寫 `capture_source_down`：
  只有監看器報錯才會寫，而刪除資料夾在這台機器上沒有造成錯誤。真的報錯的情況沒有測到。
- 檢查時螢幕是鎖定的。定時截圖回報 `suspended`／`locked`，一張都沒有截，app 在鎖定之後才啟動也一樣。
  **解鎖狀態下的截圖、暫停與恢復沒有驗到。**

### 5. 測試寫進真實的家目錄

在這台機器上跑單元測試時，有 99 筆測試指令寫進了開發者自己的 `~/.redlog/pending`，`api-port` 與 `api-token`
也被換掉。原因有兩個：

- NAT 下 WSL 裡的測試 shell 連不到收件端，hook 就照 `WSL_DISTRO_NAME` 找到 Windows 的使用者目錄。
  測試用的 WSL shell 現在不帶這個變數。
- `test/setup.ts` 在 Windows 上沒有換掉 `USERPROFILE`，只換 `HOME` 的測試因此寫到真的目錄。現在每個檔案都有自己的。

改完之後比對跑測試前後的 `~/.redlog`，沒有變動。

### 6. `redlog attach` 說錯原因

Git for Windows 的 curl 連一個沒人接的本機連接埠，約 2 秒才會被拒絕（Windows 內建的 curl 是 0.02 秒），剛好到
`--connect-timeout 2`，結束碼是 28。hook 把 28 都當成「60 秒內沒有回應」，要人先檢查專案；其實什麼都沒送出去。
現在看有沒有連上過：沒連上就說 RedLog is not reachable。

## #493、#494 與 #495

- #493、#494（合併前的分支）：相關的單元測試與各自的 e2e（`recording-pause` 9 項、`single-file-bundle` 1 項）在 Windows 上通過。
- #495 加上本 PR 的 hook 修正：7 個 shell 測試檔在 Kali 130 項全過；Ubuntu 91 項通過、39 項略過（沒有 zsh）。
  兩邊的改動沒有衝突。

## 整套單元測試

`main@f5e2fce3` 加上本 PR，在 Windows 上從 Git Bash 跑：1196 個檔案、15479 項，14749 通過、194 失敗、536 略過，
另有 2 個檔案整個失敗。**在這台機器上沒有一次全綠。** 失敗的分類如下：

| 數量 | 原因 | 怎麼確認的 |
|---|---|---|
| 31 | 帳號沒有建立符號連結的權限（`EPERM`） | 錯誤訊息 |
| 153 與 2 個檔案 | 經由 `wsl` 執行的 shell 測試：NAT 下連不到 Windows 這邊的收件端 | 同樣的檔案直接在 Kali 裡跑，通過 |
| 7 | 同樣經由 `wsl`，逾時；當時機器也在跑別的測試 | 同上，用最終版本跑，通過 |
| 3 | `fs-acl`、`tailer-sidecar-acl-win`：Git Bash 的 `whoami` 不帶網域 | 從 PowerShell 跑，通過 |

在 Kali 裡直接跑時有兩個條件，和 CI 一樣才會通過：不能有控制終端（用 `setsid`，否則放到背景的 `zsh -i` 會停住），
也不能設 `TERM`（`shell-scope-notice` 有一項會看到 zsh 自己印的 `%`）。

這台機器的 `python3` 是 Microsoft Store 的空殼，執行會回 9009，約 20 個檔案因此失敗。上面的數字是在 `PATH` 前面
放了一個真的 `python3` 之後的。

## 沒有做的

需要安裝版、實體鍵盤、24 小時觀察或另一台機器：#111 第 3–5 項、#102 的其餘項目、#97、#39，以及
[rc.5 的冒煙測試](../2026-12-31/RC5-SMOKE.md)。
