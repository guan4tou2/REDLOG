# Windows 11 上只有實機能做的檢查（2026-12-24）

#163 與幾張 `status:needs-native-test` 的 issue 把「程式已合併、只差在 Windows／WSL 上跑一次」的項目列在一起。
這份紀錄是其中在一台 Windows 11 筆電上做得到的部分，以及做不到的部分各自缺什麼。

| 項目 | 值 |
|---|---|
| 對象 | `main@540c7d7d` 的**開發版 build**（`npm run build` 的 `out/`，以 `node_modules/electron` 啟動）。**不是安裝版** |
| OS | Windows 11 Pro，10.0.26300.10253，x64；i7-1265U（12 個邏輯核心）、Intel Iris Xe；Defender 開啟 |
| 執行環境 | Electron 45.8.2、Node 22.23.1 |
| Shell | Windows PowerShell 5.1.26100；Git for Windows 的 bash 5.3.9；WSL 3.0.5（kernel 6.18.58）的 kali-linux 與 Ubuntu-26.04，兩者都是 bash 5.3.9 |
| WSL 網路 | `networkingMode=mirrored`。**NAT 沒有測** |
| 家目錄 | 每次都用暫存的 `HOME`／`USERPROFILE`／`APPDATA`，不碰這台機器上已安裝的 RedLog 0.19.0 的資料 |
| 198k 專案 | #19 那份 198,000 筆的量測專案（`docs/records/2026-11-01/perf-audit-2026-11/RERUN-198K.md`），量到最後是 211,085 筆 |

## 怎麼跑的

腳本在 [`windows-native-checks/`](windows-native-checks/)。每一支都啟動真的 app，主程序走 Node inspector、
視窗走 DevTools 連接埠，只用 `Runtime.evaluate`。**沒有用 Playwright**：Playwright 會替它接上的每一頁開啟
Chromium 的 focus emulation，`document.hidden` 因此永遠是 `false`，HUD 與 #153 的計時器都靠這個值決定停不停
（`test/visible-interval.test.ts` 的檔頭記著同一件事）。

終端的檢查用 app 自己的內建終端：真的 PTY、真的 shell，指令一個字元一個字元送進去。輸出不是看畫面，
是照每一列 `command_end` 帶的 `io.off`／`io.len` 從錄影檔切出來讀。

沒有透過畫面點擊的地方：開專案之外的操作多半直接呼叫 preload 的 bridge（`window.redlog.*`）。
所以按鈕、對話框、鍵盤快速鍵**都沒有驗到**，見最後一節。

## 結果

| # | 項目 | 結果 | 對應 |
|---|---|---|---|
| 1 | 內建 PowerShell 分頁的輸出 | 通過 | #111 第 2 項、#94 |
| 2 | 內建 Git Bash 分頁的輸出 | 通過 | #94 |
| 3 | 內建 WSL 分頁的輸出（mirrored） | Ubuntu-26.04 通過；kali 見 §3 | #111 第 1 項、#94 |
| 4 | Kali bash 5.3.9、Kali 原廠 bashrc：打幾道就有幾組開始／結束 | 通過（外部 shell） | #36 |
| 5 | WSL bash 打 `exit` 之後那一列有結束 | 通過（外部 shell） | #102 |
| 6 | `wsl.getNetworkMode()` 在實機上的回傳值 | `mirrored`，與 `wslinfo --networking-mode` 相同 | #101、#163 |
| 7 | 「顯示 Wi-Fi 名稱」 | 通過 | — |
| 8 | HUD 閒置時的 CPU／GPU | 大幅下降；兩條驗收門檻都還沒到 | #37 |
| 9 | 整個專案匯出 bundle 時主程序的停頓 | 通過（兩輪最長 62 ms、100 ms） | #23 第 1 項 |
| 10 | 即時寫入時活動紀錄頁的主程序停頓 | **沒有搜尋時通過；搜尋開著時不通過**（單次 3.5–6.6 秒） | #23 第 2 項 |

### 1–2. 內建 PowerShell 與 Git Bash 分頁

`v0.20.0-rc.2` 在這個平台上每一道 PowerShell 指令的輸出都是 0 B（[rc.2 驗收](../2026-12-11/WINDOWS-ACCEPTANCE-rc2.md) §3）。

PowerShell 打了 9 道，每一列切出來的都是那一道自己的輸出，結束碼 0、1、3 都對：

| 指令 | 結束碼 | 切出來的輸出 |
|---|---|---|
| `echo alpha-one` 等 3 道 | 0 | `alpha-one`、`bravo-two`、`charlie-three` |
| `Write-Output delta-four` | 0 | `delta-four` |
| `Get-Item nosuchfile-xyz` | 1 | `Get-Item : Cannot find path …`（568 B） |
| `cmd /c exit 3` | 3 | 空（20 B 的控制碼） |
| `1..3 \| ForEach-Object { 'line-' + $_ }` | 0 | `line-1`、`line-2`、`line-3` |

Git Bash 打了 3 道：`echo`（0）、`ls /nonexistent-zzz`（2，stderr 有收到）、`printf 'a\nb\n'; (exit 4)`（4）。

### 3. 內建 WSL 分頁

Ubuntu-26.04（bash 5.3.9，rc 檔裡沒有任何 RedLog 的東西）打了 5 道，每一列都是自己的輸出，
結束碼 0、0、2、4、0。`rc.2` 時這裡四道都是 0 B。

兩件事要一起記：

- **只在 mirrored 下測。** #111 第 1 項問的是 NAT 下晚一分鐘才送到的指令會不會切到隔壁指令的輸出。
  這台是 mirrored，事件當下就到，這個問題**沒有回答**。
- **WSL 裡的 hook 自己問 Windows 家目錄在哪。** `shell-common.sh` 用 `cmd.exe /c 'echo %USERPROFILE%'`，
  拿到的是登入者真正的家目錄，不是 app 這個程序的 `USERPROFILE`。用暫存家目錄跑的 app，它的 WSL 分頁
  因此會去讀真正家目錄的 `api-port`。這次的做法是用 `WSLENV` 把 `_REDLOG_DIR` 帶進去（hook 本來就認這個變數）。
  安裝版用真正的家目錄，不受影響；會受影響的是**任何用隔離家目錄驗 WSL 的測試**。

kali-linux 的分頁一道都沒記到，原因在這台機器：它的 `~/.bashrc` 第 164 行載入的是已安裝的 0.19.0 的
`shell-bash-hook.sh`。這個 build 的 hook 開頭有「這個 shell 已經載入過就直接返回」的保護
（`_REDLOG_HOOK_LOADED_IN`），所以分頁裡實際在跑的是 0.19.0 的 hook，而 0.19.0 在 Kali 原廠的
`PROMPT_COMMAND="PROMPT_COMMAND=echo"` 下第一個提示之後就不再記錄。這不是這個 build 的缺陷。
值得知道的是它的樣子：`session_start` 寫的是 `hookSourced: true`，畫面上沒有任何提示，分頁記不到指令。
同一台機器上有兩份不同版本的 RedLog 時（安裝版加上開發版）才會發生。

### 4–5. Kali bash 5.3.9 與 `exit`

為了不動 `~/.bashrc`，另外做一份副本：拿掉 0.19.0 那一行，結尾載入這個 build 的 hook，
用 `bash --rcfile` 在 `script` 給的 pty 裡啟動。這是**外部 shell**（事件來源 `auto-relay`），不是 app 的分頁。

打了 5 行，得到 5 組 `command_start`／`command_end`，結束碼 0、0、0、2。
`PROMPT_COMMAND` 在指令執行當下是 `_redlog_prompt_command;echo;…`，Kali 的那個 `echo` 被包在裡面。

最後打 `exit`：有 `command_start`，也有 `command_end`（結束碼 2，是上一道 `ls` 的狀態，bash 的 `exit` 不帶參數時就是這樣）。

**沒有測：** bash-preexec、starship、atuin。這台 kali 沒有裝，#36 要的這三種組合沒有做。

### 6. WSL 網路模式

`wsl.getNetworkMode()` 讀的是家目錄的 `.wslconfig`。把這台真正的 `.wslconfig` 複製進暫存家目錄後，
回傳 `mirrored`；同時 `wslinfo --networking-mode` 在 distro 裡回答 `mirrored`。
NAT、沒有設定檔、以及首次設定流程裡那則 NAT 提示的畫面（#101／#208 的第 1–3 項）**沒有測**。

### 7. 顯示 Wi-Fi 名稱

Windows 11 24H2 之後 `netsh wlan show interfaces` 可能要定位權限才給 SSID。這台（26300）有回傳。

設定 `network.showWifiName` 關閉時，`ip:status` 的 `link` 是 `{ type: 'wifi', name: '' }`，HUD 內網位址旁寫「Wi-Fi」；
打開後幾秒內 `name` 變成 Windows 回報的那個名稱，HUD 顯示它；再關掉回到「Wi-Fi」。
比對的是字串相等，名稱本身沒有寫進任何輸出。

### 8. HUD 閒置時的 CPU／GPU（#37）

主視窗 `hide()`，HUD 顯示，沒有操作。每段 30 秒，段內不向 app 問任何東西（問一次 `Runtime.evaluate` 本身就是負載）。
數字是各程序 `cumulativeCPUUsage` 在那一段的增量除以時間，**單顆核心的百分比**。
「暴露」是直接對 HUD 送一筆 `ipSafety: 'exposed'` 的 `ip:status`，並在量測期間擋下 app 自己的廣播
（第一輪沒擋，暴露段被真實狀態蓋回「未知」，那幾段作廢）。

| HUD 狀態 | 段數 | HUD renderer | GPU 程序 |
|---|---|---|---|
| A 錄製中 | 9 | 0.41–0.77%（中位數 0.53%） | 0.47–0.80% |
| B 暴露 | 5 | 0.96–1.76% | 1.33–2.50% |
| A，`prefers-reduced-motion` | 2 | 0.06–0.07% | 0.01% |
| B，`prefers-reduced-motion` | 2 | 0.08% | 0.01% |
| C HUD 隱藏 | 1 | 0.14% | 0.00% |

對照 #37 原本的數字（v0.19.0：錄製中 1.5–1.8%／2.5–2.75%，暴露 2.7%／11.3–11.8%）：

- **動畫全關後剩下的 1.5% GPU 不見了。** 減少動態效果下 GPU 是 0.01%，HUD renderer 0.06–0.08%。
  那筆殘留原本沒有找到來源；現在量不到。
- **暴露狀態的 GPU 從約 11% 降到 1.3–2.5%。**
- **兩條驗收門檻都還沒到。** 「錄製中 HUD renderer 低於 0.5%」：9 段裡 3 段低於、6 段高於，中位數 0.53%，在門檻上。
  「暴露時 GPU 不高於錄製中」：暴露的中位數是 2.03%，錄製中是 0.62%，約三倍。
- 暴露狀態同時有三個計時器在改畫面：警示框 450 ms、暴露燈 700 ms、錄製燈 550 ms，合起來每秒約 5.5 次重繪，
  錄製中只有 550 ms 那一個（每秒約 1.8 次）。比例與量到的 GPU 差距相近。**這是推測，沒有逐一關掉驗證。**

`reduced-motion` 是用 CDP 的 `Emulation.setEmulatedMedia` 對 HUD 那一頁模擬的，不是改系統設定。

### 9. 整個專案匯出 bundle 時主程序的停頓（#23 第 1 項）

`PERF-660-WINDOWS-198K.md` 的兩輪量到 51 秒與 0.37 秒，沒有結論。PR #161 的量測又只選到約 370 筆，
因為種出來的資料在 Spec 077 下是「未回答」。這次先把匯出計畫問的 7 個問題都答「交付」（43 筆標記），
計畫於是納入全部 198,435 筆，再量。

主程序停頓的量法與那份紀錄相同：主程序裡一個 20 ms 的計時器，記它被延後最久的一次。

| 輪 | 規劃 | 寫出 | 主程序最長停頓（規劃／寫出） | 超過 100 ms 的次數 | 視窗最長 frame 間隔 |
|---|---|---|---|---|---|
| 1 | 20.1 s | 57.0 s | 17 ms／62 ms | 0 | 15.6 ms |
| 2 | 35.9 s | 81.2 s | 76 ms／100 ms | 0 | 18.0 ms |

產物約 660 MB（兩輪合計的 `exports/`），主程序峰值 working set 1,113 MiB。
兩輪的時間差了四成，沒有查原因；停頓兩輪都在 100 ms 以內，這一項的結論不受影響。

**沒有測：** 帶附件的 bundle、經 `POST /api/export/bundle` 的路徑（這次走的是匯出計畫的 IPC）、匯出途中取消或換專案。

### 10. 即時寫入時活動紀錄頁的停頓（#23 第 2 項）

另一個程序以每秒 50 筆的速度對 `POST /api/events` 送 shell 的 `command_start`／`command_end`（hook 送的那種），30 秒。
同時在 app 裡做不同的事：

| app 在做什麼 | 主程序最長停頓 | 超過 1 秒的次數 | 送出失敗（20 秒逾時） | 視窗最長 frame 間隔 |
|---|---|---|---|---|
| 停在儀表板 | 94 ms | 0 | 0／1,662 | 31 ms |
| 開著活動紀錄，沒有搜尋 | 228 ms | 0 | 0／1,668 | 759 ms |
| 活動紀錄，搜尋 `live-`（每一筆新事件都符合） | 3,524 ms | 9 | 21／1,492 | 281 ms |
| 活動紀錄，搜尋一個什麼都不符合的字 | 6,580 ms | 6 | 372／1,604 | 371 ms |

- 寫入本身與沒有搜尋的活動紀錄都在 1 秒門檻內。沒有搜尋時仍有 42 次超過 100 ms（合計 5.7 秒），
  視窗有一次 0.76 秒沒有畫面更新。
- **搜尋框裡有字時不通過**，而且與搜尋的字符不符合新事件無關。主程序幾乎沒有空檔：量測的那段時間裡，超過 100 ms 的停頓加起來有 30–36 秒，
  外面送進來的事件開始逾時，也就是**擷取在這段時間掉事件**。
- 主程序的 CPU profile（搜尋 `live-` 那一輪）裡，原生呼叫（SQLite）佔 78%。往上一層歸戶：

  | 主程序時間 | 呼叫來源 |
  |---|---|
  | 6.2 s | `matchEventIds`（`events:matchIds`） |
  | 3.0 s | `readActivitySnapshot` ← `executeEventQuery`（`events:runQuery`） |
  | 2.9 s | `insertChainedEvent` ← `ingest`（寫入本身） |
  | 2.8 s | `bodySearchCoverage` ← `executeEventQuery` |
  | 1.5 s | `queryTierPage` ← `queryEventsPage`（`events:queryPage`） |
  | 1.2 s | `countEvents`（`events:count`） |

  也就是每來一批事件，搜尋結果就整組重查一次，每一次在 20 萬筆上要 2.5–3.5 秒，而且都在主程序上同步做。
- Spec 079 切片的「啟動後第一次搜尋補索引」這次沒有碰到：`bodyIndexStatus()` 回 `rows: 0`，
  這份種出來的資料沒有需要補的 HTTP body。所以 **Spec 079 的那一段沒有驗到**，這裡量到的是另一件事。
- 搜尋框的字會跨啟動保留。前幾輪因此在「沒有搜尋」的條件下其實帶著上一輪的字，那幾輪作廢；
  表上的數字都是先清空搜尋框再量的。

## 沒有做的，以及各自缺什麼

| 項目 | 缺什麼 |
|---|---|
| #111 第 3–5 項、#102 的解除安裝對話框、#163 的安裝包項目 | 安裝版。安裝會蓋掉這台機器上現有的 0.19.0 |
| #111 第 1 項、#101／#208 第 1–3 項（NAT） | 把 `.wslconfig` 改成 NAT 並重啟 WSL，會中斷這台機器上正在用 WSL 的工作 |
| #102 的 `Ctrl+Shift+Q`、#163 的 `Ctrl+Shift+M`／`Ctrl+Shift+2` 焦點 | 實體鍵盤與輸入法；合成按鍵已經量過，要的是人按 |
| #163 的剪貼簿貼圖（`Ctrl+V`） | 要往系統剪貼簿寫一張圖，會蓋掉使用者剪貼簿裡的東西 |
| #163 的 PowerShell profile「這台機器上的變更」與還原、`certutil -delstore` | 要把 hook 裝進真正的 PowerShell profile、把 CA 裝進使用者的憑證存放區 |
| #39 Windows DNS | 24 小時不動（含睡眠與喚醒） |
| #97 從零開始設定 HTTPS 擷取 | 一台沒有 mitmproxy 的 Windows，並且只照畫面做 |
| #36 的 bash-preexec、starship、atuin | 這台 kali 沒有裝 |
| #19 冷快取開啟、匯出途中換專案、獨立的 bundle 驗證器 | 這次沒有排到 |
| #25 PowerShell hook 的延遲、WSL 與 Windows Python 下的 lazy import | 這次沒有排到 |

## 這次動到、但不屬於這份紀錄的東西

- 量測專案在 `%TEMP%` 下的暫存家目錄裡，被答了 43 筆交付標記、多了約 13,000 筆 `live-…` 事件與兩份 bundle。
  它不再是 #19 那份乾淨的 198,000 筆；要重現 #19 的數字得重新種（`RERUN-198K.md`）。
- 沒有改這台機器上任何 RedLog 的檔案：`C:\Users\<user>\.redlog`、kali 的 `~/.redlog` 與 `~/.bashrc` 在量測前後相同。
