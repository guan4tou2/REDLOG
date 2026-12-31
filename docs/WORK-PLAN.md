# 後續工作計畫

> **狀態**：current
>
> **範圍**：近期工作順序、相依性與待決策項目。已交付的行為與驗證版本見[目前狀態](CURRENT-STATUS.md)。
>
> **核對範圍**：2026-12-31 依 `main@1a74ea7c` 更新「近期順序」的支柱 3、支柱 4 與收尾（#345–#487）；其他段落沒有重新核對。2026-12-26 依 `main@3ba31e41` 在「近期順序」寫明各支柱已合併與剩下的部分（#277–#344）。2026-12-25 依 `main@b89049cc` 把已合併的項目移出待做：專案備份與還原、開啟時完整性檢查、封存的第一部分、077 Phase 3／4 的 Bundle v5、T055、Phase 10、#96、`Timeline.tsx` 拆分，並加上「近期順序」一節；同日依擁有者的四支柱裁定改寫該節，列出不做與暫緩的項目（含同日砍除的 de-confliction 對帳匯出）。2026-12-12 新增桌面介面與本機資料保護。其餘工作沿用 2026-12-07 依 `main@2a00fd86` 的 Spec 077 修訂 S47、S48、S55、S56、各規格任務與 GitHub 追蹤單整理的順序。2026-12-23 只核對了 #96、#102、#105 三處的狀態。2026-12-10 只改了 issue 編號與連結（[2026-12-09 的搬遷](records/2026-12-09/REPO-MIGRATION.md)之後舊編號指向別張）。
>
> **這一頁是唯一的工作順序。** 舊 #488（新 #13）曾自稱唯一的 roadmap，2026-12-10 關閉（[裁定 65](records/2026-12-10/DECISIONS.md)）。

## 近期順序

[總待辦](records/2026-12-24/MASTER-BACKLOG.md)在 2026-12-25 依擁有者的裁定改成四根支柱：所有工作只服務「錄得完整」與「不用手動記筆記」。逐項的範圍與驗收寫在那份紀錄。這裡只列順序與追蹤單；項目做完就從這裡移到[目前狀態](CURRENT-STATUS.md)。

| 順序 | 工作 | 追蹤 |
|---|---|---|
| 收尾 | 關閉已完成的 issue、清掉已合併的 worktree。AI 逐字稿的兩段式交付與關聯已合併（[#271](https://github.com/guan4tou2/REDLOG/pull/271)、[#296](https://github.com/guan4tou2/REDLOG/pull/296)、[#278](https://github.com/guan4tou2/REDLOG/pull/278)、[#299](https://github.com/guan4tou2/REDLOG/pull/299)）；HUD 閃爍的兩個 PR 已合併（[#223](https://github.com/guan4tou2/REDLOG/pull/223)、[#226](https://github.com/guan4tou2/REDLOG/pull/226)），#37 量測後由擁有者同意關閉 | [#37](https://github.com/guan4tou2/REDLOG/issues/37)、[#14](https://github.com/guan4tou2/REDLOG/issues/14)、[#15](https://github.com/guan4tou2/REDLOG/issues/15) |
| 支柱 1：被動擷取完整、不卡頓 | shell hook 熱路徑低於 10 ms；來源缺口、容量與重送的誠實契約；HTTP 背景雜訊；能在單元測試驗的跨平台缺陷。已合併：三種 shell 的 outbox 與 sender、bash 不 fork 讀歷史（[#295](https://github.com/guan4tou2/REDLOG/pull/295)、[#300](https://github.com/guan4tou2/REDLOG/pull/300)、[#301](https://github.com/guan4tou2/REDLOG/pull/301)），缺口契約與檔案監看（[#298](https://github.com/guan4tou2/REDLOG/pull/298)，其餘來源在 [#297](https://github.com/guan4tou2/REDLOG/issues/297)），定期截圖（[#319](https://github.com/guan4tou2/REDLOG/pull/319)），[#36](https://github.com/guan4tou2/REDLOG/issues/36) 與 [#101](https://github.com/guan4tou2/REDLOG/issues/101) 的程式修正（[#308](https://github.com/guan4tou2/REDLOG/pull/308)、[#309](https://github.com/guan4tou2/REDLOG/pull/309)），bash 指令分類與指令結束的對應（[#329](https://github.com/guan4tou2/REDLOG/pull/329)、[#339](https://github.com/guan4tou2/REDLOG/pull/339)），內建終端機錄影範圍與回放的三項修正（[#334](https://github.com/guan4tou2/REDLOG/pull/334)、[#340](https://github.com/guan4tou2/REDLOG/pull/340)、[#341](https://github.com/guan4tou2/REDLOG/pull/341)，[#328](https://github.com/guan4tou2/REDLOG/issues/328)）。待做：#25 的 10 ms 驗收、HTTP 背景雜訊、其餘跨平台缺陷 | [#25](https://github.com/guan4tou2/REDLOG/issues/25)、[#4](https://github.com/guan4tou2/REDLOG/issues/4)、[#38](https://github.com/guan4tou2/REDLOG/issues/38)、[#36](https://github.com/guan4tou2/REDLOG/issues/36)、[#39](https://github.com/guan4tou2/REDLOG/issues/39)、[#97](https://github.com/guan4tou2/REDLOG/issues/97)、[#101](https://github.com/guan4tou2/REDLOG/issues/101)、[#102](https://github.com/guan4tou2/REDLOG/issues/102) |
| 支柱 2：90 秒開箱 | 唯讀偵測 shell、tmux、Burp／Caido、AI 工具，接上既有的一鍵接入；擷取項目分三層呈現。不新增多頁精靈。程式已合併（[#324](https://github.com/guan4tou2/REDLOG/pull/324)、[#325](https://github.com/guan4tou2/REDLOG/pull/325)、[#330](https://github.com/guan4tou2/REDLOG/pull/330)），待實機走查 | [#177](https://github.com/guan4tou2/REDLOG/issues/177)（只收被動偵測） |
| 支柱 3：隔天寫報告 | 重查詢與匯出移到 worker；唯讀匯入並驗證他人的紀錄包；四項核心設定；AI session 匯出 Markdown 與證據釘選；UI v2 改成三個主視圖（[規格](records/2026-12-25/UI-V2-REDESIGN-SPEC.md)）。已合併：Activity 讀取與即時批次（[#312](https://github.com/guan4tou2/REDLOG/pull/312)、[#313](https://github.com/guan4tou2/REDLOG/pull/313)）、AI session 匯出 Markdown（[#317](https://github.com/guan4tou2/REDLOG/pull/317)）、證據釘選的儲存層（[#322](https://github.com/guan4tou2/REDLOG/pull/322)，介面在 [#421](https://github.com/guan4tou2/REDLOG/pull/421)）、HTTP body 上限與遮蔽字詞設定（[#327](https://github.com/guan4tou2/REDLOG/pull/327)、[#343](https://github.com/guan4tou2/REDLOG/pull/343)）、驗證器拒絕重複 key（[#316](https://github.com/guan4tou2/REDLOG/pull/316)，唯讀匯入的前置）、清理待辦標記與其 Markdown 清單（[#331](https://github.com/guan4tou2/REDLOG/pull/331)，規格 081）、UI v2 外殼（[#320](https://github.com/guan4tou2/REDLOG/pull/320)，四個 PR 的第一個）。其後合併：UI v2 其餘部分與簡化（[#346](https://github.com/guan4tou2/REDLOG/pull/346)、[#433](https://github.com/guan4tou2/REDLOG/pull/433)、[#431](https://github.com/guan4tou2/REDLOG/pull/431)、[#483](https://github.com/guan4tou2/REDLOG/pull/483)、[#484](https://github.com/guan4tou2/REDLOG/pull/484)、[#485](https://github.com/guan4tou2/REDLOG/pull/485)、[#486](https://github.com/guan4tou2/REDLOG/pull/486)）、唯讀匯入與重新匯出（[#451](https://github.com/guan4tou2/REDLOG/pull/451)、[#463](https://github.com/guan4tou2/REDLOG/pull/463)、[#467](https://github.com/guan4tou2/REDLOG/pull/467)、[#478](https://github.com/guan4tou2/REDLOG/pull/478)、[#482](https://github.com/guan4tou2/REDLOG/pull/482)）、operator ID、API 連接埠與 token 輪換（[#348](https://github.com/guan4tou2/REDLOG/pull/348)、[#349](https://github.com/guan4tou2/REDLOG/pull/349)、[#411](https://github.com/guan4tou2/REDLOG/pull/411)）、本文索引改由 worker 寫入（[#410](https://github.com/guan4tou2/REDLOG/pull/410)）。待做：單檔 `.redlog` 匯出、含多個 engagement 的紀錄包、目標頁的服務清單、HTTP 單筆詳情改用共用 Inspector（以上見[總待辦](records/2026-12-24/MASTER-BACKLOG.md) C3.2、C3.4）、在 Electron 實機量 20 萬筆專案 | [#19](https://github.com/guan4tou2/REDLOG/issues/19)／[#23](https://github.com/guan4tou2/REDLOG/issues/23) |
| 支柱 4：專案 harness、文件、三平台發版 | `redlog-cli` 唯讀查詢與 skill；事故回顧索引；本機 API 複檢；測試分軌；文件與 wiki 統一；候選版實機走查。已合併：`redlog-cli` 唯讀查詢（[#310](https://github.com/guan4tou2/REDLOG/pull/310)）、事故回顧索引（[#289](https://github.com/guan4tou2/REDLOG/pull/289)）、loopback API 拒絕網頁請求（[#284](https://github.com/guan4tou2/REDLOG/pull/284)）、測試分軌（[#281](https://github.com/guan4tou2/REDLOG/pull/281)）、文件統一（[#280](https://github.com/guan4tou2/REDLOG/pull/280)、[#285](https://github.com/guan4tou2/REDLOG/pull/285)、[#286](https://github.com/guan4tou2/REDLOG/pull/286)、[#287](https://github.com/guan4tou2/REDLOG/pull/287)、[#288](https://github.com/guan4tou2/REDLOG/pull/288)、[#332](https://github.com/guan4tou2/REDLOG/pull/332)）、rc.4 人工驗收清單（[#336](https://github.com/guan4tou2/REDLOG/pull/336)，[清單](records/2026-12-26/RC4-SMOKE.md)）。`v0.20.0-rc.4` 已發行，還沒有實機結果。待做：發行 `v0.20.0-rc.5`、三平台走查（[清單](records/2026-12-31/RC5-SMOKE.md)） | [#1](https://github.com/guan4tou2/REDLOG/issues/1)、[#12](https://github.com/guan4tou2/REDLOG/issues/12)、[#22](https://github.com/guan4tou2/REDLOG/issues/22)、[#28](https://github.com/guan4tou2/REDLOG/issues/28)、[#111](https://github.com/guan4tou2/REDLOG/issues/111)、[#163](https://github.com/guan4tou2/REDLOG/issues/163)、[#265](https://github.com/guan4tou2/REDLOG/issues/265) |

**不做**（不是延後）：反白文字的解碼氣泡、兩筆 HTTP 往返的並排 diff、AI 範圍的主動攔截（`PreToolUse` 阻擋）、外掛 registry 與更新器（含 Trust Diff 回滾）、獨立的攻擊階段標籤、藍隊 de-confliction 對帳表與 Ghostwriter JSON、授權測試時間窗（RoE）、截圖後強制標註。**暫緩到 v1.0 之後**：[#179](https://github.com/guan4tou2/REDLOG/issues/179) Phase 2/3（`ProjectSession` 全面改寫、`src/core/` 搬目錄、單一 `events` 表、`redlogd`）、OTLP 接收器、常駐 MCP server、多操作員 bundle 合併（[#133](https://github.com/guan4tou2/REDLOG/issues/133)）、RFC 3161 時間戳。理由見總待辦 §三。

## 桌面介面與本機資料保護

**共用元件驗收**　[Chromium 驗收與前後對照](../visual/README.md)已涵蓋焦點、對話框、空狀態、外觀與關於頁。五組 macOS 基準畫面搭配雙語、四級縮放、兩種密度與五組視窗尺寸。觸控、強制色彩與慢速回應採模擬。[#107 的三平台控制項驗收](https://github.com/guan4tou2/REDLOG/actions/runs/48994395999)與 [Ubuntu Electron 首頁驗收](https://github.com/guan4tou2/REDLOG/actions/runs/48994395934)已通過。安裝版實機驗收仍由 #12、#111 追蹤。§25.4 已記錄的 quiet 邊框與欄位圓角分歧保留供裁定。

2026-12-13 依 `main@018640c6` 核對桌面介面。以下優先序只用於桌面改善，原有版本與跨規格順序維持在下節。「已改」指已有實作，原生驗收與發版另計。

沿用[產品原則](design/DESIGN-PRINCIPLES.md)及[介面規範](UIUX-STANDARD.md) §3、§25、§26。[DESIGN.md](../DESIGN.md) 是摘要。先檢查操作者能否認出目前專案、預判變更影響、從失敗回到原處。保留專案選擇器、設定首頁與單欄詳情、關於、既有確認框。移除重複的載入文字與搜尋結果，避免另設健康儀表板、復原精靈或第二組設定。

| 順序 | 使用情境與驗收 | 進度與下一步 |
|---|---|---|
| P0.1 初次開啟與復原 | 初次使用、載入中、空清單與讀取失敗有不同狀態。索引異常不能覆蓋為空。還原前可取消，確認時重新核對備份，保留受損原件。 | 已改。完整專案備份與還原已合併（[#258](https://github.com/guan4tou2/REDLOG/pull/258)，073 T056）：只備份已關閉的專案，還原前驗 manifest、雜湊與空間，寫到新資料夾。原生驗收另計。 |
| P0.2 儲存與異常中斷 | 選擇器及主視窗在顯示時每分鐘檢查，回到視窗時重查。低於 1 GiB 只警告，無法取得時顯示未知，不把讀取失敗算成 0。 | 已改空間提醒與索引原子寫入。門檻為本輪採用的提醒值。開啟時的資料庫檢查、索引 REINDEX 與復原到複本已合併（[#261](https://github.com/guan4tou2/REDLOG/pull/261)、[#267](https://github.com/guan4tou2/REDLOG/pull/267)，073 T058、T059）。待做：非正常結束的紀錄與補寫（[073 FR-033](../specs/073-project-runtime-and-setting-scopes/spec.md)，T050、T051）。 |
| P0.3 設定與專案隔離 | 編輯後立即返回、寫入中改回原值、失敗再進入、同欄位另有更新，以及切換專案，均不可默默遺失或跨專案套用。遇衝突由使用者選保留哪個值。 | 已改。失敗草稿限本次執行期間。依 [064 FR-031、040、043](../specs/064-recording-first-workspace/spec.md) 驗收。程序遭強制終止後復原草稿另計。 |
| P0.4 隱私與不可逆操作 | 移除遮蔽規則前明示影響，取消不寫入。診斷預設收合，複製內容等同本機預覽，開啟回報表單不帶診斷。 | 已改。診斷只組合固定欄位與套件內程式位置，不帶原始錯誤訊息。專案刪除保留確認，同名以資料夾 ID 辨識。完整附件涵蓋、例外及實際產物的比對沿用 [077 驗收](../specs/077-personal-content-and-delivery/verification.md)。 |
| P1.1 找回專案 | 由最近使用或搜尋定位，辨別同名項目。改名失敗能保留輸入重試。空間量測失敗不冒充零。 | 已改。沿用最近使用排序，暫緩置頂與獨立歷史頁。容量分類、搬移與最近完整備份時間待有可靠資料來源後再提供。 |
| P1.2 封存與歷史 | 封存與取消封存只對已關閉專案操作，封存後讀取不得寫回資料、設定或執行清理。 | 部分。封存標記與唯讀開啟已合併（[#255](https://github.com/guan4tou2/REDLOG/pull/255)）。073 T052 其餘部分、關閉時取消匯出（T053）與唯讀專案的匯出（T054）待做，依 [073 US6、FR-031–032](../specs/073-project-runtime-and-setting-scopes/spec.md)。只隱藏編輯按鈕無法驗收。 |
| P1.3 設定與清理 | 首頁區分專案、本機及混合範圍。搜尋略過暫時狀態。可單獨恢復自動密度，或預覽後重設本機版面。 | 部分。已完成版面重設、取消、失敗回復與重試。若清除密度與回寫縮放都失敗，重開後仍能讀到原倍率。暫緩一鍵全部重設。大量清理前仍需列明範圍、期間、筆數、附件影響及不可回復項目，取消後資料不變。 |
| P1.4 維護與回報 | 關於頁區分未查、檢查失敗、無更新與不可用，重試不重複提交。錯誤回報可先在本機確認內容。 | 已改失敗與重試。日誌設定讀寫與顯示資料夾失敗各自處理。版本與建置資訊沿用既有入口。平台相容性、離線安裝、解除安裝後資料保留與移除仍需各平台實機核對。 |
| P1.5 隱私複核 | 在既有預覽核對附件清單、排除項、版本與實際結果，失敗不留下可誤認為完成的紀錄。 | 部分。已改規則移除與診斷。其餘依下節處理，版本歷史不重複保存私人原文。 |
| P2 操作細節 | 鍵盤返回與焦點、長名稱、窄窗、高縮放、捲動、複製失敗、耗時操作進度與取消皆可辨識。 | 外觀及關於支援搜尋別名、常用英文拼字容錯和鍵盤返回。三處儲存位置共用收合、換行、捲動與複製。維持作業系統減少動態效果偏好。其餘頁面、跨頁長任務一致性待驗收。 |

依 [068 邊界條件](../specs/068-project-picker-search-scope/spec.md)，清單讀取失敗且沒有可用資料時以重試為主。成功讀到空清單時隱藏搜尋框，以建立專案為主。已有專案但篩選結果為零時保留搜尋框和清除入口。原 064 FR-040 的五分類與 UX-003 的三區決議不一致，已將規格對齊現行決議。

**本輪驗收**　隔離測試涵蓋索引損壞、過期備份、寫入失敗、設定衝突、跨專案通知、診斷及雙語介面。Chromium 以合成資料與模擬橋接操作繁中 800 × 500、英文 1280 × 800，另以兩語系 390 px 窄窗測試。已驗證取消及還原、改名重試、低空間警示消退、設定重試與衝突選擇、搜尋返回焦點、更新狀態重讀、診斷複製與空白回報網址。窄窗與模擬橋接不涵蓋行動裝置或原生 Electron。發版前仍需在隔離資料目錄驗證跨程序關閉、重新啟動及作業系統權限。

**追加驗收**　以同一組 Chromium 視窗測試重設取消、模擬密度清除失敗、重試、重新載入及保留其他偏好。英文 390 px 視窗曾因浮動錯誤蓋住複製按鈕而無法重試，改成就地顯示後，四組視窗均可重試複製和開啟空白表單。測試使用模擬剪貼簿及瀏覽器開啟介面，沒有送出資料。

**重開後的版面**　在隔離 Chromium 設定檔中，以 800 × 500 和 390 × 500 視窗操作「外觀與語言」。模擬清除密度及縮放回寫都被拒絕後，關閉瀏覽器並以唯讀儲存區重開，仍顯示 140%。恢復寫入後重試，重開確認為 100%、自動密度、繁中與 UTC。另以 [元件測試](../test/general-display-preferences.test.tsx) 驗證過期暫存不覆蓋新選擇。範圍限於本機版面，未測 Electron 主程序、作業系統實際權限或斷電。

**桌面複驗**　以合成資料驗證四種視窗的設定、路徑及診斷流程，共 12 組。涵蓋關鍵字誤植、輸入與選擇、返回焦點、收合、讀取失敗重試、長路徑、複製錯誤及減少動畫。800 × 500、140% 縮放曾出現路徑按鈕超出容器，已修正並核對按鈕邊界。計時器、隱藏分頁與不重複讀取另由元件測試驗證。

## 交付遮蔽

搬遷前的草稿 PR（舊 #1058）已完成四種檔案格式與一般 API 讀取的遮蔽，並補上欄位預覽、附件標示與 Q35 的插件限制。正式狀態見[目前狀態](CURRENT-STATUS.md)，測試與剩餘切片見 [077 驗收](../specs/077-personal-content-and-delivery/verification.md)及[任務](../specs/077-personal-content-and-delivery/tasks.md)。

| 順序 | 剩餘工作 | 驗收重點 |
|---|---|---|
| 1 · 077 Phase 2 | 驗收完整交付流程與跨平台結果。T104 已依用途分組，樣本有 2 列誤分。 | 預覽、輸出與快捷鍵使用同一判定。通過所有出口的政策原文與鹽檢查，樣本誤分至多 20 列。 |
| 2 · 072／074 | 已建立區間宣告與 SQLite 重建核心。目標彙總已移到唯讀 worker。已補齊種類登記表與兩份附檔的產生邏輯。仍需串接區間查詢。 | 074 T056 的區間重建可對任一有序子集執行。兩份附檔均只使用交付後的資料。 |
| 3 · 077 Phase 3／4 剩餘 | Bundle v5 已是預設，App 內與 Python 驗證器都讀 v5，遮蔽列與驗證器核對已合併（[#212](https://github.com/guan4tou2/REDLOG/pull/212)、[#216](https://github.com/guan4tou2/REDLOG/pull/216)、[#218](https://github.com/guan4tou2/REDLOG/pull/218)、[#224](https://github.com/guan4tou2/REDLOG/pull/224)）。[077 任務](../specs/077-personal-content-and-delivery/tasks.md)的 T041、T043、T044、T050、T051 仍未勾選，需逐項對帳是已做未勾還是未做。 | TypeScript、Python 用同一份向量核對連結、計數、遮蔽替代值與附檔一致性。 |
| 4 · 驗收 | 以 Electron 與支援本機 socket 的環境驗證實際匯出及 API。 | 驗證實際視窗、預覽與產物一致，並確認三個平台的 CI。 |

## 其他工作如何接續

| 工作 | 依賴與下一個可查驗的結果 |
|---|---|
| Windows 介面 [#102](https://github.com/guan4tou2/REDLOG/issues/102) | 鍵盤焦點與繁中按鈕文案已分別合併至 [#107](https://github.com/guan4tou2/REDLOG/pull/107)、[#120](https://github.com/guan4tou2/REDLOG/pull/120)。[#105](https://github.com/guan4tou2/REDLOG/pull/105) 於 2026-12-22 合併，安裝版驗收另見 [#111](https://github.com/guan4tou2/REDLOG/issues/111)。 |
| 擷取完整性（071）與後續架構（072–076） | 071 的直接寫入遷移先按 T037 的檔案群對帳。T038／T039 收斂寫入契約。074 承接讀取工作執行緒，076 的擴充功能讀取等待 077 遮蔽前提。跨規格配對沿用[規格索引](../specs/README.md)與 [071 任務](../specs/071-event-provenance-and-ingestion-contract/tasks.md)。 |
| 名稱與位址（077 Phase 5） | SSH 跳轉與工作階段目標已驗收。續做直接連線位址、時間化名稱對應及範圍分類，再驗證目標頁與交付一致。 |
| 範圍匯入／匯出 | 077 Phase 10 已合併：範圍版本存在鏈上，交付依事件當時的範圍，manifest 寫出版本（[#244](https://github.com/guan4tou2/REDLOG/pull/244)、[#246](https://github.com/guan4tou2/REDLOG/pull/246)、[#248](https://github.com/guan4tou2/REDLOG/pull/248)、[#251](https://github.com/guan4tou2/REDLOG/pull/251)）。Burp／Caido 範圍匯入已合併（[#185](https://github.com/guan4tou2/REDLOG/pull/185)、[#262](https://github.com/guan4tou2/REDLOG/pull/262)），Caido 的實機驗證見 [#265](https://github.com/guan4tou2/REDLOG/issues/265)。[優先順序原文](records/2026-11-13/DECISIONS.md) |
| 時間軸（078） | S4 補只有開始事件、限定時間、資料尚未載完或讀取失敗時的呈現。S5 的介面規格已核可，術語已補齊，待 e2e 與效能量測。[078 任務](../specs/078-timeline-command-intervals/tasks.md)。`Timeline.tsx` 的狀態與元件已在 [#198](https://github.com/guan4tou2/REDLOG/pull/198)–[#227](https://github.com/guan4tou2/REDLOG/pull/227) 拆出（[#179](https://github.com/guan4tou2/REDLOG/issues/179)），檔案由約 2,700 行降到 1,334 行；剩餘的 live buffer 與 JSX 在 Tier 0。 |
| 首次使用與 shell 擷取 | 12 月 1 日已處理八張決定單的方向。[#35](https://github.com/guan4tou2/REDLOG/issues/35)（舊 #874）是總入口，各子單留言記部分完成項。例：#24（舊 #855）沒有重現也沒有原始指令，2026-12-10 已關閉；#36（舊 #878）留有 shell 停錄後的狀態回報與原生驗收。[決定紀錄](records/2026-12-01/DECISIONS.md) · [#24](https://github.com/guan4tou2/REDLOG/issues/24) · [#36](https://github.com/guan4tou2/REDLOG/issues/36) |
| 效能與原生驗收 | 079 待在原 Windows 11 主機、以原專案副本量測單次停頓是否在 1 秒內。大型專案整體操作另由 [#19](https://github.com/guan4tou2/REDLOG/issues/19) 追蹤（舊 #660 併入舊 #587，即 #19）。[Windows 19.8 萬事件量測](records/2026-11-13/PERF-660-WINDOWS-198K.md)已收錄。冷啟動、取消及切換專案仍由 #19 追蹤，兩項停頓複測見 [#23](https://github.com/guan4tou2/REDLOG/issues/23)。安裝與錄製流程按候選版本、平台在 [062](../specs/062-recording-workflow-consolidation/manual-acceptance.md)、[064](../specs/064-recording-first-workspace/contract-acceptance.md) 回填實測證據。[079 驗收](../specs/079-body-index-catch-up-in-slices/verification.md) · [跨平台總單 #12](https://github.com/guan4tou2/REDLOG/issues/12)（舊 #457） |

其餘工作按[開放 issue](https://github.com/guan4tou2/REDLOG/issues?q=is%3Aissue%20is%3Aopen)查詢。2026-12-09 逐張盤點了當時的 53 張：各自還剩什麼、建議的處理順序與待回答的事在[開啟中的 issue：盤點與改善計畫](records/2026-12-09/ISSUE-PLAN.md)；順序定案後寫回本頁。10–11 月的批次、19 張 issue 當時的歸屬，以及 062／064 驗收分工，保存在整理前的計畫（舊 repository 的 `2a00fd86`）；那個 commit 在這個 repository 查不到。
