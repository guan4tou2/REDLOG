# Windows 11 實機檢查：封存、備份、還原、tmux、AI 整合頁（2026-12-25）

12-24 到 12-25 合併進 `main` 的幾項工作是在 macOS 上寫的，各自把「只有 Windows／WSL 上才驗得到」的項目
補記在 #163。這份紀錄是其中在一台 Windows 11 筆電上跑得到的部分。接續
[12-24 的紀錄](../2026-12-24/WINDOWS-NATIVE-CHECKS.md)，沿用它的啟動方式。

| 項目 | 值 |
|---|---|
| 對象 | `main@7870fa4e` 的**開發版 build**（`npm run build` 的 `out/`，以 `node_modules/electron` 啟動）。**不是安裝版**。修正之後重跑的是這個分支（`test/windows-native-checks-1225`）的 build |
| OS | Windows 11 Pro，10.0.26300.10253，x64；Defender 開啟；只有一個磁碟區（C:，NTFS） |
| 執行環境 | Electron 45.8.2、Node 22.23.1 |
| WSL | Ubuntu-26.04：bash 5.3.9、zsh 5.9、tmux 3.6；`networkingMode=mirrored` |
| 家目錄 | 每次都用新的暫存 `HOME`／`USERPROFILE`／`APPDATA`／`CLAUDE_CONFIG_DIR`，不碰這台機器上的 `~/.redlog`、`~/.claude` 與已安裝的 0.19.0 |
| 結果 | 檢查項目多數通過；**找到四個缺陷，都已在同一個分支修正並重跑**（§2–§5）；一項是限制，沒有改（§6） |

## 怎麼跑的

腳本在 [`windows-native-checks/`](windows-native-checks/)，都用 12-24 的
[`harness.mjs`](../2026-12-24/windows-native-checks/harness.mjs) 啟動真的 app：主程序走 Node inspector，
視窗走 DevTools 連接埠，操作多半直接呼叫 preload 的 bridge（`window.redlog.*`）。選資料夾的對話框換成
直接回傳路徑的替身。所以**按鈕、對話框、toast 的文字沒有在這裡驗到**；那一段由 e2e 規格在同一台機器上跑（§8）。

「別的程序佔住檔案」用一個 PowerShell 程序以指定的共享模式（`FileShare`）開著那個檔，模擬防毒掃描或索引服務。

| 腳本 | 做什麼 |
|---|---|
| `archive-backup.mjs` | 建專案、寫 40 筆、強制結束、封存、唯讀開啟、佔住檔案再開、取消封存、備份到三種目的地、還原、還原途中佔住檔案 |
| `wsl-tmux.mjs` | 在 WSL distro 裡開一個自己的 tmux server，四個 pane（bash×3、zsh×1），送到 Windows 上的 app |
| `agents-page.mjs` | 開「設定 › AI agent capture」，讀 Claude Code 那一列的因果橋接選項 |

## 結果

| # | 項目 | 結果 | 來源 |
|---|---|---|---|
| 1 | 已封存專案唯讀開啟，位元組不變 | 通過 | #255、Spec 073 FR-032 |
| 2 | 取消封存時標記檔被佔住 | **缺陷，已修**：紀錄多寫一行「已取消封存」 | #255 |
| 3 | 備份的內容 | **缺陷，已修**：備份裡有專案的 API token | #258、FR-038 |
| 4 | 還原途中新資料夾裡的檔案被佔住 | **缺陷，已修**：還原丟出例外、留下 `.restore-` 資料夾 | #258、FR-039 |
| 5 | 留下 `.restore-` 資料夾之後的專案清單 | **缺陷，已修**：沒有其他專案時整個清單讀不出來 | #258 |
| 6 | 備份到 `\\wsl.localhost\…` | **不支援**（SQLite 開不了那裡的檔）；SMB 共用可以 | #258 |
| 7 | WSL 的 bash／zsh 在 tmux 裡，事件帶各自的 pane | 通過 | #232 第 1 項 |
| 8 | Windows 上因果橋接選項不提供 | 通過 | #272 |

### 1. 封存與唯讀開啟

專案開著時強制結束 app，磁碟上是 `timeline.db` 4,096 B、`timeline.db-wal` 3,942,872 B、`timeline.db-shm` 32,768 B
（40 筆都還在 WAL 裡）。封存後重新開啟：

- `readOnly: true`，讀得到 47 列（40 筆加上開專案時的幾列）。
- 開著時經本機 API 送一筆：0 筆被接受。
- 關閉後 `timeline.db` 與 `timeline.db-wal` 的 SHA-256 與封存前相同。`timeline.db-shm` 變了；
  它是 WAL 的索引，每個連線（唯讀的也是）都會重建，不含任何一列。

另一個程序佔著 `timeline.db`、`-wal`、`-shm` 其中一個時再開（各三種共享模式，共九次）：

| 佔住的方式 | 結果 |
|---|---|
| `ReadWrite,Delete`（防毒掃描通常這樣開） | 開得起來，47 列，三個檔的位元組都不變 |
| `Read` | 同上 |
| `None`（獨佔） | `project:open` 丟出 `SqliteError: unable to open database file`，專案沒開，位元組不變 |

獨佔那一列是預期的：檔案讀不到就不開。**沒有驗到的是畫面上怎麼說**（bridge 直接拿到例外）。

權限：專案資料夾、`ARCHIVED`、`archive-log.jsonl`、`timeline.db` 在 Windows 上都只有從上層繼承來的 ACE，
彼此相同；app 沒有對專案另外設 ACL（`restrictProjectDirs` 在 win32 不做事，是既有設計）。

`test/project-archive-readonly.test.ts` 在這台機器上 10 個案例全過（#163 提到的「從寫入中的資料庫複製
`-shm`」那一項在內）。

### 2. 取消封存時標記檔被佔住（缺陷，已修）

`ARCHIVED` 被別的程序以 `Read` 或 `None` 開著時取消封存：`fs.rmSync` 回 `EPERM`，標記還在，專案維持封存。
這是對的。**不對的是 `archive-log.jsonl`**：它先寫紀錄再動標記，所以每失敗一次就多一行 `unarchived`，
而專案其實沒有取消封存。

修正：標記改不成時補一行 `unarchive-failed`（封存那一側是 `archive-failed`），只記錯誤代碼，不記路徑；
刪除標記先短暫重試（`retryBusy`）。重跑後的紀錄：

```
archived, unarchived, unarchive-failed(EPERM), unarchived, unarchive-failed(EPERM), unarchived, archived, unarchived
```

以 `ReadWrite,Delete` 佔著時刪除會成功（Windows 把檔案標成待刪除），取消封存成立。那一瞬間回傳的專案
`archivedAt` 是 0：標記檔還看得到但已讀不到，`readArchiveMarker` 照設計當成已封存。佔住的程序放手後就正常。

第二行是盡力而為：兩行之間 app 被終止，或紀錄檔本身寫不進去時，只會留下第一行。

### 3. 備份裡有專案的 API token（缺陷，已修）

備份清單 `redlog-backup.json` 寫著 `secrets.apiToken: "not-included"`，但實機做出來的備份資料夾裡有
`api-token`，清單的 `files` 也列了它。原因：專案開過一次之後，`onApiProjectOpen` 會把這個專案的 API 憑證放在
`timeline.db` 旁邊，備份複製「專案目錄其餘的檔案」時一起帶走。單元測試與 e2e 沒抓到，是因為測試用的專案
沒有被 API server 開過（單元測試）或沒有檢查這個檔（e2e）。

拿到備份資料夾的人因此拿到那個專案的本機 API 憑證；還原之後，那個 token 又成為還原出來的專案的憑證。

修正：

- 備份不複製 `api-token`，也不複製替換它時用的暫存檔 `.api-token.*.tmp`；清單的 `excluded` 以 `secret` 列出。
  復原副本（`project-recover.ts`）用同一個走訪函式，一併排除。
- 還原時，清單裡列著的 `api-token`（修正前做的備份）不寫進專案，`restored-from.json` 的 `notRestored` 列出。
  還原出來的專案第一次開啟時產生新的 token。
- **修正前做的備份資料夾裡仍然有那個檔**，這一點程式改不了。

重跑：三個檔（`timeline.db`、`archive-log.jsonl`、`config.yaml`），`api-token` 在 `excluded`；e2e 規格加了
同樣的斷言。

### 4. 還原途中新資料夾裡的檔案被佔住（缺陷，已修）

還原先寫進 `<projects>\.restore-<id>-<hex>`，最後把整個資料夾改名成 `<projects>\<id>`。在 Windows 上，
資料夾裡只要有一個檔被別的程序開著，資料夾就改不了名（`EPERM`），也刪不乾淨（`ENOTEMPTY`）。防毒與索引
服務正好會在檔案寫完的那一刻去開它。

修正前（佔著 `timeline.db`，`ReadWrite,Delete`）：`project:restore` **丟出**
`ENOTEMPTY, Directory not empty`（改名失敗後清理時再失敗，從 `catch` 裡丟出來），`.restore-` 資料夾留在
專案目錄，佔住的程序放手後也還在。

修正：改名在被佔住的錯誤代碼上重試約三秒（不擋主程序）；清理不再丟例外，清不掉時把資料夾名稱寫進回傳的
`detail`；備份的 `.partial` 與復原副本的 `.partial` 用同一段。重跑：

| 佔住多久 | 結果 |
|---|---|
| 1.5 秒（`ReadWrite,Delete` 與 `Read` 各一次） | 還原成功，約 1.6 秒，沒有殘留 |
| 12 秒 | 約 3 秒後回 `{ ok: false, reason: 'failed' }`，沒有殘留，專案清單讀得出來；放手後再還原一次成功 |

超過一天的 `.restore-<id>-<8 個十六進位字>` 在下一次還原同一個專案時清掉。不到一天的不動：它可能是另一個
還在進行的還原。這條界線是第二位審查者指出來的——第一版每次還原都清，兩個還原同時跑時後者會刪掉前者
正在寫的檔，前者仍回報成功但缺 `timeline.db`。現在另外在改名之前逐一核對每個檔還在、大小相符。

### 5. 留下 `.restore-` 資料夾之後的專案清單（缺陷，已修）

§4 留下資料夾、而索引 `projects.json` 是空的（唯一的專案剛被刪掉準備還原）時，`project:list` 丟出
`Project index does not list the projects on disk`：選擇器列不出任何專案，也無法再還原。那個檢查是用來
發現「索引遺失了磁碟上的專案」的，把還原的暫存資料夾也算成專案。

修正：列專案資料夾時略過 `.restore-` 開頭的名稱（專案 id 只會是小寫英數與連字號，不會以點開頭）。

### 6. 備份的目的地

| 目的地 | 結果 |
|---|---|
| 同一個磁碟區的資料夾 | 成功，3 個檔、326,440 B、約 30 ms，沒有 `.partial` 殘留 |
| SMB 共用（`\\localhost\C$\…`） | 成功，約 90 ms；從那裡還原也成功 |
| WSL 的檔案系統（`\\wsl.localhost\Ubuntu-26.04\tmp\…`） | `{ ok: false, reason: 'failed', detail: 'unable to open database file' }`，沒有留下東西 |

WSL 那一列：可用空間查得到（8 GB），失敗在 SQLite 的 backup API 要在目的地建立資料庫檔，9p 檔案系統上開不起來。
**沒有改**；要不要支援、或在開始前就拒絕並說明，待擁有者決定。這台機器只有一個磁碟區，「另一個本機磁碟區」
與外接磁碟**沒有測**。

還原後開啟：讀寫模式，90 列，再送 3 筆後 93 列。（47 變 90 是開啟時替 40 筆沒有結束的合成 `command_start`
補上 `command_boundary`，是既有設計，不是還原造成的。）

### 7. WSL 的 bash 與 zsh 在 tmux 裡（#232 第 1 項）

Ubuntu-26.04 裡開一個自己的 tmux server（`tmux -L redlog-win25`，結束時 `kill-server`），session `op`：
window 0 有 bash、bash、zsh 三個 pane，window 1 有一個 bash。每個 shell 從 rc 檔載入這個 build 的 hook，
`_REDLOG_DIR` 指向暫存家目錄（沒有動 distro 的 rc 檔，也沒有讓 hook 自己去找 Windows 的家目錄，所以
「hook 把 `~/.redlog` 解析到 Windows profile」那一步**沒有驗到**；12-24 的紀錄 §4–5 同樣如此）。
每個 pane 各打兩道指令。

Windows 上的 app 收到 8 個 `command_start`、8 個 `command_end`，沒有一筆不帶 pane：

| pane | tmux 自己列的 target | shell | 這個 pane 打的指令都帶它的 `tmux_pane`／`tmux_target` | 帶這個 pane 的事件只有它自己的指令 | 結束碼 |
|---|---|---|---|---|---|
| `%0` | `op:0.0` | bash | 是 | 是（2 start、2 end） | 0、2 |
| `%1` | `op:0.1` | bash | 是 | 是 | 0、2 |
| `%2` | `op:0.2` | zsh | 是 | 是 | 0、2 |
| `%3` | `op:1.0` | bash | 是 | 是 | 0、2 |

Timeline 頁的終端列（讀自頁面，英文介面）：`bash tmux op:0.0 · …`、`bash tmux op:0.1 · …`、
`zsh tmux op:0.2 · …`、`bash tmux op:1.0 · …`，共 4 列、8 個標記。點 zsh 那一列的標記，詳細列顯示
`tmux pane: op:0.2 %2`。

**沒有測：** kali-linux（同樣是 tmux 3.6b，沒有重複跑）、pane 移動或改名之後、tmux 裡再開 ssh。

### 8. Windows 上的因果橋接選項（#272）

「設定 › AI agent capture」，安裝 RedLog 的 Claude Code 擷取之後（在暫存家目錄裡），那一列出現
「Link the commands Claude Code runs to its tool calls」：

- 說明文字：`Not available on Windows yet.`
- 核取方塊 `disabled: true`、未勾選；對它 `click()` 之後狀態不變。
- bridge 回 `{ supported: false, state: 'off' }`。
- 暫存家目錄裡沒有產生 `.claude` 資料夾，也沒有 `settings.json`。

**沒有測：** #291 的範圍守衛（還是開著的 PR，不在 `main`）、#278 的來源標籤在 Windows 上的排版（需要一個有
AI 事件的專案，這次沒有做）。

## 跑了什麼

修正後，在這台 Windows 11 上：

| 指令 | 結果 |
|---|---|
| `npm run typecheck` | 通過 |
| `npx vitest run test/project-backup.test.ts test/project-archive-readonly.test.ts test/project-manager.test.ts test/db-integrity.test.ts` | 4 個檔、71 個案例通過，0 跳過 |
| `npm run verify:architecture` | 通過 |
| `npx playwright test e2e/project-backup.spec.ts e2e/project-archive-readonly.spec.ts e2e/project-integrity.spec.ts` | 5 個通過 |
| `archive-backup.mjs`、`wsl-tmux.mjs`、`agents-page.mjs` | 如上 |

新增的單元案例都先對未修正的程式跑過並確認失敗（唯一的例外寫在該檔裡：「改不了名就回 failed、不留資料夾」
在舊程式上也通過，它是防退化用的；復原副本那一個案例是修正之後才寫的，沒有對舊程式跑過）。完整的測試在 GitHub CI 上跑，不在這台機器。

單元案例用的是替身（`fs.renameSync`、`fs.rmSync` 丟出指定的錯誤代碼）；真的被另一個程序佔住的是上面
`archive-backup.mjs` 的第 5 與第 8 步。

第二位審查者（唯讀）看過這份修改，指出：架構關卡會因為一個模組層級的 `Set` 失敗、清殘餘會刪掉進行中的還原、
id 前綴相同的專案會被誤刪、舊備份還原會把舊 token 放回去、復原副本有同樣的改名問題、規格與註解的兩處說法
互相矛盾。都已處理，各有測試。

## 沒有做的，以及各自缺什麼

| 項目 | 缺什麼 |
|---|---|
| 封存／備份／還原的按鈕、對話框與失敗時畫面上的說明 | 這裡直接呼叫 bridge；畫面由 e2e 規格涵蓋成功的路徑，**失敗的 toast 文字沒有在實機看過** |
| 真的防毒掃描造成的佔用 | 用 PowerShell 程序模擬；Defender 開著，但這幾次沒有自然撞到 |
| 另一個本機磁碟區、外接磁碟、OneDrive 資料夾作為備份目的地 | 這台機器只有 C: |
| 大專案（GB 級）的備份與還原耗時 | 這次的專案 326 KB；12-24 的 198k 列專案已刪除 |
| hook 自己把 `~/.redlog` 解析到 Windows profile | 需要動這台機器真正的 `~/.redlog`（已安裝的 0.19.0 在用） |
| #272 Linux 那一項、#291、#278 | 見 §8 |
| 12-24 紀錄「沒有做的」那張表裡的項目 | 原因與當時相同，這次沒有再排 |

## 這次動到、但不屬於這份紀錄的東西

暫存家目錄與備份資料夾都在工作階段的暫存區，跑完即棄。Ubuntu-26.04 裡建過一個空的
`/tmp/redlog-backup-win25` 與自己那個 tmux server 的 socket，都已刪除。沒有動這台機器的 `~/.redlog`、`~/.claude`、PowerShell profile、
`.wslconfig`、kali 的檔案與已安裝的 0.19.0；沒有寫入剪貼簿。
