# 目前狀態

> **狀態**：current
>
> **範圍**：已合併的功能、發布版本與驗收證據。接續順序見[工作計畫](WORK-PLAN.md)。
>
> **最後核對**：2026-12-23，`main@35b2c01e`。這次核對了版本與 tag、開放 issue 數、規格統計、`main` 的 CI，以及 rc.3 之後合併的 PR。那張表的內容取自各 PR 與 `CHANGELOG.md`，沒有在 app 裡重做。rc.3 以前的幾張表沒有重新核對。
>
> **編號**：這個 repository 在 2026-12-09 換新（[搬遷紀錄](records/2026-12-09/REPO-MIGRATION.md)）。寫成「舊 #N」的是舊 repository 的 PR 或 issue，在這裡查不到。有連結的編號都是新的。

RedLog 用同一套交付判斷決定哪些紀錄可以匯出。交付遮蔽已接到匯出規劃與 API 讀取：`src/core/export-planning.ts` 與 `src/core/api-server.ts` 經 [`delivery/file-mask.ts`](../src/core/delivery/file-mask.ts) 呼叫遮蔽引擎。這次只核對了呼叫端存在，沒有重跑匯出驗收；驗收結果與限制在 [077 驗收](../specs/077-personal-content-and-delivery/verification.md)。

## 版本與驗證

| 基準 | 核對結果 |
|---|---|
| 發布版 | `v0.19.0`，GitHub 標為最新版。tag 指向 `6724d079`，是搬遷時另立的獨立 commit，不在 `main` 的歷史上。[發布說明](RELEASE-v0.19.0.md) |
| 候選版 | `v0.20.0-rc.3`，2026-12-11 發行，標為 pre-release。tag 指向 `main@69ed4e59`。與 rc.2 只差更新檢查。安裝包沒有簽章也沒有公證。**rc.3 本身沒有人安裝過**；rc.2 的 Windows 實測見下一列，macOS 與 Kali 還沒有。步驟在 [Release smoke](RELEASE-SMOKE-TEST.md)。[發布說明](RELEASE-v0.20.0-rc.3.md) · [裁定 99](records/2026-12-11/DECISIONS.md) · [#1](https://github.com/guan4tou2/REDLOG/issues/1) |
| 之前的候選版 | `v0.20.0-rc.2`（2026-12-11，`main@ea7c0646`）與 `v0.20.0-rc.1`（2026-12-10，`main@bcbb929f`），發行頁都還在。rc.1 沒有人安裝過。**rc.2 在 2026-12-11 裝到一台 Windows 11 上實測過**，結果開成 [#94](https://github.com/guan4tou2/REDLOG/issues/94)–[#102](https://github.com/guan4tou2/REDLOG/issues/102) 九張 issue，其中 #94（內建終端機的 PowerShell 與 WSL 分頁，每道指令的輸出都是 0 B）標為 P1；見[實測紀錄](records/2026-12-11/WINDOWS-ACCEPTANCE-rc2.md)。修正在 12 月 22 日才合併，三個候選版都沒有。那份紀錄寫明這些發現對 rc.3 同樣成立，因為 rc.3 只改了更新檢查。兩版都不會自己檢查更新，也不會被提示下一個候選版；驗收改對 rc.3 做。[rc.2 說明](RELEASE-v0.20.0-rc.2.md) · [rc.1 說明](RELEASE-v0.20.0-rc.1.md) |
| 開發主線 | `35b2c01e`，2026-12-23 合併 [#168](https://github.com/guan4tou2/REDLOG/pull/168)。[push CI](https://github.com/guan4tou2/REDLOG/actions/runs/51366690871) 通過。rc.3 之後的工作還沒有候選版。 |
| 規格 | 共 79 份。44 份 Verified、7 份 Implemented、26 份 Draft、2 份 Withdrawn。統計採各份 `spec.md` 宣告的正式狀態。Verified 的適用平台與版本見個別驗收紀錄。[規格索引](../specs/README.md) |

12 月 23 日有 41 張開放 issue。12 月 11 日發 rc.2 之前核對時，GitHub 有 26 張開放 issue（12 月 10 日是 32 張）；同一天 Windows 實測開了九張（#94–#102），發 rc.3 之後是 35 張。這之間關閉的六張是 #20、#32（12 月 10 日）與 #26、#30、#31、#34（12 月 11 日，臺北時間）；後四張的裁定在 [12 月 10 日](records/2026-12-10/DECISIONS.md)與 [12 月 11 日的決定紀錄](records/2026-12-11/DECISIONS.md)。12 月 9 日逐張盤點了當時的 53 張，搬遷時搬過來的是其中還開著的 41 張；之後的裁定與關閉記在 [12 月 9–10 日的決定紀錄](records/2026-12-10/DECISIONS.md)。[開放 issue](https://github.com/guan4tou2/REDLOG/issues?q=is%3Aissue%20is%3Aopen) · [盤點](records/2026-12-09/ISSUE-PLAN.md)

## rc.3 之後合併的工作

這些**不在**任何候選版裡。使用者可見的變更整理在此，相依套件、測試與文件的 PR 略過；完整清單見 [CHANGELOG](../CHANGELOG.md) 的 Unreleased。各項在哪個平台實機跑過，以該 PR 的說明為準。安裝版要補跑的項目在 [#111](https://github.com/guan4tou2/REDLOG/issues/111) 與 [#163](https://github.com/guan4tou2/REDLOG/issues/163)。

| 工作 | 操作者會看到什麼 | 來源 |
|---|---|---|
| Windows 終端機 | PowerShell 與 WSL 分頁的指令輸出改依事件發生時間對應錄影，修正輸出 0 B。RedLog 不在時，PowerShell 不再每道指令等兩次逾時。WSL 只提供一個入口。 | [#105](https://github.com/guan4tou2/REDLOG/pull/105)、[#143](https://github.com/guan4tou2/REDLOG/pull/143)、[#150](https://github.com/guan4tou2/REDLOG/pull/150) |
| 擷取瀏覽器 | 改用偵錯管線，不再開 9222 連接埠。以管線的第一個回應判斷是否啟動成功。 | [#106](https://github.com/guan4tou2/REDLOG/pull/106)、[#151](https://github.com/guan4tou2/REDLOG/pull/151)，裁定 100 |
| 指令分類與結束 | `rlwrap`、`sshpass`、`timeout`、`nohup`、`graftcp` 等包裝指令會讀到裡面的指令。外部 bash／zsh 輸入 `exit` 會記下結束狀態。 | [#141](https://github.com/guan4tou2/REDLOG/pull/141)、[#157](https://github.com/guan4tou2/REDLOG/pull/157)、[#160](https://github.com/guan4tou2/REDLOG/pull/160) |
| 網路 | 內部 IP、網路名稱與監看的 MAC 取自預設路由的網卡，並分辨換路由與換 MAC。 | [#139](https://github.com/guan4tou2/REDLOG/pull/139)、[#140](https://github.com/guan4tou2/REDLOG/pull/140) |
| 設定 | 收斂為十頁，AI 整合在該工具自己的列上安裝與移除。每種選用來源各一個開關，舊專案的設定讀一次後轉換；舊版 RedLog 開啟轉換後的專案，四個來源會顯示為關閉。 | [#152](https://github.com/guan4tou2/REDLOG/pull/152)、[#156](https://github.com/guan4tou2/REDLOG/pull/156) |
| 證據與匯出 | 總覽成為證據頁的分頁。時間軸事件、HTTP 往返與截圖可複製成 Markdown。匯出先列證據包與 HAR，其餘收進「其他格式」。HAR 記下每條串流如何結束。 | [#142](https://github.com/guan4tou2/REDLOG/pull/142)、[#144](https://github.com/guan4tou2/REDLOG/pull/144)、[#147](https://github.com/guan4tou2/REDLOG/pull/147)、[#149](https://github.com/guan4tou2/REDLOG/pull/149) |
| 儀表板 | 只說有沒有在錄；鏈與錨定狀態在證據頁，出問題才在儀表板提示。 | [#168](https://github.com/guan4tou2/REDLOG/pull/168) |
| 專案選擇與桌面操作 | 清單復原、改名後的焦點、窄窗狀態列與設定返回。 | [#107](https://github.com/guan4tou2/REDLOG/pull/107)、[#113](https://github.com/guan4tou2/REDLOG/pull/113)、[#114](https://github.com/guan4tou2/REDLOG/pull/114)、[#116](https://github.com/guan4tou2/REDLOG/pull/116)、[#117](https://github.com/guan4tou2/REDLOG/pull/117)、[#122](https://github.com/guan4tou2/REDLOG/pull/122) |
| 大型專案效能 | 19.8 萬筆的專案在 #19 的 Windows 筆電上：時間軸首批列由 11 秒降到 1.2 秒，證據包預覽由 63 秒降到 17 秒，寫入由 128 秒降到 31 秒（後兩項各量一次）。捲動沒有變順。視窗隱藏時停止顯示用計時器。 | [#161](https://github.com/guan4tou2/REDLOG/pull/161)、[#162](https://github.com/guan4tou2/REDLOG/pull/162) |
| 匯入 Burp／Caido 範圍 | 建立專案卡片與目標頁先預覽，按「加入」才寫入，並合併進現有範圍。只匯入與 RedLog 項目完全對應的規則；受 protocol、port、path 限制的規則、非單一主機的 regex、Burp 簡易模式的 URL 前綴都不匯入，逐條列出原因。**行為改變**：`scope.scopeFile` 指向 Burp 檔案時，也只採用完全對應的規則，生效範圍可能比以前小；設定 ▸ 範圍會逐條列出沒有生效的規則。Caido 只依文件寫成，沒有實機驗證（[#265](https://github.com/guan4tou2/REDLOG/issues/265)）。 | [#262](https://github.com/guan4tou2/REDLOG/pull/262) |

## rc.2 之後合併的工作

這些**不在** `v0.20.0-rc.2` 裡，在 `v0.20.0-rc.3` 裡。只有單元測試，沒有在安裝版或真實視窗上看過；裝了 rc.3 的機器要等下一個版本發行才看得到提示。

| 工作 | 操作者現在會看到什麼 | 來源 |
|---|---|---|
| 自動檢查更新 | 安裝版每次啟動、每次回到選擇專案畫面時查一次，有新版就跳提示。回答過的版本這次執行期間不再自動問。沒有開關；開發版不自動查。 | [#90](https://github.com/guan4tou2/REDLOG/pull/90)，裁定 96、97 |
| 候選版的更新 | 執行候選版的機器會被提示更新的候選版，正式版出來後提示正式版。執行正式版的機器不受影響。 | [#91](https://github.com/guan4tou2/REDLOG/pull/91)，裁定 98 |

## 12 月 10 日之後合併的工作

這些**不在** `v0.20.0-rc.1` 裡，在 `v0.20.0-rc.2` 裡。沒有一項在真實視窗或真實終端機上操作過；自動測試跑了什麼見各 PR。

| 工作 | 操作者現在會看到什麼 | 來源 |
|---|---|---|
| 從終端機附加證據檔 | bash、zsh、PowerShell 的 `redlog attach <檔案>...` 把檔案直接加進專案，app 不跳確認框，紀錄標明來源是終端機。本機 API 多了 `POST /api/artifact`。 | [#85](https://github.com/guan4tou2/REDLOG/pull/85)，裁定 91 |
| 分頁程式 | 錄製期間 `git log`、`man` 用操作者自己的分頁程式畫在自己的終端機上，內容不錄，那一筆標成互動式。 | [#84](https://github.com/guan4tou2/REDLOG/pull/84) |
| PowerShell | `redlog status` 回報這個終端機有沒有在錄。指令沒被保存時，下一個提示說原因，每種原因一次。 | [#82](https://github.com/guan4tou2/REDLOG/pull/82) |
| 連接終端機 | 流程先列出會改的檔案與加進去的那幾行，按「安裝」才動手。 | [#81](https://github.com/guan4tou2/REDLOG/pull/81)，裁定 89 |
| 命令列工具 | 安裝版帶 `redlog-cli.js`，設定 ▸ 關於列出執行它的那一行。 | [#80](https://github.com/guan4tou2/REDLOG/pull/80)，裁定 88 |
| 匯出預覽 | 範圍內的紀錄有幾筆是這台機器自己的位址，預覽會寫出來。 | [#79](https://github.com/guan4tou2/REDLOG/pull/79) |
| 狀態列 | 錄製標籤在任何寬度都會截短，不再蓋到 IP 狀態。 | [#74](https://github.com/guan4tou2/REDLOG/pull/74) |

同一段時間定下、沒有改程式的：與平台無關的測試不限定在 Ubuntu 跑（裁定 90）；`.claude/agents` 的定義維持不動（裁定 92）；畫面上的指令文字維持明文，遮罩只在匯出端（裁定 93）。

## 12 月 9 日之後合併的工作

這些從 `v0.20.0-rc.1` 起就在候選版裡。沒有一項在真實視窗或實機上驗收過，除非該列另外寫明。

| 工作 | 操作者現在會看到什麼 | 來源 |
|---|---|---|
| 瀏覽器背景流量 | HTTP 頁說明有多少流量看起來是瀏覽器自己發的，可逐項或全選加入排除，預設不勾。設定頁說明自己的瀏覽器會帶進什麼。 | [#58](https://github.com/guan4tou2/REDLOG/pull/58)–[#61](https://github.com/guan4tou2/REDLOG/pull/61) |
| 擷取看不到什麼 | README、操作者手冊與設定 ▸ 瀏覽器與 HTTP 擷取列出 HTTP 擷取的限制。連線監控的警示寫出讀取間隔。 | [#70](https://github.com/guan4tou2/REDLOG/pull/70)、[#71](https://github.com/guan4tou2/REDLOG/pull/71) |
| 終端機 hook | 指令碰到排除的目標時，下一個提示字元會說明。bash 的 `PROMPT_COMMAND` 在提示字元以外被換掉後仍繼續記錄。 | [#57](https://github.com/guan4tou2/REDLOG/pull/57)、[#63](https://github.com/guan4tou2/REDLOG/pull/63) |
| 交付 | 一道指令開啟的工作階段，隨那道指令一起扣下。`curl -u` 連寫的帳密會被認成憑證。 | [#64](https://github.com/guan4tou2/REDLOG/pull/64)、[#50](https://github.com/guan4tou2/REDLOG/pull/50) |
| 儀表板與來源 | 問題面板用狀態列的詞與數字。AI 來源選單列出專案實際有的來源。擷取頁的指令列不再同時顯示「未安裝」與「執行中」。 | [#68](https://github.com/guan4tou2/REDLOG/pull/68)、[#66](https://github.com/guan4tou2/REDLOG/pull/66)、[#56](https://github.com/guan4tou2/REDLOG/pull/56) |
| 效能與平台 | Windows 讀 DNS 解析器不再每 30 秒起一個 PowerShell。HUD 的外洩警示改用計時器。 | [#54](https://github.com/guan4tou2/REDLOG/pull/54)、[#51](https://github.com/guan4tou2/REDLOG/pull/51) |
| 更新檢查 | 執行候選版的機器會被告知有正式版，不會被告知已是最新。rc.1 與 rc.2 不會被提示下一個候選版；這一點在 2026-12-11 改了（裁定 98），從 rc.2 之後的候選版起生效。 | [#72](https://github.com/guan4tou2/REDLOG/pull/72) |
| API | 每次讀 JSON 本文都重新確認專案。 | [#55](https://github.com/guan4tou2/REDLOG/pull/55) |

## 12 月 7 日以前合併的工作

這張表是 12 月 7 日在舊 repository 的 `2a00fd86` 核對的。表裡的 PR 都是舊編號。

| 工作 | 操作者現在會看到什麼 | 證據與界線 |
|---|---|---|
| 交付判斷（077） | 匯出與對應 API 讀取使用交付判斷，待確認的紀錄可在匯出畫面分組回答。舊專案的「不匯出」決定在升級時轉為鏈上註記。 | [切換與驗收條件](records/2026-12-05/DECISIONS.md)。沒有設定範圍時，擷取列會被扣下，標記與系統列依 FR-021 處理。舊 #1029。 |
| 書籤與證據 | 證據頁的數字可連到對應內容。舊書籤轉為活動紀錄中的上鏈標記，保留原欄位與建立時間，另記遷移時間。修訂跟隨原標記的交付決定。 | 舊 #1043、#1044、#1045。[遷移與移除項目](records/2026-12-06/DECISIONS.md)。 |
| 交付遮蔽（077） | 12 月 7 日的草稿（舊 #1058）列的範圍：JSON、NDJSON、時間軸、HAR、事件清單與搜尋、本文下載及終端機回放的遮蔽；四種檔案的匯出預覽有欄位數與明細，證據包預覽可逐項排除無法遮蔽的附件；專案與全機排除規則、建立規則時的舊紀錄補標、加鹽雜湊稽核。 | 程式已在 `main`（[`src/core/delivery/`](../src/core/delivery)，遮蔽有匯出規劃與 API 兩個呼叫端）。左欄的範圍沒有逐項重新核對。草稿當時寫明 Q32 的資料遷移與舊入口退役隨 Bundle v5 切換。[驗收與限制](../specs/077-personal-content-and-delivery/verification.md)、[進度與限制](records/2026-12-07/DECISIONS.md) |
| 來源與操作介面 | 開啟專案時不再自動啟動 HTTP 代理，啟用擷取或開啟擷取瀏覽器才啟動。AI 來源可在來源列安裝。首次開過時間軸後，來回切頁會保留該頁。 | 舊 #1042、#963、#951。 |
| 時間軸指令區間（078） | 每個終端機有自己的指令軌，可選取區間。S1–S3 已合併，S4 尚有結束時間不完整時的呈現要補，S5 仍有驗收工作。 | [逐項任務](../specs/078-timeline-command-intervals/tasks.md)。正式狀態為 Draft。舊 #835。 |
| 大型專案搜尋（079） | 開專案後分批重建本文索引，期間可搜尋已完成的部分，畫面顯示追趕進度。 | macOS 上 117 MB 測資分成 63 批，最長一批 86 ms。原 Windows 11 機器的停頓門檻仍待實測，正式狀態為 Implemented。[量測與未執行項目](../specs/079-body-index-catch-up-in-slices/verification.md) |

## 持續追蹤的驗收

- **候選版三平台驗收**：`v0.20.0-rc.3` 在 macOS、Windows 11 與 Kali 上安裝並走完 [Release smoke](RELEASE-SMOKE-TEST.md)。簽章與公證這一輪不做。[#1](https://github.com/guan4tou2/REDLOG/issues/1) · [#12](https://github.com/guan4tou2/REDLOG/issues/12)
- **擷取完整性（071）**：三種寫入入口產生一致的事件，能記錄目標如何決定。保留期清理與匯出流程的部分寫入點已移到共用入口，其餘群組在 T037 逐項追蹤。[071 任務](../specs/071-event-provenance-and-ingestion-contract/tasks.md)。舊 #798。
- **終端機 hook**：沒有開啟專案時已減少轉送程序的成本，macOS 的 Bash 3.2 中斷後續錄也已有修正（舊 #914、#982）。仍開放的項目包括錄製時的指令延遲、WSL 停錄判斷與真人操作驗證。[WSL #36](https://github.com/guan4tou2/REDLOG/issues/36) · [總入口 #35](https://github.com/guan4tou2/REDLOG/issues/35)
- **大型專案效能**：開啟、時間軸捲動與匯出在原 Windows 11 機器上的量測。[#19](https://github.com/guan4tou2/REDLOG/issues/19)

## 對照舊版本

- 12 月 7 日以前的狀態頁、舊候選的雜湊、安裝冒煙結果與本體索引 v11 的完整量測，在舊 repository 的 `2a00fd86`。那個 commit 在這個 repository 查不到；搬遷當天留在擁有者機器上的備份見[搬遷紀錄](records/2026-12-09/REPO-MIGRATION.md)。
- 查某項行為的決定日期、當時查過的平台及限制，從[日期紀錄索引](records/README.md)進入。跨平台工作流程的驗收分別記在 [062 原生操作驗收](../specs/062-recording-workflow-consolidation/manual-acceptance.md)與 [064 資料契約驗收](../specs/064-recording-first-workspace/contract-acceptance.md)。
