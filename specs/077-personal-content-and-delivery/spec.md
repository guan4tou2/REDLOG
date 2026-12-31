# Feature Specification: 交付邊界與內容生命週期

**Feature Branch**: `spec/077-personal-content-and-delivery`（目錄名保留；「私人內容」一詞已依修訂 S4 取消）
**Created**: 2026-11-13
**Status**: Draft
**Input**：擁有者 2026-11-13 的裁定（R1–R13，見下表，本規格不重開）；同日深夜的架構決策 [DECISIONS §12](../../docs/records/2026-11-13/DECISIONS.md)「完整擷取、事後歸屬、交付時判斷」（R14–R22，修訂 S1–S8）；[2026-11-13 的決定](../../docs/records/2026-11-13/DECISIONS.md)（§4 標記與匯出、§5「戰利品偵測作為遮蔽引擎的輸入」）；[根因審查](../../docs/records/2026-11-12/ROOT-CAUSE-REVIEW.md) §4（「清除已保存事件的內容」「私人內容」「個人流量規則」）；根因報告 [11 隱私與資料保護](../../docs/records/2026-11-12/root-cause/11-privacy-and-data-protection.md)（B 的 18 條路徑與 12 處不一致、F、G）與 [10 擷取種類與呈現](../../docs/records/2026-11-12/root-cause/10-capture-kinds-and-presentation.md)（`personalDomains` 的丟棄、問題 3）；`docs/UIUX-STANDARD.md` §26；Spec 071（契約、O11、O16、O18、FR-010、FR-130–134）、072（角色、家族、閱讀器）、074（讀取契約、投影）、075（狀態讀數、每個 shell 一列）、076（Exporter、L0／L2 讀取、FR-072、Q4）。

> 本檔只寫可觀察的行為與對外契約。模組邊界、資料形狀、群組演算法、名稱解析的分析、被否決的做法、程式碼現況與 gate 的實作在 [plan.md](plan.md)；執行順序與刪除清單在 [tasks.md](tasks.md)。Spec 076 FR-072 稱之為「後續的『交付邊界與內容生命週期』規格」的，就是本規格。

## 決策與範圍

### 已決議（擁有者，2026-11-13；本規格不重開）

| # | 裁定 | 落點 |
|---|---|---|
| R1 | 「不能因為工具來改變原本使用者的習慣」：操作者工作時，任何 RedLog 專屬的東西都不是必要的——不加前綴、不需記新指令、不改變他已經在打的東西的意思 | 全部 |
| R2 | 一個 shell 混著私人與攻擊指令。**主要**處理方式是「錄了但不交付」：事後、可撤回。記錄預設維持自動且完整 | A、B、E |
| R3 | 「不記錄」是次要且選用的：已決定的私人 shell；選用、設一次的機器層忽略清單；（評估並建議預設開關）遵循 shell 自己的歷史排除設定（前導空白、忽略樣式——絕不是「忽略重複」）。依規則略過的留下計數而不留內容，在狀態讀數看得到 | I |
| R4 | 清除內容是例外的第三層：明確、不可逆、在鏈上留下操作者清除了它的紀錄 | G |
| R5 | 交付只經一處：所有讓資料離開的路徑（CSV、JSONL、bundle、HAR、API 匯出、上傳 Exporter、擴充功能的 L0 讀取 API、L2 面板）套用同一個排除與同一個遮蔽；本規格是 Spec 076 Q4 與上傳外掛所依賴的「匯出套用遮蔽」前提 | E、F、H |
| R6 | UI 標準 §26：一頁一個主動作、不新增頁面、不加說明文字、活動紀錄的固定篩選列（指令｜HTTP｜AI｜檔案｜標記）不變；主視窗只有一個標記動作且以選取為錨；匯出只有一處、匯出的是目前看到的範圍 | D |
| R7 | **交付由範圍決定**（取代「可能私人」的推測）：與目標頁同一個關係，對指令、HTTP、AI 工具呼叫、帶目標的檔案都一樣。範圍內 → 直接交付；範圍外 → 直接處理；其餘 → 標示並在匯出時分組詢問；「以後一律」把答案變成規則；答案逐專案記住。明確的私人標示永遠優先於範圍；「交付」的答案也是可撤回的註記。指令類別與個人網域只當分組的鍵 | C |
| R8 | **不需要任何相容**：產品未發行。只規定目標設計；不遷移、不讀舊格式、不並存版本、沒有棄用期；被取代的機制刪除而不包裝。唯一的殘留：app 遇到它不理解的資料不得當掉 | 全部；tasks 的刪除清單 |
| R9 | **範圍外預設不交付**；操作者可改變：逐次匯出（「這次包含範圍外」）與逐列／逐組（明確的「交付」註記，可撤回） | C、D |
| R10 | **ssh 到目標機器**：在那裡做的事要被記錄並算是該目標的。開到範圍內主機的工作階段，它的互動紀錄（作為開啟它的那條指令的輸出）確定地承接工作階段的目標，作為範圍內交付 | C（FR-022） |
| R11 | **沒有任何隱私相關的終端機指令**：刪除 `redlog private` 與任何終端機的「清除／遺忘」指令；不定義標記私人、清除或隱私的終端機動詞。全部在 app 內：私人是來源列綁定控制項上的一個選擇；清除是對選取列的動作 | B、G、I |
| R12 | **遠端 hook 只裝在操作者自己的機器**（跳板、VPS），從不裝在客戶或目標機器上。所以進入目標的工作階段，紀錄只有互動紀錄；遠端 hook 的逐指令列只存在於操作者宣告為自己的主機 | C（FR-022）；071 的修改列在報告 |
| R13 | **形狀：不設計分開的功能**。個人標示、建議、遮蔽、扣下的檢視、上傳都不是各自的功能，而是**既有匯出面**上的選項與區段：包含什麼（範圍內／範圍外＋包含開關／待確認＋就地分組回答／個人）、遮蔽（帶數字、可查看）、格式、目的地（資料夾或已安裝的 Exporter）、一個主動作「匯出」。活動紀錄中的一個鍵只是餵進同一組數字；清除內容不屬於匯出，是一個列動作 | D；US1–US3、US6、US9 |

名稱與位址（K 段）的設計依擁有者的要求定案；其中「RedLog 自己查詢名稱」的預設開關列為 Q5。

> **Superseded（2026-11-13，修訂 S3、S4、S6）**：R2 的「私人與攻擊指令」改讀為「不該交付與該交付的事件」；R3 整列取消（S3、S6）；R7 的「明確的私人標示」改讀為「明確的不納入交付」、「個人網域」只剩分組鍵的歷史意義（`personalDomains` 已在刪除清單）；R11 中「私人是來源列綁定控制項上的一個選擇」取消（S3），其餘不變，且更簡單：沒有任何私人狀態需要動詞去設；R13 的「個人標示」「個人」改讀為「不納入交付」「已排除」。原文保留在上表。

### 已決議（擁有者，2026-11-13 深夜，DECISIONS §12；本規格不重開）

| # | 裁定 | 落點 |
|---|---|---|
| R14 | **三個階段**：擷取保存已啟用來源送來的全部事件，不以範圍過濾；審閱判定目標、歸屬與範圍狀態，允許未知與事後修正，不修改原始事件；交付依當下的政策選取、遮蔽並輸出，是**唯一**的交付判斷點。範圍描述授權範圍，是交付政策，不是擷取的過濾器 | L 段 |
| R15 | **五條不變條件**（原文見下表）必須寫明，各有 gate | L 段 FR-110–FR-114 |
| R16 | **範圍的歷史**：可以重新判定，不重新定義事件發生時的事實。分開回答四件事：當時做了什麼；事件發生時的範圍；現在的範圍；某次交付用了哪個範圍版本與哪些人工決定。一般交付以目前選定的範圍重新評估，保留歷史版本與變更時間；涉及授權合規時，要能查事件當時的授權狀態 | M 段 FR-115–FR-119 |
| R17 | 範圍外不等於無關，也不等於私人：`whoami`、`ip route`、DNS 查詢、建立代理連線可能沒有明確的範圍目標，卻是證據 | C 段；情境對照「擁有者的例子」；Q6 |
| R18 | **只有一套錄製流程**：取消私人終端機（連同它的終端機狀態、hook 分支與切換時的邊界處理）。不想被記錄時使用既有的暫停（Spec 071 FR-080–FR-084，本規格不重述） | 修訂 S3 |
| R19 | **「個人／私人」分類取消，改成中性的「不納入交付」**：同一個動作，可套用到任意事件或時間區間，不需要先判斷它是不是私人 | 修訂 S4 |
| R20 | **被排除交付的列照常可搜尋與檢視**，列上標示它不會被交付。所有已保存的事件都能搜尋、檢視與追溯 | 修訂 S5 |
| R21 | **三種操作各自獨立**：交付排除（列仍在本機，只是不交出去）、遮蔽（交出去的內容被替換）、清除原始內容（本機的內容真的消失，不可逆，鏈上留紀錄）。交付排除不保護已寫入本機的敏感資料；要讓它不存在，只有事前暫停或事後清除 | B、F、G 段 |
| R23 | **範圍外的 DNS 與樞紐建立列待確認**（Q6 (B)）：`dns` 種類與建立代理或跳板連線的指令，目標判為範圍外時改為待確認、依主機分組詢問；掃描、HTTP 等其餘範圍外的列仍預設不交付（R9）。代價（匯出時要回答的組變多）由擁有者接受 | FR-021、FR-022 第 4 項、FR-025 |
| R24 | **排除規則兩層都可設，預設這個專案**（Q7，擁有者提出的第三種）：套用到這台機器的所有專案要由操作者明確選擇 | FR-013、FR-020、FR-023 |
| R25 | **機器層排除規則遇到在目前專案範圍內的列 → 待確認**，並說明是哪一條規則與範圍相衝突；不由規則靜默扣下，也不由範圍靜默交付 | FR-004 (3b)、FR-112 |
| R26 | **「依事件當時的範圍交付」不出現在匯出面**（Q8 (A)）：只作為 API 與 CLI 的參數；閱讀器仍可查某一列當時是否在範圍內，每次交付記下所用的範圍版本 | FR-117、FR-118 |
| R22 | **優先順序**：Spec 071 擷取完整性 → 本規格的交付邊界 → 範圍版本與交付重新判定 → 匯入與匯出的操作體驗 | plan「順序」；tasks |

**R3 的另兩種「不記錄」一併取消**（擁有者確認，DECISIONS §12）：機器層忽略清單（FR-020 的 `action: skip`）與遵循 shell 的歷史排除（FR-082）是取消，不是暫緩（修訂 S6）。先由「只保留一套記錄流程」推得，之後單獨問過擁有者，答覆相同。

### 已決議（擁有者，2026-11-14，[DECISIONS §4–§5](../../docs/records/2026-11-14/DECISIONS.md)；本規格不重開）

| # | 裁定 | 落點 |
|---|---|---|
| R23 | **指令在交付時遮蔽**，寫入時不改指令文字：「指令只需要在輸出時遮蔽就好吧」；且不在本規格之前另做一版：「指令遮蔽要併入 Spec 077」 | F（FR-050 的指令列規則、FR-051） |
| R24 | **擴充機密偵測，讓它認得更多形式，歸本規格**；交付時的遮蔽用同一組規則，所以一併受益。（擁有者選了實作者列出的選項；選項文字是實作者寫的，見 DECISIONS §5） | F（FR-050 的規則集） |

R23、R24 沒有改變 F 段任何一條的文字：FR-050 已列出指令列的 `-p<值>`、`--password[= ]<值>`、URL userinfo，FR-051 已是交付時重掃。它們確認的是歸屬與時機。規則集要認得哪些工具的旗標，擁有者沒有被問到，留給 plan。

> **修訂（2026-12-03 深夜，S19）**：本節這兩列的編號與上一節的 R23、R24 重複，是 2026-11-14 寫入時的錯誤。不重新編號：`docs/records/2026-11-14/DECISIONS.md` 以「Spec 077 R23、R24」引用的是本節這兩列，本規格的 FR-004、FR-013、tasks T000、T023、T038 引用的是上一節的。本規格裡沒有加註的 R23、R24 指上一節的（範圍外的 DNS 與樞紐；排除規則兩層）；指本節這兩列時寫「R23（11-14）」「R24（11-14）」。上一段的「R23、R24」即後者。

2026-11-14 合併的範圍遮罩擴充（PR #778，DECISIONS §4「現在遮掉」）是過渡：它只在匯出時遮範圍外與未分類列的列舉欄位，Phase 1 以「範圍外預設不交付」取代（tasks 的刪除清單）。

### 已決議（擁有者，2026-12-03，[DECISIONS §2](../../docs/records/2026-12-03/DECISIONS.md)；本規格不重開）

| # | 裁定 | 落點 |
|---|---|---|
| R27 | **排除規則加入「工作目錄」這一種**。擁有者的話：「加入」；回答的問題是「規格 077 的排除規則要加入『工作目錄』這一種嗎？」。情境：在被記錄的終端機於私人專案的資料夾下 `git status`；只有可執行檔的規則時，「以後一律」會把工作專案的 `git` 一起排除 | FR-013、FR-020；US8 情境 9；修訂 S13 |

R27 的做法是實作者的（plan D29）：不新增第四種，把 `ai-path` 改成 `path`，同時比對 shell 指令的工作目錄與 AI 工作階段的工作路徑。問題組（FR-025，R7）不變。

### 已決議（擁有者，2026-12-03 晚，[DECISIONS §11](../../docs/records/2026-12-03/DECISIONS.md)；本規格不重開）

| # | 裁定 | 落點 |
|---|---|---|
| R28 | **排除規則在鏈上只留加鹽的雜湊**（Q9 (B2)）：每條排除規則一個隨機的鹽，鏈上寫 `sha256(鹽‖pattern)`；原文與鹽不交付。FR-003 的 `host` 選擇器比照；其他會交付的欄位也不得帶出原文 | FR-003、FR-024、FR-098；US8 情境 5、6、10；Edge Cases；修訂 S14 |
| R29 | **建立排除規則時，本專案既有的符合列由同一個動作另寫一列可撤回的批次註記**（Q10 (C)）。不加勾選；其他專案的既有列不動 | FR-020；US8 情境 11；修訂 S15 |
| R30 | **只有 `operator-excluded` 的列讓錄影整份不附**（Q11 (B)）：單筆的「不交付」、問題組的回答與任一層排除規則扣下的列。`out-of-scope` 與 `unanswered` 的列自己不交付，它所在的錄影照常交付；那些指令的文字仍在錄影裡，這是接受的代價 | FR-046；修訂 S16 |
| R31 | **HTTP 的一次往返一起扣下**：請求、回應與屬於同一次往返的列。一條 WebSocket 連線算一次往返：只標記其中一則訊息，整條連線都不交付 | FR-008；US3 情境 5、6；修訂 S17 |
| R32 | **AI 工具呼叫與它的結果一起扣下**。配對包含來源與工作階段的身分，不擴大到整個 AI 工作階段 | FR-008；US3 情境 7；修訂 S17 |
| R33 | **保留已經做的兩項**（[#992](https://github.com/guan4tou2/REDLOG/pull/992)）：撤回跟著整筆指令；指令的輸出列一併扣下 | FR-008；US3 情境 3、8；修訂 S17 |

擁有者的話：對「要把這些記為你的裁定嗎？」選「全部記為裁定」；對「操作者只標記其中一則訊息時，規格要寫成扣下什麼？」選「整條連線」。各項的文字出自第二十六份外部文件，協調者核對後提問；兩題的原文與選項在 DECISIONS §11。同一個回答也裁定：這一輪只改規格、驗收條件與紀錄，不寫程式；推導列維持本規格既有的寫法（Edge Cases、FR-022 第 5 項），不新增內容比對。

做法是實作者的（plan D30–D32），擁有者可以推翻：

- 「一筆操作」用既有的 Activity 身分 `activityKey`（`src/core/activity-projection.ts`），不另立對照表。因此工具呼叫的單位還包含 `tool_interrupted`，HTTP 的單位還包含 `http_response_chunk`、`http_error` 與 `websocket_end`。
- R31、R32 問到的情境是操作者標記其中一列。排除規則扣下的列同樣帶動整筆操作：理由碼相同（FR-001），US3 情境 3 原本也不分扣下的來源。
- `flow_id` 也出現在 `tcp_message`、`tcp_end`、`dns_query`、`dns_response`、`http_request_dropped`。這些種類不在 Activity 的 HTTP 組裡，維持逐列；沒有問，沒有改。
- R28 的鹽放在哪裡、`host` 選擇器的鹽怎麼保存，見 plan D30。

### 已決議（擁有者，2026-12-25，經協調者轉達；本規格不重開）

| # | 裁定 | 落點 |
|---|---|---|
| R34 | **第一個範圍版本之前的列：閱讀器不加字，但「依當時的範圍交付」時仍算 `unknown`**（選項 (B)）。既有專案的第一次開啟才寫第一個範圍版本（FR-115 第 2 項），在那之前錄下的列沒有當時生效的版本。閱讀器第一行（FR-016）對這些列不加「當時無法確認」；`scopeAtEvent` 仍回答 `unknown`，`scopeBasis: 'at-event'` 時照 FR-118 成為 `ask`，從不當成範圍內。另一個選項 (C)（重放時用第一個版本或其他來源補出更早的版本）不採用：重放不重建第一個版本之前的版本 | FR-016、FR-117、FR-118；tasks T102 |

R34 的問題是實作者在 T102 實作前提出的：舊專案升級後，第一次開啟之前的每一列都會落在「沒有版本」，若照 FR-117 字面加「當時無法確認」，舊專案的閱讀器幾乎每一列都會多這個字。選項是 (A) 照字面加字、(B) 不加字但仍算未知、(C) 補出更早的版本。

### 五條不變條件

原文依 DECISIONS §12。「完整擷取」指**已啟用**的來源在**沒有暫停**時觀測到的內容，不是監控整台電腦。

| # | 不變條件 | 今天（`main@b2d56fb7`） | 本規格原本已規定 | 本次新增 |
|---|---|---|---|---|
| I1 | **範圍不控制擷取。** 已啟用來源的事件不得僅因超出範圍而被拒收、丟棄或截斷 | 成立：寫入路徑不讀範圍與個人網域，只在查詢與匯出時讀（plan「不變條件的現況」）；沒有測試守著 | 沒有寫出；私人終端機與 `skip` 規則是「不記錄」的例外（已由 S3、S6 取消） | FR-110：寫入路徑的名稱 ratchet＋每個入口的行為測試（T006、T007） |
| I2 | **範圍不修改原始證據。** 修改範圍只更新分類或交付判斷 | 成立：範圍重算只新增 `system:scope_recomputed` 等列；`no_update_events_hash` 禁止改寫 | FR-002（註記從不修改被指到的列）、FR-004（狀態是投影）、plan D1 | FR-111：範圍變更前後既有列逐位元組相同（T008） |
| I3 | **未知不是安全，也不是範圍外。** 未知的事件不得被默默歸入某個確定的分類 | 不成立：`no-scope` 的 distance 是 `in_scope`（`scope-evaluator.ts:233-235,244`） | FR-001、FR-004（`ask`）、FR-021、FR-022、FR-101 第 4、6、7 條、Q4（未答扣下為 `unanswered`、帶數字） | FR-112：用詞對照與「每一處無法判定的位置」清單；突變加兩項（T009） |
| I4 | **交付政策集中執行。** 介面預覽、CLI、API、bundle、HAR 等輸出路徑使用同一個判斷，並保留政策版本與結果 | 不成立：十幾條路徑各自排除與遮蔽（plan Summary）；只有 bundle 留 `export_sealed` | FR-040、FR-041、FR-090、FR-091 | FR-113：出口清單逐條列出並由 gate 鎖住；`DeliveryRecord`（政策版本＋結果）上鏈（T021、T022） |
| I5 | **完整性與交付範圍分離。** 被排除的事件不使原始證據鏈失效；交付產物要能驗證其內容與選取政策。只交付部分事件的 bundle 必須有可驗證的選取證明，或明確標示為經過篩選的衍生交付物，不得宣稱為完整的原始鏈 | 不成立：扣下任何一列使 bundle 成為 projection、不再檢查連結（`bundle-export.ts:827`） | FR-042–FR-045（stub、seal 承諾計數與 stub id 清單） | FR-114：兩者都做——stub＋seal 是選取證明，且有扣下時 manifest 與兩個 verifier 都明說「經篩選」（T045） |

### 修訂（2026-11-13 深夜，DECISIONS §12）

被取代的原文保留在原處，以「> **Superseded（2026-11-13，修訂 S…）**」標示。

| # | 改了什麼 | 落點 |
|---|---|---|
| S1 | 三個階段與五條不變條件寫成需求與 gate | 上表；L 段；tasks T006–T009、T021、T022、T045 |
| S2 | 範圍版本由鏈上的列重放；交付記下範圍版本；每列「當時是否在範圍內」可查 | M 段；tasks Phase 10 |
| S3 | **私人終端機取消**（R18）：FR-014、FR-083 的私人終端機部分、US8 情境 4、情境對照「在私人終端機打了攻擊指令」、Edge Case「綁定控制項設為私人」、plan D12、D16、tasks T035 取消；停止原因 `private` 不存在（073 FR-041、071 FR-087、076 FR-044 已加指標） | 各處 Superseded |
| S4 | **「個人」改為中性的「不納入交付」**（R19）。識別字一次改定、之後不再改：交付狀態與 stub 的理由 `personal` → **`operator-excluded`**（`DeliverySummary.withheld.operatorExcluded`、查詢值 `delivery:operator-excluded`）；註記理由 `personal` → `operator-excluded`，`private-terminal` 刪除；匯出面「個人」行 → 「已排除」；閱讀器 `不交付·個人` → `不交付·已排除`；機器層 `personal.rules[]`（私人規則）→ `delivery.excludeRules[]`（排除規則，只有 `withhold`）；設定中「私人」一列 → 「排除規則」一列；Exporter 載入錯誤 `withheld-personal-not-allowed` → `withheld-excluded-not-allowed`；SC-003 的標註 `work｜personal` → `deliver｜exclude`。識別字選 `operator-excluded` 而非 `excluded`，因為 `excluded` 已是 API 回應中扣下總數的欄位名（FR-045）。下文的規範性條文已直接改用新名 | A–E、H 段；plan、tasks |
| S5 | **被排除的列照常可搜尋與檢視**（R20）：FR-007、FR-015 的收合、FR-017 的「不計」取消，改為列上一個「不交付」標示；plan D10 取消；Q2 的答覆隨之失效 | B 段 |
| S6 | **「不記錄」一併取消（擁有者確認）**：R3、FR-018、FR-020 的 `skip`、FR-080–FR-083、plan D4 的 `skip` 一半、D11、tasks Phase 6（T070–T073）；Q1 不再適用 | I 段；tasks Phase 6 |
| S7 | 擁有者的例子寫成驗收情境；與既有規則不同的兩處列為 Q6；排除規則的層級列為 Q7；依當時範圍交付的入口列為 Q8 | 情境對照；開放問題 |
| S9 | Q6 裁定 (B)：FR-021 加一列、FR-022 第 4 項、FR-025 的 `host:` 組；E4、E9 改為一致 | C 段；tasks T023 |
| S10 | Q7 裁定（兩層、預設本專案）：FR-013、FR-020、FR-023、FR-024；交付規則仍只在專案層 | B、C 段；tasks T033、T034、T038 |
| S11 | 機器層規則與範圍衝突 → `ask`，理由 `rule-scope-conflict`：FR-001、FR-004 的 (3b)、FR-025 的 `rule:` 組、FR-112 第 (8) 項；專案層排除規則不是衝突 | A、C、L 段；tasks T037 |
| S12 | Q8 裁定 (A)：FR-118 | M 段 |
| S8 | 優先順序（R22）反映在 plan 與 tasks：Phase 1 的不變條件 gate 不等 074；範圍版本是 Phase 10，在 Phase 1–4 之後 | plan「順序」；tasks |

### 修訂（2026-12-03，DECISIONS 2026-12-03 §2）

| # | 改了什麼 | 落點 |
|---|---|---|
| S13 | 排除規則的 `match.kind`：`ai-path` 改為 `path`，比對 shell 指令列的工作目錄與 AI 列的工作路徑（R27）。列的右鍵選單對帶工作目錄的 shell 指令列多一個「以後一律」的對象：那個資料夾。問題組與匯出面不變 | FR-013、FR-020；US8 情境 9；Edge Cases；Q9；plan「資料形狀」、D29；tasks T018、T033 |

### 修訂（2026-12-03 晚，DECISIONS 2026-12-03 §11）

被取代的原文保留在原處，以「> **Superseded（2026-12-03 晚，修訂 S…）**」標示。

| # | 改了什麼 | 落點 |
|---|---|---|
| S14 | Q9 裁定 (B2)（R28）：排除規則（任一層）在鏈上只留 `pattern_salted_sha256`，專案層不再寫 `pattern`；`host` 選擇器改存加鹽的雜湊；鹽存在本機、不交付；「不交付」註記不寫 `query`；新增 gate FR-098 | FR-003、FR-024、FR-098；US8 情境 5、6、10；Edge Cases；plan「資料形狀」、D30；tasks T033、T039 |
| S15 | Q10 裁定 (C)（R29）：建立排除規則的同一個動作，對本專案既有的符合列另寫一列批次註記 | FR-020；US8 情境 11；plan D31；tasks T033、T038 |
| S16 | Q11 裁定 (B)（R30）：FR-046 的「任何被扣下的列」改為「任何 `operator-excluded` 的列」；附上的錄影不得被描述成依範圍篩選過 | FR-046；plan D13；tasks T043 |
| S17 | 不交付的單位是一筆操作（R31–R33）：新增 FR-008；FR-004 加一步；US3 情境 3 改寫，加情境 5–8 | FR-004、FR-008；US3；plan D32；tasks T003、T011、T024 |

### 修訂（2026-12-03 深夜，DECISIONS 2026-12-03 §12；不是裁定）

第二十七份外部文件對 S14–S17 的靜態審查指出四處條文不夠準。沒有新的產品裁定，R28–R33 不變；改的是實作契約與驗收條件。

| # | 改了什麼 | 落點 |
|---|---|---|
| S18 | (1) FR-008：相同的是操作層的排除決定，不是每一種交付狀態；註記以一筆操作為單位解析，`clear` 之後舊的 `withhold` 不再生效；`deliver` 不跟著操作擴散。(2) `host` 選擇器的鹽持久保存、不重新產生，讀不到時不得忽略註記。(3) FR-098 的邊界是政策資料，不是字串黑名單。(4) 規則檔與註記沒有共同的交易：固定順序與對帳；批次註記守 5000 的上限。(5) 測試涵蓋晚到的列、缺身分欄位的列、沒有結束的操作 | FR-003、FR-004、FR-008、FR-020、FR-098；US3 情境 8–10；Edge Cases；plan D30–D32；tasks T011、T024、T033、T039 |

### 修訂（2026-12-03 深夜，Phase 0 的 Analyze、Clarify、Checklist；DECISIONS 2026-12-03 §13；不是裁定）

擁有者說「開始 Phase 1」之後，先跑 tasks T000 的三個 gate。成立的發現改成下面一列；逐項的核對與沒有採用的發現見 [verification.md](verification.md)。沒有一項改變裁定。

| # | 修訂 | 落點 |
|---|---|---|
| S19 | (1) 條文之間的不一致：FR-020 的理由碼、FR-008 (a) 與 (c)、R23／R24 重複編號、US9 與 Domain References 的舊字。(2) 沒有寫明的：「最新一筆註記」依鏈上位置；「這次包含」勾選後「範圍外」那一行的數字；非 bundle 格式的 seal 寫不進去時；CSV 不在 Phase 1。(3) Phase 1 的 Gate 要求了後面的 Phase 才做得到的東西：每個任務寫明 Phase 1 的子集與過渡。(4) Phase 1 刪掉兩份遮蔽實作、Phase 4 才有新的遮蔽引擎：中間的過渡寫明（plan D33）。(5) 規格 021 的檢視篩選讀同一張個人網域清單：列入矛盾表，T020 之前要問擁有者 | 「已決議 2026-11-14」一節的註記；FR-004、FR-008、FR-020、FR-031、FR-040、FR-090、FR-113；US3 情境 8；US9；矛盾表；plan D33、「Gate 實作」；tasks Phase 0–1 |

### 修訂（2026-12-04，Phase 1 切片二的量測；不是裁定）

寫 FR-113 的出口表時逐條讀了處理函式。有三處與本規格寫的不同，改成下面一列。其中一處（`/api/scope`）留一個問題給擁有者。

| # | 修訂 | 落點 |
|---|---|---|
| S20 | (1) 出口表多一個標籤 `capture`（協調者加的）：寫入口不讀出既有的事件內容。(2) `/api/scope` 的回應帶範圍外判定的主機與指令文字，不是 `no-event-content`；gate 依程式標 `deliver`，這條路由該回什麼待擁有者決定。(3) `POST /api/loot/scan` 會寫入一列 loot，標 `capture`。(4) T001 的分類表：直接讀證據的檔案 35 個，其中出口 12 個。(5) 同日的下一個切片把 166 個 `ipcMain.handle` 頻道補進表裡；主行程推給視窗的訊息會帶事件內容，不在第 2 項列的三種出口裡，目前只送到 app 自己的兩個視窗，測試記下位置數 | FR-113 的修訂註記；tasks T001、T021 |

### 修訂（2026-12-04，Phase 1 切片 3b 的量測；不是裁定）

寫選擇器與「一筆操作」的鍵時讀了寫入端的 hook。有三處照條文的字面做不到或會扣得比今天少，協調者定了做法，記在下面一列；方向都是多扣或多問。擁有者沒有對這三件事裁定過。

| # | 修訂 | 落點 |
|---|---|---|
| S21 | (1) **指令這一筆操作的鍵只用 `command_id`**。`hooks/redlog-relay.py` 寫的輸出列只帶 `command_id`，不帶 `shell` 與 `terminalId`；照 plan D32 原本的字面（`activityKey` 的 `command` 那一支），這些輸出列不屬於任何指令，扣下指令時輸出照樣交付，比 #992 今天扣得少。(2) **時間區間型選擇器不涵蓋的列，先以「標記與 `system:*`」代替 072 的家族**。Edge Cases 用 `KindFamily` 寫這條規則，登記表還不存在。這比條文窄：屬於 `signals` 或 `record` 家族、但不是標記也不是 `system:*` 的列，目前會被時間區間型選擇器涵蓋。(3) **`host` 選擇器在鹽（plan D30）存在之前無法解析**：時間界內每一列不是標記也不是 `system:*` 的列都回「無法判斷」，比條文的「帶主機的列」寬；哪個欄位算主機在規則那一段（T033）才定。在那之前沒有任何程式寫出 `host` 選擇器。另記一個限度：輸出列不帶 `terminalId`，所以 `terminal` 選擇器不會直接涵蓋它；指令的開始列落在時間界之外時，界內的輸出列不被涵蓋。這要在 `deliveryOf` 以操作為單位解析時處理（T011 的後半） | FR-003、FR-008、Edge Cases 的實作註記；plan D32 的修訂；tasks T011 |

### 修訂（2026-12-04，Phase 1 切片 3c 的實作；不是裁定）

寫 `deliveryOf`（`src/core/delivery/state.ts`）時，條文有八處沒有說到，或說的兩句對不上。協調者定了做法，記在下面一列。沒有一處讓原本不交付的列變成交付。擁有者沒有對這些事裁定過；第 (5) 項的最後一句是 Q18。

| # | 修訂 | 落點 |
|---|---|---|
| S22 | (1) **生效的那一筆註記套不上時，整筆操作待確認。** 「套不上」是：註記的版本或欄位讀不懂，或它的選擇器對這筆操作的某一列回答「無法判斷」（今天只有 `host`，S21）；不論它寫的決定是 `withhold`、`deliver` 還是 `clear`。Edge Cases 寫的是「被忽略的選擇器涵蓋的列」待確認；這裡放寬到整筆操作，因為它如果是一筆 `withhold`，扣下的本來就是整筆。更早的註記照 FR-008 (b) 不再生效：原本被扣下的操作這時是待確認，不是 `operator-excluded`；兩者交付時都不出去。(2) **選擇器整個讀不懂時，標記與 `system:*` 以外的每一筆操作都算被它碰到。** 不知道它涵蓋誰，就不能當它誰都沒涵蓋（I3）。之後寫入的註記照常勝過它。代價：舊版 app 開到新版寫的註記時，這個專案的每一列都要問一次。三個計數（讀不懂的註記、讀不懂的選擇器、無法判斷的選擇器）由 `resolveMarks` 回傳，T005 斷言它們。(3) **註記的 `reason` 欄位不改變狀態的理由**：`withhold` 註記一律是 `withhold`／`operator-excluded`，含 FR-026 的「不交付」回答（FR-001 的扣下理由沒有 `answer`）；`deliver` 註記一律是 `deliver`／`answer`。(4) **哪些列是推導列，來源是哪一列。** 推導列是 `_ingest.producer` 為 `derived` 的列，加上範圍判定列（`system:scope_violation`）：範圍重算寫的判定列 producer 是 `in-process`，只看 producer 找不到它。來源是 `_causes[0]` 指到的列，只走一層。來源找不到，或來源本身是標記或 `system:*`（重算的判定列有時指向摘要列或前一筆判定）時，這一列依自己的目標判定，而且不適用 FR-021 最後一列：判定列上寫著它在講的主機，不能當成「`system:*` 一律交付」。(5) **推導列有來源時的順序**：自己已清除 → 自己被註記扣下 → 來源那一筆操作被註記扣下 → 自己的註記套不上 → 自己被 `deliver` 註記涵蓋 → 來源列自己的結果（來源已清除、來源的註記、來源的範圍關係）。Edge Cases 只說「狀態等於來源列的狀態」。加上「自己的註記」的理由：不加的話，回答一個只含推導列的問題組沒有作用，同一題每次匯出都再問。來源被扣下時，推導列自己的 `deliver` 不成立（US3 情境 3）。推導列自己被標成不交付時只有它不交付，是 Q18 的 (A)，先照它做。(6) **範圍外的 `dns` 以種類判**（`agentType` 是 `dns`），不逐一比對 `dns_query`、`dns_response`：這個種類多出別的 subtype 時也是待確認，不是靜默扣下。(7) **`terminal` 選擇器經由同一筆操作涵蓋沒有 `terminalId` 的列**（S21 記的限度）：解析註記時，列沒有 `terminalId` 就以同一筆操作最早一列的補上，再問選擇器。(8) **`resolveMarks` 沒有看過的列一律待確認。** 呼叫者要把要問的列與它們同一筆操作的其他列一起交進來。另記兩件沒有做的：`system:scope_cleared` 與 `system:scope_recomputed` 今天照 FR-021 最後一列交付，測試標「today:」，摘要列是 Q17；Edge Cases 的「`system:delivery_mark`、`system:delivery_rule`、`system:name_resolved` 一律交付」這一輪沒有做，今天一筆 `ids` 註記扣得下它們，記在 tasks T013 | FR-004、FR-008、FR-021、Edge Cases 的實作註記；plan D32 的修訂；tasks T011、T013 |

### 修訂（2026-12-04，Phase 1 切片 4a 的實作；不是裁定）

寫 `deliver`（`src/core/delivery/deliver.ts`）時，條文有六處沒有說到。協調者定了做法，記在下面一列。沒有一處讓原本不交付的列變成交付。擁有者沒有對這些事裁定過；「釘住的現況」那一句是 Q20。

| # | 修訂 | 落點 |
|---|---|---|
| S23 | (1) **`deliver` 是純函式，只吃交給它的列。** request 帶：要交付的列、判斷用的列、註記、凍結的範圍、`includeOutOfScope`、`isCleared`。讀資料庫（列、註記、已清除）的是另一層，只產生 request，不產生輸出；FR-040 的「每個出口只經 `deliver()`」不變。它還沒有呼叫者。 (2) **要交付的列（`rows`）與判斷用的列（`snapshot`）分開。** 一筆時間區間的註記可以經由沒被選到的輸出列扣下被選到的指令（FR-008）；推導列的答案來自它的來源列。`snapshot` 裡沒有的列，`resolveMarks` 沒看過，是待確認（S22 第 8 項）。`deliver` 不替呼叫者補：呼叫者漏放時結果是全部扣下，不是全部交付。 (3) **串流的形狀。** 每一列依給的順序產生一個項目：`row`（交進來的那個物件，加理由）或 `stub`（`id`、`withheld`、`hash`、`prevHash`，另帶串流自己的標籤 `kind`）。最後一個項目是摘要，只出現一次。`rows` 逐列讀取，不先收進記憶體。 (4) **被扣下的 logged 列不產生項目，只計數。** FR-042 第 5 項對 bundle 這樣規定；這裡讓串流本身就如此，每一種格式看到的相同。 (5) **摘要的欄位**：`delivered`、`withheld`（四個理由）、`includedOutOfScope`、`tiers`（兩層各自的 `delivered` 與 `withheld`，合計由它算出）、`marks`（讀不懂的註記與選擇器的三個計數；tasks T005 的 S19 註記）。`withheld.outOfScope` 是這一次真的被扣下的列數：勾了「這次包含」時是 0，`includedOutOfScope` 是那個數字。匯出面「範圍外」那一行（FR-031 的 S19 修訂）的數字是兩者相加，由 T015 算。FR-040 列的其他欄位（`redacted`、`unredactable`、`reclassified`、`policyVersion`、`rulesDigest`、`scopeSnapshot`、`mappingsDigest`）這一片沒有：還沒有東西算得出來，一個永遠是 0 的欄位會被讀成量過。 (6) **這一片不遮蔽。** 交出去的 `row` 是交進來的那個物件；plan D33 的過渡步驟在下一片。**釘住的現況，照條文的字面**：宣告的排除（`!host`）也是範圍外（FR-021 第 3 列），所以勾「這次包含範圍外」時，對客戶明確排除的主機所做的掃描、HTTP 等列一併交付，理由 `included-this-export`。擁有者被問過的是這些列「預設不交付」（DECISIONS 2026-11-13 §12），沒有被問過勾選時的情形：Q20。**沒有做**：「三種系統列一律交付」（那三種列今天不存在，T013 的註記）；未知種類待確認（FR-112 第 5 項的「種類」；`deliveryOf` 沒有問登記表）。**gate 看不到的**：`verify:architecture` 以識別字名稱比對引用，`deliver` 這個名字在 `TerminalView.tsx`、`EventContentReader.tsx`、`throttledRead.ts` 已經是區域名稱，所以這個還沒有呼叫者的匯出不會被回報，allowlist 也放不進去（放了 gate 會要求刪掉）。量測（5 萬列）在 `verification.md` | FR-040、FR-042 第 1、5 項、FR-112；plan「資料形狀」；tasks T005、T009、T013 |

### 修訂（2026-12-04，Phase 1 切片 4b 的實作；不是裁定）

把 plan D33 的過渡遮蔽步驟寫進 `deliver` 時，有一處與 D33 的字面不同，另有三處 D33 沒有說到。協調者定了做法，記在下面一列。擁有者沒有對這些事裁定過。這一步還沒有呼叫者，今天匯出的輸出沒有變。

| # | 修訂 | 落點 |
|---|---|---|
| S24 | (1) **過渡步驟做 D33 的第 1、2 項，另外拿掉 `rowId`。** 交付的列帶 `sanitized_events` 的替代值；被替換的欄位在 `BODY_REF_FOR` 有對應的 `*_ref` 時一起拿掉；`stdout`、`stderr`、`output_body` 被替換時，`output_body` 與 `output_body_ref` 一起拿掉。`rowId` 是資料庫的列號，今天 `redactEventForExport` 的最後一步拿掉它；D33 沒有列這一步，這裡照做。 (2) **D33 的第 3 項（`scrubPii`）不在 `deliver` 裡。** 它今天作用在寫出去的一行文字上（`EventFileWriter.write`，`src/core/export-events-file.ts`），不是作用在列上；`deliver` 產出的是列。它留在寫檔的那一層（T014），支援的格式照 D33 第 3 項不變。 (3) **替代值由 request 交進來**（`replacementsOf(id)`），`deliver` 仍然不讀資料庫（S23 第 1 項），而且只對交付的列問。被扣下的列不問，stub 的形狀不變。 (4) **`redacted`。** 交付的項目帶 `redacted`：有欄位被替換才是 `true`，只是少了 `rowId` 不算。摘要的 `redacted` 是這種列的列數。定義與今天匯出計畫的 `sanitized` 計數相同（`export-planning.ts`：`redacted.data !== event.data`）。S23 第 5 項列的「這一片不放」的欄位少了這一個。 (5) **`BODY_REF_FOR` 還在 `redact-export.ts`。** 新檔 `src/core/delivery/transitional-mask.ts` 從那裡匯入；T014 刪那個檔時把表搬走。 **行為沒有變的證明**：一個測試以真的 `ingest()` 存三列（一列 shell 指令、一列 HTTP 回應、一列沒有替代值的指令），逐列比對新步驟的輸出與不傳範圍的 `redactEventForExport(row)`，三列相等。 **量到的現況（這一片沒有改它）**：`sanitized_events` 只有 `sanitize()` 一個寫入者，而它只讀 chained 的表（`sanitize.ts` 的 `eventById`：`FROM events`）。所以 logged 層的列（例如 `scanner:http_response`）今天不會有替代值：那個測試對一列指令與一列 HTTP 回應呼叫 `sanitize()`，`applied` 是 1。讀替代值的那一邊（`getSanitizedFields`）不分層，測試直接寫入 HTTP 那一列的替代值來比對兩個函式 | plan D33；FR-040；tasks T013、T014 |

### 修訂（2026-12-04，裁定 19：Q15）

擁有者對 Q15 回覆「只回傳數量」（[2026-12-04 DECISIONS §3](../../docs/records/2026-12-04/DECISIONS.md)）。下面一列的第 1 項是裁定；第 2 到 4 項是協調者跟著做的事與讀到的現況，不是裁定。

| # | 修訂 | 落點 |
|---|---|---|
| S25 | (1) **`GET /api/scope` 的回應是 `{ configured, targets, violationCount }`。** `violations`（每一筆不在範圍內的判定的主機、指令文字、時間、距離）不再回傳。這條路由回到 `no-event-content`，不在「尚未經 `deliver()`」的清單裡：七條 → 六條。S20 第 2 項的問題到此結束。 (2) **`targets` 留著**：它是設定檔宣告的範圍，不是觀察到的東西；Q15 問的是後者。IPC 的 `scope:getObservations`（操作者自己的畫面，讀資料庫）與 `/api/status` 的 `scopeViolations`（本來就是數量）沒有動。 (3) **記憶體裡的清單拿掉了。** `ObservationLog` 的清單只有這條路由在讀；它現在只留一個計數，算法與之前相同。 (4) **量到的現況，沒有改**：這個計數到 500 就停，app 啟動與切換專案時歸零；它不是範圍畫面顯示的數字，畫面數的是資料庫裡仍然成立的觀察（`scope:getObservationCount`）。API 文件寫明了這一點 | FR-113 第 1 項與它的 S20 修訂；tasks T021；`docs/api-reference.md` |

### 修訂（2026-12-04，Phase 1 切片 7 的實作；不是裁定）

讀取層：從專案組出 `deliver` 的 request。下面一列全部是協調者定的，擁有者可以推翻。

| # | 修訂 | 落點 |
|---|---|---|
| S26 | (1) **快照裡的列只帶判斷會讀的欄位。** `deliver` 的 `snapshot` 要同時放整個專案的列，完整的列太大（量測見 tasks T013）。`judging-row.ts` 列出 `data` 的 12 個鍵：`subtype`、`command_id`、`tool_use_id`、`agent`、`shell`、`session_id`、`terminalId`、`flow_id`、`source`、`transcript_uuid`、`_ingest`、`_causes`。少帶一個鍵不會出錯，只會讓答案改變，所以有兩道擋：`src/core/delivery/` 內由型別擋（讀別的鍵編譯不過）；`activity-projection.ts` 與 `operation-pair-key.ts` 讀的是沒有型別的 `data`，由 `test/delivery/judging-row.test.ts` 擋（完整的列與判斷用的列答案相同；記錄這兩個檔實際讀的鍵；每一個鍵都有一列的答案取決於它）。 (2) **`source` 留在清單裡。** 今天這個 repo 的寫入者沒有在 HTTP 列上寫它；但 `activityKey` 只要列上有就會讀，別的 producer 經 API 送來的列可以帶。測試裡那一列是手寫的，註解寫明了。 (3) **一次交付在一個位置上算。** 列與註記都讀到同一個 `basis`；之後寫入的列不在快照裡，被問到時是待確認，不是猜。註記的 `order` 在有沒有後面的註記時都相同。 (4) **讀不完就丟錯，不回傳短的結果。** 少讀一筆註記等於多交付一列。 (5) **`basis` 沒有凍結兩件事**，留給交付紀錄（T022），這裡沒有決定：遮蔽的替代值來自側表 `sanitized_events`，沒有鏈位置，`basis` 之後的遮蔽會改變同一個 `basis` 的重跑結果；`basis` 之後被保留期限移除的 logged 列不在重跑的快照裡。 | FR-040、FR-112；tasks T013、T022；plan D33 |

### 修訂（2026-12-04，裁定 20：Q16）

互動工作階段的輸出列承接目標，提前到 Phase 1。裁定是「提前」這一句；下面一列的做法全部是協調者定的，擁有者可以推翻。

| # | 修訂 | 落點 |
|---|---|---|
| S27 | (1) **`session_output`、`session_end` 列自己沒有目標時，承接同一個工作階段的 `session_start` 列存下的目標。** 工作階段是列上的 `terminalId`（`hooks/redlog-session.py` 每一段產生一個）。那一列沒有目標時，照舊沒有目標。 (2) **來源是 `session_start`，不是 `command_id` 指到的 `command_start`。** `session_start` 存的是展開後的 argv；操作者打 `ssh admin@$IP` 時 `command_start` 存的是沒有展開的文字，擷取不到主機。手動啟動的工作階段也沒有 `command_id`。 (3) **`target_via` 沿用既有的 `command`，不加新值**（Spec 071 FR-010 寫明只有五個值；那一條補了一句）。所以交付時讀到的依據是 `command`；FR-022 第 3 項寫的 `target_basis: session-command` 這個標示沒有做，仍在 T061，到時可以從 `target_via: command` 加上列的 `subtype` 在讀取時推出來，不必改已存的列。 (4) **每一列都讀已存的列，不在記憶體裡記**，所以重啟前後、先後送達的結果相同（Spec 071 FR-010）。多一個部分索引 `idx_events_shell_session_start`，只含 shell 的 `session_start` 列。 (5) **沒有做的**：跳板（`ssh -J`、`ProxyJump`、`ProxyCommand`）與樞紐，T004 的那個案例仍然標為預期失敗；既有的列不回填。 | FR-022 第 3 項；tasks T004、T061；Spec 071 FR-010 |
| S28 | (1) **交付紀錄的前半：`basis` 與 `result` 兩部分的組成**（`src/core/delivery/record.ts` 的 `recordDelivery`）。沒有呼叫者，不寫任何列。上鏈的那一半（`system:export_sealed` 的 `delivery` 欄、非 bundle 格式的 seal 列、兩個 verifier 的名單、API 回應的 `delivery` 欄、計畫指紋涵蓋 `basis`）不在這次修改：那是鏈上的新內容，tasks T022 的 S19 註記第 5 點要求實作前先對出裁定依據，到 2026-12-04 為止還沒有問擁有者。 (2) **兩個 id 雜湊對排序後的 id 算，取代 FR-113 的 S19 註記 (c) 的「依鏈上順序」。** 各格式讀列的順序不同：json、ndjson、timeline 兩層合併、時間新到舊（`export-events-file.ts`）；bundle 每一層各自舊到新（`bundle-export.ts`）。照列離開的順序算，同一次交付會有兩個雜湊；logged 列也沒有鏈上位置。定義：id 依 UTF-8 位元組升冪排序（不是 JavaScript 預設的 UTF-16 順序），每個 id 後面一個 LF（`0x0A`），SHA-256，小寫 hex；空清單是零位元組的 SHA-256；同一個 id 出現兩次就算兩次。`selectedIdsSha256` 涵蓋每一筆交付的列（兩層）；`stubIdsSha256` 涵蓋每一筆被扣下的 chained 列；被扣下的 logged 列只計數，兩個雜湊都不含它。(c) 的另一半不變：bundle 還沒有 stub 時也照這個定義算；stub 出現之後，驗證的一方把檔案裡的 stub id 排序後算，得到同一個值。 (3) **紀錄只放今天算得出來的欄位。** `basis`：`chainHead`、`scopeVersion`（`null`，S19 註記 (b)）、`includeOutOfScope`。`result`：`delivered`、`withheld`（各分 chained／logged）、`redacted`、兩個雜湊。`scopeBasis`、`policyVersion`、`rulesDigest`、`mappingsDigest`、`unredactable`、`reclassified` 不放，不是填 0：理由同 S23 第 5 項（永遠是 0 的欄位會被讀成量過）。`v`、`exportId`、`at`、`format`、`destination`、`artifactSha256` 由產生檔案或回應的呼叫者加。 (4) **`chainHead` 是 rowid 等於 `basis.chainedMaxRowId` 的那一列 chained 列的 `{id, hash}`**，依鏈上位置，不依時間戳。`loadDeliveryRequest` 在逐頁讀快照時順便取，不多一次讀取。`basis` 當下沒有 chained 列時是 `null`；`basis` 指到的 rowid 在專案裡沒有 chained 列時丟錯，不產生紀錄。 (5) **Gate 成立的範圍。** 同一個 `basis`、同一批列重跑：其間再寫入兩層的列、再加一筆註記、撤回一筆註記，紀錄相同；較晚的 `basis` 紀錄不同。「改範圍之後重跑」那一半等 T101、T103（S19 註記 (b)）。 (6) **`basis` 今天不凍結的兩件事，釘住現況、不是認可。** (a) `basis` 之後遮蔽一個欄位，重跑的 `redacted` 會變：替代值在沒有鏈上位置的旁表，FR-053 的 `system:redacted`（Phase 4）才會把它放上鏈。(b) `basis` 之後被保留期限移除的 logged 列，重跑時不再交付。 (7) 以上的設計是協調者定的，不是裁定。量測與突變結果在 `verification.md` | FR-113 第 3 項與其 S19 註記 (c)；FR-040；plan「DeliveryRecord（FR-113）」；tasks T022 |
| S29 | (1) **問題組的單位是操作，不是列**（`src/core/delivery/groups.ts` 的 `questionGroups`）。plan D15 寫「每列恰好一組」；回答作用在整筆操作上（FR-008），所以同一個 `operationKey` 的 `ask` 列進同一組，「依終端機分開」也不拆開一筆操作。每一列 `ask` 仍然恰好在一組。鍵依序看這筆操作的 `ask` 列（照給定的順序），取第一個成立的。沒有呼叫者（T032），不寫任何列。 (2) **這次算五種鍵。** `ai:<工作階段>`：AI 工具的列，有工作階段。`host:<網段>`：有確定目標；IPv4 位址取 /24，IPv6 位址取 /64，名稱取可註冊網域（`scope-evaluator.ts` 的 `hostGroupOf`）。不是單一位址也不是名稱的字串自成一組：範圍（`10.0.0.0/16`）、位址清單（`10.0.0.1-10`）；判斷的依據是最後一段不以字母開頭（沒有以數字開頭的頂級網域）。`cmd:<程式>`：見第 4 點。`file:<agentType>`：這筆操作的第一列是證據類（截圖、標記、loot）。`kind:<動作>`：其餘，依第一列的活動分類。列的種類一律經 `activityClassification` 讀；`groups.ts` 不比較 `agentType` 或 `subtype`。 (3) **FR-025 的另外三種鍵沒有算，因為今天沒有東西會產生它們。** `rule:`：還沒有規則（T033、T037）。`remote:`：沒有 producer 寫 `_ingest.producer = remote:*`（`ingest/stamp.ts` 的四個入口是 in-process、derived、legacy、legacy-handoff）。`conflict:`：名稱與位址的配對在 T060。 (4) **`cmd:` 用兩套解析，不是 D15 寫的「與 `terminal-class.ts` 同一套」。** `terminal-class.ts` 的解析吃 argv，不切 shell 行；`cd /tmp && ls` 要先切。所以先用 `target-extractor.ts` 的 tokenizer 取第一個簡單指令（跳過賦值、保留字與它自己的前綴名單：sudo、doas、env、time、nohup、exec、command、nice、stdbuf、timeout），再用 `terminal-class.ts` 的 wrapper 名單（`hooks/command-class.json`：sudo、env、proxychains、proxychains4）取程式名的 basename。兩份名單不同，沒有合併。讀不出程式時不產生 `cmd:`，往下到 `kind:command`：tokenizer 讀不懂這一行、wrapper 後面沒有程式、程式名帶引號、`$`、反引號或反斜線。`command` 只從 `ask` 的列讀；快照裡的列不帶它（S26）。 (5) **一組帶四個欄位。** `key`。`ids`：這一組的 `ask` 列，照給定的順序，兩筆操作交錯時也是。`sessions`：這一組的操作來自幾個不同的終端機或 AI 工作階段；一筆操作的工作階段取它第一個帶工作階段的列，都沒有的不算。`hint`：只在這一組每一筆操作都來自同一個工作階段時有，是快照裡那個工作階段時間最新、有確定目標的那一列的目標（照存下的字串；時間相同時取 id 依 code unit 較大的）；其餘是 `null`。 (6) **排序。** 列數多的在前；相同時依鍵的 code unit 順序。結果不依賴列給定的順序，只有 `ids` 跟著它。 (7) **依終端機分開。** 呼叫者傳入要分開的鍵。那一組在原位置換成每個工作階段一組，鍵是 `<鍵>@<工作階段>`，同樣依列數與鍵排序；沒有工作階段的操作留在原鍵的一組，排在它們後面。沒有對應組的鍵沒有作用。 (8) **釘住現況、沒有處理的三件事。** (a) 回環位址的三種寫法各自一組（`127.0.0.1` 是 `127.0.0.0/24`、`localhost` 是 `localhost`、`::1` 是 `0:0:0:0::/64`）；範圍判斷把它們當同一台機器。(b) 分開之後的鍵用 `@` 接；程式名或工作階段本身帶 `@` 時，可能與另一組的鍵相同，沒有防。(c) `questionGroups` 與 `deliver` 各自解析一次註記；同一個請求兩個都呼叫時，註記解析兩次。 (9) 以上的設計是協調者定的，不是裁定。量測與突變結果在 `verification.md` | FR-025、FR-026；plan D15；tasks T031 |
| S30 | (1) **範圍重算的摘要列 `system:scope_recomputed` 不再寫 `newly_flagged_targets`、`cleared_targets`，只留數量**（`newly_flagged`、`newly_flagged_written`、`cleared`、`cleared_written`）。裁定 21（Q17 (A)）。之後寫入的列如此；既有的列不動，不回填。 (2) **摘要列照舊一律交付**（FR-021）：選 (A) 就是沒有選 (C)。 (3) **不涵蓋**：同一次重算寫的 `scope_violation` 列（`target` 是主機）與 `scope_cleared` 列（`target`、`description` 寫出主機）照舊；`scope_cleared` 列照 FR-021 一律交付，`state.test.ts` 釘住現況、標「today:」，沒有問過擁有者。摘要列的 `targets`、`excludes`（或 `targets_sample`、`excludes_sample`）是宣告的範圍，不是觀察到的主機，照舊。 (4) Q17 的列寫的前提比實際寬：寫進這兩個欄位的只有距離落在 alert floor 的主機（預設：宣告排除、鄰近網段、鄰近網域）。已在該列更正。 (5) 讀這兩個欄位的程式：`src/`、`cli/`、`hooks/`、`tools/` 都沒有（grep）。`test/in-process-door-equivalence.test.ts` 的 fixture 是寫入點的資料字面值，跟著改。驗證在 `verification.md` | Q17；FR-021；DECISIONS 2026-12-04 §5 |
| S31 | (1) **推導列自己被註記扣下時，只有它不交付，來源照常。** 裁定 22（Q18 (A)）。修訂 S22 第 5 項「先照它做」的那一句從暫定變成裁定；Edge Cases 的「推導列的狀態等於來源列的狀態」那一句下加了註記。 (2) **程式沒有改**：`state.ts` 從切片 3c 起就是這樣做，`test/delivery/state.test.ts` 的「a `withhold` mark on the derived row only withholds the derived row」斷言它，2026-12-04 這一輪跑過。 (3) **不涵蓋**：推導列自己的 `deliver` 註記（修訂 S22 第 5 項，來源被扣下時不成立）；來源被扣下時推導列跟著扣下（Edge Cases 原文）。這兩件沒有問過擁有者 | Q18；Edge Cases；修訂 S22 第 5 項；DECISIONS 2026-12-04 §6 |
| S32 | (1) **勾「這次包含範圍外」時，宣告排除的主機上的掃描、HTTP 等列一起交付**，理由 `included-this-export`，計入 `includedOutOfScope`。裁定 23（Q20 (A)）。修訂 S23 第 6 項「釘住的現況」從暫定變成裁定；FR-004 下加了註記。 (2) **程式沒有改**：`deliver` 從切片 4a 起就是這樣做，`test/delivery/deliver.test.ts` 的「treats a declared exclusion as out of scope, so the flag includes it」斷言它，2026-12-04 這一輪跑過。匯出接上 `deliver()` 之前（裁定 18），畫面上看不到。 (3) **不涵蓋**：同一台主機的 `dns` 列與樞紐建立指令是 `ask`（FR-021 第 3 列前一半），勾選不改；不勾時照舊不交付（DECISIONS 2026-11-13 §12）；勾選的畫面要不要把「客戶明確排除」的列數分開寫，沒有問 | Q20；FR-004；FR-021；DECISIONS 2026-12-04 §7 |
| S33 | (1) **`system:scope_cleared` 列依它寫的主機判，不再一律交付。** 裁定 24（Q21 (A)）。修訂 S30 第 3 項「`scope_cleared` 列照 FR-021 一律交付」由這一項取代；FR-021 的表下加了註記。 (2) **程式**：`state.ts` 的 `deliveryOf` 對這種列不給系統列的通行，其餘照 FR-004 的順序（清除、註記、範圍）。判斷 `scope_cleared` 與 `system` 的比較各從原有的一處抽出（`scope-observation-standing.ts` 的 `isScopeClearedRecord`、`selectors.ts` 的 `isSystemRow`），種類字面值 ratchet 的 `agentType` 計數 283 → 282，`subtype` 不變。 (3) **不涵蓋**：其他 `system:*` 列（摘要列 `scope_recomputed` 照舊交付，裁定 21）；帶這個子類型的 `marker` 列；既有的列不改寫，判斷在交付時做 | Q21；FR-021；DECISIONS 2026-12-04 §8 |
| S34 | (1) **T002 的切片 A**：`test/delivery/no-withheld.property.test.ts`，`fast-check` 4.11.0（擁有者 2026-12-04 同意下載；只在 devDependencies）。出口：記憶體中的 `deliver()`，與五種檔案格式（`json`、`ndjson`、`timeline`、`har`、`bundle`）經 app 自己的 IPC 路徑。 (2) **前提更正**：T002 寫「今天以 `it.fails` 標示 API 讀取與 API 匯出兩個出口」。量到的是五種檔案格式今天也都帶出被扣下的列：匯出還沒接上 `deliver()`（裁定 18）。所以五個格式各一個 `it.fails`，標 T014；bundle 的 stub 數一個 `it.fails`，標 T041。API 的六個出口（T016）與附件跟著列走（T043，含 #988 已經成立的那一部分）在切片 B。 (3) **修訂 S19 第 2 項的確認結果**：`src/core/event-registry.ts` 的型別只有 `agentType`、`label`、`lane`、`color`、`icon`、`pluginId`，沒有欄位形狀；產生器讀 `test/kinds/examples.ts`。 (4) **列的內容以每列的標記字串表示**（`cnry-r<i>-…-z`、`<欄位>-r<i>-z`），不是每個葉值：範例的常數值也出現在別列與格式本身的文字裡，比對常數分不出是哪一列帶出的。主機不比對：五台主機由所有列共用。 (5) **oracle 獨立**：它是 FR-004 順序在這個小領域上的模型，不呼叫 `deliveryOf`、`resolveMarks`、`classifyTarget`、`classifyScope`；它模擬裁定 24。 (6) **每個 `it.fails` 只在屬性自己的錯誤（`WithheldLeak`、`StubCountMismatch`）丟出時才算預期失敗**；別的錯誤讓案例變紅。每個格式另有一個正向對照，證明轉接器確實匯出了該格式應帶的內容。 (7) **次數**：記憶體 300 次；DB 出口在紅的時候每個 10 次、固定種子。SC-001 的每個出口 10,000 次等出口翻綠。 (8) **不涵蓋**：規則（T033）、共用操作（T024）、對應（Phase 5）、清理（FR-092、T050）；註記只用 `ids` 選擇器 | FR-091；FR-112；SC-001；T002；T009；T014；T041 |
| S35 | (1) **json、ndjson、timeline、HAR 的匯出也在鏈上寫一列 `system:export_sealed`。** 裁定 25（Q22 (A)），照 FR-113 第 3 項與它的 S19 註記 (a)：檔案寫到暫存位置並算出雜湊 → seal 上鏈 → 檔案移到目的地；seal 寫不進去，匯出失敗、檔案不移過去。 (2) **還沒有實作**：seal 的內容是交付紀錄，交付紀錄要 `deliver()` 的摘要，而匯出還沒有接上 `deliver()`（裁定 18）。所以它跟 T014 一起做，這是協調者排的順序；T022 不打勾。 (3) **不涵蓋，之後單獨問**：bundle 既有的 seal 加 `delivery` 欄；`/api/export/*`、CLI 匯出、Exporter 批次（FR-113 把它們列在同一句，Q22 問的是 app 的匯出） | Q22；FR-113；T022；DECISIONS 2026-12-04 §9 |
| S36 | (1) **bundle 既有的 seal 也帶 `delivery` 欄。** 裁定 26（Q23 (A)），照 FR-113 第 3 項與 T022 的 S19 註記第 1 點：兩個 verifier 的 `SEAL_DATA_KEYS` 在同一個修改裡加入它，並有一個測試用新的 seal 跑兩個 verifier。修訂 S35 第 3 項的第一件由這一項回答。 (2) **照舊**：manifest 的 `exportPlan.counts`（T022 的 S19 註記第 2 點）。 (3) **還沒有實作**，理由與 S35 第 2 項相同，跟 T014 一起做。`sealVersion` 要不要升，實作時決定並記下 | Q23；FR-113；T022；DECISIONS 2026-12-04 §10 |
| S37 | (1) **T002 的切片 B1**：`test/delivery/no-withheld-api.property.test.ts`。API 的五個出口：`GET /api/events`、`GET /api/events/search`、`GET /api/http-body/<sha>`、`GET /api/export/har`、`POST /api/export/bundle`，走真的 HTTP（埠 0，假的 HOME）。每個出口一個正向對照（綠）與一個 `it.fails`，標 T016。 (2) **共用的部分搬到 `test/delivery/no-withheld-world.ts`**（世界、oracle、標記字串、`seedProject`／`teardownProject`），切片 A 的檔改成匯入它，案例不變。 (3) **`seedProject` 把每一列的 body 引用連進 body 索引**（`linkHttpBodyEvent`），與真的寫入路徑（`ingest.ts`）相同：`/api/http-body` 只經這個索引找 body，`addExportEvent` 直接寫 SQL、不經過它。 (4) **`http-body` 出口用過濾過的世界**：至少有一個被扣下的 sidecar body。它只送 sidecar body，而且已經拒絕範圍外與沒有目標的列；共用的產生器在 10 次裡沒有給它可以帶出的列（協調者的探針數到 0）。 (5) **切片 B2 還沒有做**：`POST /api/terminal/replay` 與附件跟著列走（T043） | FR-091；T002；T016 |
| S38 | (1) **T002 的切片 B2a**：`POST /api/terminal/replay` 是 `test/delivery/no-withheld-api.property.test.ts` 的第六個出口，一個正向對照（綠）與一個 `it.fails`，標 T016。這個 route 回答內建終端機指令的文字與它在 cast 檔裡的那一段，不讀交付標記、不讀範圍、不問問題。 (2) **世界加上錄影**（`test/delivery/no-withheld-world.ts`）：`WorldRow` 多一個選用的 `extra`，`dataOf` 把它加進 `data`，位置在 body 之後、`_ingest` 之前，所以沒有任何標記字串改編號，切片 A 與 B1 的世界不變。`recordedWorldArb` 把產生的世界裡 1 到 4 列換成 `command_end` 範例；`asRecorded` 讓每一列 `command_end` 都是打進同一份錄影的指令（`source`、終端機、錄影 id、它自己那一行在 cast 裡的位元組範圍）；`seedRecording` 寫 cast 檔與它的 `session_start` 列，那一列不是世界的列，oracle 看不到它，它也沒有標記字串。 (3) replay 出口只用至少有一列被扣下的錄影指令的世界。 (4) **切片 B2 拆成兩個 PR**：附件跟著列走（T043）是切片 B2b | FR-091；T002；T016 |
| S39 | (1) **T002 的切片 B2b**：附件跟著列走，在 `test/delivery/no-withheld.property.test.ts` 的檔案 bundle 上三案。正向對照（綠）：每一列都在範圍內時，每一張截圖與每一列錄影的指令都在 bundle 裡。#988（綠）：今天的 `do_not_export` 標記（`toggleDoNotExport`，app 寫的就是它）讓那一列的截圖與它所在的錄影不附。`it.fails('T043: attachments follow their rows')`：`withheldAttachments` 只讀 `do_not_export`，所以被交付標記扣下的截圖與錄影會附上，待確認的列的截圖也會附上。只含範圍外或待確認指令的錄影照 R30 附上，這一案不問它。 (2) **世界加上截圖**：`attachmentWorldArb` 把錄影的世界裡 1 到 3 列換成截圖範例；`seedAttachments` 為每一列截圖寫一個檔，內容是 `shotText(i)`，`secretsOf` 不比對它。`assertAttachmentsFollow` 在任何檔裡找被扣下的截圖的文字，只在 cast 檔裡找被扣下的指令的文字：同樣的文字也是列的內容，那是切片 A 的 T014 案。oracle 的 `markEffect` 移到模組層，邏輯不變，#988 那一案用它找出帶著操作者自己的扣下標記的列。 (3) **量到的今天的行為**：app 預設的 bundle 請求是 `maskOutOfScope: true`；範圍外與排除主機的截圖不附，沒有目標的截圖附上（協調者的探針，`verification.md` 切片 13）。 (4) **T002 打勾**：S19 註記的 Phase 1 子集都在了（記憶體中的 `deliver()`、五種檔案格式、API 的六個出口、附件），等後面任務的格都是 `it.fails` 並寫任務編號（T014、T016、T041、T043）。產生器還沒有規則、對應與遮蔽：那些輸入今天不存在；規則在 T033 加進產生器（T033 的註記），對應在 Phase 5，遮蔽在 T050 | FR-046；FR-091；T002；T033；T043 |
| S40 | (1) **T030 完成**：`test/fixtures/delivery/generate-engagement-a.mjs` 產生合成樣本（第一天 2,000 列、第二天 500 列、範圍檔），組成在量測前定好；`test/delivery/question-measure.test.ts` 經真正的 `ingest()` 與 `questionGroups` 量，依多數標註回答並寫下標記，「以後一律」以組的鍵模擬（FR-013；規則是 T033）；`scripts/measure-delivery-questions.mjs` 印出三個數字。 (2) **第一次量測與裁定 27（Q24）**：42／6／50；第一次的門檻不計每一列都是 `dns` 列的組（17 組），量到 25；第二次 6；分錯 50，`it.fails` 等 T104。SC-003 下加註記。 (3) **新任務 T104**：降低分錯；成因是同一個程式同時用在工作與雜事，與工作的 AI 工作階段裡的私人提問。 (4) **量到、不屬於 T030 的兩件**：`msfvenom -p windows/…` 讓 `credential-detector.ts` 寫出一列 `credential_use:password_flag`（把 `-p` 的值當密碼）；反向 shell 的 `session_output`、`session_end` 不在 `operationKey` 的 `SHELL` 集合裡，沒有跟 `nc` 指令同組，多出一題 `kind:command`（`verification.md` 切片 14） | SC-003；FR-013；FR-025；R23；T030；T104 |
| S41 | **裁定 28（Q25）**：切換的那一次合併（裁定 18）裡，時間軸檢查器的「不匯出」開關改成寫 `system:delivery_mark`（開＝不交付，關＝撤回；單位照 FR-008），開關的狀態由交付狀態決定；`do_not_export` 側表、`db/do-not-export.ts`、IPC `events:toggleDoNotExport` 與 `events:isDoNotExport` 同一次刪除，側表裡既有的標記不搬。T018 的其餘部分與 T020 的其餘部分（`scope.personalDomains` 與規格 021 的檢視篩選、開關之外的 i18n 鍵）照舊 | FR-008；FR-010；R8；T018；T020 |
| S42 | **裁定 29（Q26）**：`POST /api/export/bundle` 的 seal 帶 `delivery`；`GET /api/export/har` 每次回應寫一列 `system:export_sealed`，順序照 FR-113 的 S19 註記 (a)（HAR 組好、算出雜湊 → seal 上鏈 → 回應送出；seal 寫不進去就回錯誤、不送 HAR），`artifactSha256` 是回應本文的雜湊。CLI 的 `export bundle` 經前者。`destination` 一律 `'api'`：伺服器分不出 CLI（協調者定的，不是裁定）。串流式讀取照 FR-113 第 3 項與 plan D24，回應帶 `delivery`、不上鏈。Exporter 批次（Phase 8）不涵蓋 | FR-113；plan D24；T016；T022 |
| S43 | **裁定 30（Q27）**：FR-031 的包含區段多一行「交付」：`deliver` 而理由是 `answer` 或 `rule` 的列；「範圍內」只剩 `in-scope`。各行不重疊、加總等於總數；數字是 `DeliverySummary.deliveredByDecision`（新欄位，不進 FR-113 的交付紀錄，協調者定的）。FR-045 的檔案帶的是整個 `DeliverySummary`，所以 JSON 的 `delivery`、NDJSON 的 `_delivery`、HAR 的 `_redlog.delivery` 也多這個欄位（切片 D8）。`rule` 與 `answer` 同一行是協調者的讀法。概念上的兩個維度（範圍判定、交付結果）不在裁定內，包含區段仍是一張表（[DECISIONS 2026-12-05 §1](../../docs/records/2026-12-05/DECISIONS.md)） | FR-031；US2 (c)；T015；T032 |
| S44 | **裁定 31（Q28）**：新版第一次開啟帶著 `do_not_export` 側表的舊專案時，側表的標記寫成鏈上的 `system:delivery_mark`（`withhold`、`operator-excluded`、`ids`），寫入成功後刪掉側表；取代裁定 28 的「不搬」。寫入與刪表盡量同一個交易，做不到時寧可重寫、不可先刪；列多時分成幾筆；空表直接刪；註記不帶額外欄位（協調者定的，[DECISIONS 2026-12-05 §3](../../docs/records/2026-12-05/DECISIONS.md)） | FR-010；T020；Q25；Q28 |
| S45 | **裁定 36（2026-12-06）**：標記的修訂跟著它修訂的那筆標記走。(1) **規則**：`marker` 列、`subtype: amended`、`_causes[0]` 指向一筆不是修訂的 `marker` 列時，它的狀態依序是：自己被清除則扣下（`cleared`）；自己被註記扣下則扣下；**被修訂的標記被清除或被註記扣下，它也扣下**（理由同那筆標記）；自己的註記是待確認或交付時照自己的；其餘取那筆標記自己的狀態。只跟一層。(2) **找不到那筆標記**（快照裡沒有，或 `_causes[0]` 指向的不是標記、是另一筆修訂）：`ask`／`undetermined`。不因為「標記一律交付」而放行。(3) **為什麼**：FR-021 末列讓標記不論目標一律交付；修訂是另一筆 `marker` 列，註記只有 id 選取器涵蓋得到標記，所以一筆被扣下的標記之後再修訂，修訂的標題與備註會照末列交付出去。這是把被扣下的內容重新送出門。(4) **不涵蓋**：扣下修訂本身不會扣下原標記（和 S31 對推導列的處理相同）；`deliver` 註記仍只作用在它涵蓋的列。(5) **程式**：`src/core/delivery/state.ts` 的 `deliveryOf`；`test/delivery/state.test.ts` 的「a mark amendment goes with the mark it amends」一組。讀取面不用改：`closure.ts` 的 (b) 本來就帶入每一列的 `_causes[0]`，`judging-row.ts` 本來就留 `subtype` 與 `_causes` | FR-021 末列；Edge Cases；DECISIONS 2026-12-06 §5 |

### 修訂（2026-12-06，巢狀欄位的遮蔽；不是裁定）

起因：擁有者 2026-12-06 貼來的審查指出，由書籤轉成的標記把書籤當時記下的內容放在 `data.bookmark.context`（`browserUrl`、`lastCommand` 等），今天的 `sanitize` 只讀 `data` 最上層的字串欄位（`src/core/sanitize.ts:94`），遮不到。擁有者要求寫出設計（[當日紀錄](../../docs/records/2026-12-06/DECISIONS.md) §7）。

讀條文的結果：**F 段已經涵蓋巢狀欄位**。FR-051 寫「每個交付列的每個字串葉」，FR-092 寫「在任意字串葉植入」；今天的 `sanitize`、`sanitized_events` 與「以 `data.redactions` 為交付依據」都在刪除清單（R8、T055）。所以不擴充今天的機制，巢狀欄位由 Phase 4 的引擎處理。下面一列是 F 段對巢狀葉沒有寫到的事，全部是協調者定的，擁有者可以推翻。Phase 4 還沒有動工，這一列沒有任何程式。

| # | 修訂 | 落點 |
|---|---|---|
| S46 | (1) **走訪整棵 `data`，不靠欄位清單。** `redactForDelivery` 走訪交付列 `data` 的每一個字串值，不論深度，物件與陣列都進去。FR-051 的「依 072 的欄位形狀」不能用來挑葉：072 FR-002 的登記項目沒有 `data` 的欄位清單（2026-12-06 讀）。清單式的做法在同一週漏了三次：寫入時的 `REDACTED_FIELDS` 不含標記的文字、`POST /api/marker` 沒有呼叫偵測、`sanitize` 只認最上層。今天已知帶文字的巢狀葉：`bookmark.context.*`（由書籤轉成的標記）、`tool_input.*`（`agent:tool_call`）、`answers[].data`（`dns:dns_response`）、標頭物件的值。(2) **不改寫的葉是一張封閉的表，表裡只有結構，沒有內容。** 改寫它們會讓連結或驗證失效：`_ingest`、`_raw`、`_clock_anomaly`、`_source_time_rejected`（接收端自己寫的四個鍵，`RESERVED_DATA_KEYS`）整棵子樹；`_causes`；`subtype`；`markerId`；`redactions`（見第 5 點）；每個 `*_ref` 物件的 `file`、`sha256`、`encoding`；`system:delivery_mark` 的 `selector`。表以外的葉一律掃。表在 `src/core/delivery/redact.ts`，每一項附理由；一個測試在表新增一項而沒有理由時失敗。其餘的識別欄位（`command_id`、`flow_id`、`terminalId` 等）照常掃：規則是形狀規則，不會命中識別碼；真的命中時，寧可收件者那邊少一條連結，不要漏出一個值。(3) **規則拿得到葉的鍵與路徑。** FR-050 的標頭規則以標頭名稱判斷（`Authorization`、`Cookie`、`x-*-key` 等）；標頭今天有兩種存法：物件（名稱是鍵，值在鍵底下），或 `[名稱, 值]` 成對的陣列（`src/core/ingest.ts` 的 `detectHttpCredential` 兩種都讀）。引擎把葉的名稱交給規則：物件時是鍵（路徑的最後一段），成對陣列時是同一對的第一個元素。名稱符合標頭規則的葉整個替換，不論它在第幾層。(4) **`replacements[].field` 是 JSON Pointer（RFC 6901），從 `data` 起算。** `/command`、`/bookmark/context/lastCommand`、`/answers/0/data`。最上層的欄位也寫成 `/command`，只有一種寫法。用點號連接的寫法在鍵含點號時（標頭名稱、網域名稱當鍵）有兩種讀法；JSON Pointer 的跳脫只有兩條（`~0`、`~1`），兩個 verifier 各幾行就能實作。verifier 照 Pointer 在交付列的 `data` 找到字串，雜湊它的 UTF-8 位元組，與 `sha256` 比（FR-053 的字面不變）。一個葉裡替換了幾處，都只有一筆：雜湊的是替換後的整個葉。(5) **有替代的列不帶 `data.redactions`。** 那是寫入時算的位置，替換後位置不對，`hint` 還寫著原值的長度（FR-052：不保留長度）。沒有任何替代的列原樣交付，位元組與鏈上相同，`redactions` 留著。(6) **不掃的東西，寫明。** 物件的鍵不掃、不改寫（改鍵會撞鍵，結構也變）；數字與布林不掃（寫成數字的 PIN 偵測不到）。FR-092 的產生器只在字串值植入。(7) **深度已有上限。** 寫入端把第 64 層的容器換成它的 JSON 文字（071 FR-097，`src/core/ingest/depth.ts`），所以走訪不會無限深；那個字串是一個葉，由 FR-050 的「JSON 葉」規則掃它裡面的值。(8) **寫入端不動。** `scanWrite`（T051）仍只算最上層欄位的位置；交付不讀它（FR-051），巢狀葉在寫入時算位置沒有讀者。(9) **Phase 4 之前維持現狀。** 巢狀欄位今天遮不到，不為它擴充 `sanitize`。由書籤轉成的標記預設不交付（裁定 35 條件 4），詳情畫面顯示那些內容，操作者解除「不匯出」之前看得到。 | FR-050、FR-051、FR-053、FR-092；tasks T050–T054；plan「18 條路徑的去向」不變 |

### 修訂（2026-12-06，裁定 43：Q29）

擁有者對 Q29 回覆「提前」（[當日紀錄](../../docs/records/2026-12-06/DECISIONS.md) §8）。下面一列的第 1 項是裁定；第 2 到 4 項是協調者跟著定的做法，不是裁定。

| # | 修訂 | 落點 |
|---|---|---|
| S47 | (1) **遮蔽引擎排在 Phase 2、Phase 3 之前。** 提前的是 T050、T051，以及 T052 裡沒有鏈的四個出口（json、ndjson、timeline、HAR）。bundle 的 `system:redacted`、`http-bodies/<sha>.redacted`、verifier（T053）與 T055 的刪除留在 Phase 3 之後，和 bundle 第 5 版一起改（072 Q6：不另做一次改版）。(2) **切片**：R1 是純引擎與它的測試（`src/core/delivery/redact.ts`、T050 的 property test 與 S46 的固定案例），沒有呼叫者；R2 把引擎接進 `deliver`，四個沒有鏈的出口改用它，`DeliverySummary` 帶 `redacted`；R3 是匯出面的遮蔽區段（T054），動工前依 `docs/UIUX-STANDARD.md` 提案；寫入端的 `scanWrite` 排在 R2 之後。(3) **兩套並存的期間寫明。** R2 合併後到 Phase 3 之前，bundle 仍走過渡步驟（`transitional-mask.ts`、`sanitized_events`），其餘四個出口走新引擎。同一列在兩種出口的遮蔽結果會不同；manifest 與 `DeliverySummary` 各自照實寫。`sanitize`、`/api/sanitize` 在這段期間仍在，只對 bundle 有作用。(4) **R2 之前要先有 Q30 的答覆。** 規則集有沒有高熵規則，決定今天靠 span 遮掉的高熵字串在四個出口還遮不遮。R1 的引擎把規則集做成可增減的表，不等 Q30。 | tasks Phase 4 開頭；plan「順序」 |

### 修訂（2026-12-06，裁定 44：Q30）

擁有者對 Q30 的回覆是「不列入」（[當日紀錄](../../docs/records/2026-12-06/DECISIONS.md) §9；回覆是一段貼上的文字，紀錄裡照錄）。下面一列的第 1 項是裁定；第 2 到 6 項是協調者的讀法與跟著定的做法，不是裁定。

| # | 修訂 | 落點 |
|---|---|---|
| S48 | (1) **交付時的規則集不含高熵規則。** 高熵偵測留在寫入階段；交付不因為字串高熵就替換它。同一個字串同時符合 denylist、已知的機密格式或其他明確規則時，照那條規則替換。不新增介面、設定開關或高熵的確認流程。沒有符合任何明確規則的高熵機密可能原樣交付，這個剩餘風險已接受。(2) **FR-050 的規則清單不變**，它本來就沒有列高熵規則；條文加一句指向本裁定。寫入端的 `scanWrite`（T051）照今天的規則算位置，高熵在內；那些位置交付不讀（FR-051）。(3) **loot 值還不能算一道防線。** 裁定的文字寫明：loot 列不存原值，值的完整來源確認之前，不能把 loot 比對當成可靠的防漏。協調者核對過：`src/core/loot-detector.ts` 寫進列的是 `matches[].preview`（命中的那一行文字）與型別，沒有值的欄位；也沒有回傳整個專案 loot 值的函式。所以 R1 的引擎只證明「拿到值就會換掉」（FR-092 的 loot 案例），不證明值拿得到。R2 要先定值從哪裡來並驗證它完整，`loot` 規則才算數；在那之前對外的說明不得把它寫成已有的保護。(4) **並存期間，四個出口也繼續套用既有的 `sanitize` 結果。** 這一點改寫 S47 第 3 點：R2 之後 json、ndjson、timeline、HAR 先套用 `replacementsOf`（操作者用 `sanitize` 遮過的欄位），再過新引擎。S47 原本寫這四個出口只走新引擎；那樣一來，操作者已經遮過、而新規則集不認得的值（例如當時因高熵被標出的字串）會在這四個出口重新露出。裁定寫「既有操作者明確指定的遮蔽決定也不受影響」，協調者讀成這段期間不得如此。(5) **T055 之後的事沒有定。** `sanitize` 與 `sanitized_events` 照 R8 與 plan P9 刪除時，第 4 點保住的那些決定會消失。這是既有的計畫，不是本裁定定的；動工前另外問（Q32）。(6) **放行清單沒有定。** 寫入時的 `redaction.allowlist` 在交付時算不算，F 段沒有寫（Q31）。 | FR-050；tasks T051、T052；Q31、Q32 |

### 修訂（2026-12-06，裁定 45：Q31）

擁有者對 Q31 回覆「不算」（[當日紀錄](../../docs/records/2026-12-06/DECISIONS.md) §10）。下面一列的第 1 項是裁定；第 2、3 項是協調者跟著定的，不是裁定。

| # | 修訂 | 落點 |
|---|---|---|
| S49 | (1) **操作者的放行清單在交付時不算。** `redaction.allowlist` 不是交付規則集的一部分：一個值符合任何一條交付規則就被替換，不論它在不在放行清單裡。(2) **寫入端不動。** 放行清單在寫入時照今天的做法先於 denylist 與 loot 值檢查，命中的字串不標位置；`scanWrite`（T051）沿用。那些位置交付不讀（FR-051），所以放行清單在 Phase 4 之後只影響寫入時記下的位置。(3) **`policyVersion` 不含放行清單**（FR-050 的「規則集正規化」不把它算進去），引擎的輸入也沒有它。設定頁上放行清單的說明文字若寫著它影響匯出，T054 動工時一併改；那是畫面文字，動工前提案。 | FR-050；tasks T051、T054 |

### 修訂（2026-12-06，切片 R1：純遮蔽引擎；不是裁定）

裁定 43 提前的第一個切片（S47 第 2 點）已寫成 `src/core/delivery/redact.ts` 與它的測試，沒有呼叫者。下面一列全部是協調者定的做法，擁有者可以推翻。

| # | 修訂 | 落點 |
|---|---|---|
| S50 | (1) **R1 的規則只有三條**：操作者 denylist 的字面值、loot 值、標頭名稱規則。FR-050 的其餘規則（機密形狀、regex 寫法的 denylist 項目、指令列旗標、URL query、文字裡的 cookie、表單欄位、JSON 葉的鍵名、十六進位、操作者資訊）是下一個切片 R1b；FR-050 只列了名稱，動工前協調者先逐條寫定義。規則集不含高熵規則與放行清單（裁定 44、45）。(2) **介面**：`deliveryRedactionPolicy({ denylist, lootValues })` 每次交付建一次；`redactForDelivery(row, policy) → { data, replacements, hits }`。FR-050 簽名裡的 `unredactable` 與 `policyVersion` 不在本切片，是缺席，不是填零。(3) **不改寫的表只從 `data` 的根比對**（細化 S46 第 2 點）。巢狀的同名鍵是一般內容，照掃：寫入者可以任意巢狀，按名稱在任何深度略過，就是繞過引擎的路（把值放在 `tool_input.subtype`）。`subtype`、`markerId` 與 `*_ref` 物件的 `file`、`sha256`、`encoding` 只在值是字串時略過；那個位置放物件或陣列時照掃。`*_ref` 是陣列時不算 ref 物件。四個接收端鍵的名稱寫在引擎裡（引擎不能匯入 `ingest/stamp.ts`，它會載入資料庫模組），由測試與 `RESERVED_DATA_KEYS` 比對。(4) **葉的名稱**（細化 S46 第 3 點）：物件成員的名稱是鍵；陣列元素繼承陣列的名稱（`{"Set-Cookie": [a, b]}` 兩個元素都算 `Set-Cookie`）；成對規則蓋過繼承：長度 2、第一個元素是字串、本身又是陣列元素的陣列，第二個元素的名稱是第一個元素的文字。第三種形狀是 HAR 的寫法：本身是陣列元素、有字串成員 `name` 的物件，成員 `value` 的名稱是 `name` 的文字（S46 只列了前兩種；這一種今天沒有已知的寫入者，是為了插件送進來的資料）。(5) **標頭名稱規則**：`Authorization`、`Proxy-Authorization`、`x-*-key`、`x-*-token` 的規則 id 是 `header`，`Cookie`、`Set-Cookie` 是 `cookie`；不分大小寫，整個葉替換，字面值規則不再掃那個葉。**名稱一旦符合，對它底下的整棵子樹都有效**：物件與陣列裡的每個非空字串都整個替換，成對規則在裡面不再適用。原因是兩個重現過的漏洞：`{"Authorization": {"scheme": …, "token": …}}` 的值留著（物件成員改用自己的鍵當名稱），`{"Cookie": [["sid", 值]]}` 換掉的是名稱、留下的是值。已經等於替代值的葉不動，所以引擎對自己的輸出再跑一次沒有任何替代。(6) **字面值規則**：區分大小寫；比對任何 JSON 跳脫層級（葉常常是 JSON 文字，值裡的引號與反斜線在裡面是跳脫過的）；所有字面值的所有命中在原文上一次收齊，重疊的併成一段，規則取最先開始的那個（同起點取 `denylist`），相鄰而不重疊的各自一段；替換過的文字不再掃。同時在兩份清單裡的值算 `denylist`。寫成 `/…/` 的 denylist 項目在引擎裡就是那串字；要傳什麼由 R2 的呼叫者決定。(7) **深度**：`data` 是第 1 層，第 256 層以下的容器整個換成 `[REDACTED:too-deep]`，記一筆替代。寫入端把深度限制在 64；這是其他輸入的失敗即關閉，也讓走訪有上限。(8) **`policyVersion` 動工前要先解決的事**：把 denylist 與 loot 值雜湊進去、只取 12 碼，收件者可以拿猜測的值算同一個雜湊來比對，低熵的密碼可以被確認。R1b 定它的組成時要避開（例如只雜湊規則表本身，或加一個不外流的鹽）。(9) **已知缺口**：(a) 把 `/` 寫成 `\/` 的 JSON 文字（PHP 的預設）與把非 ASCII 字元寫成 `\uXXXX` 的 JSON 文字，字面值比不到；base64 的值常含 `/`。R1b 的 JSON 葉規則先解析再掃，可以補上能解析的葉；截斷的預覽仍比不到。(b) 每個葉對每個字面值掃一次，成本沒有量過；R2 接上時在 5 萬列以上量。(c) 列的 `hostname`、`sourceIP` 在 `data` 之外，引擎不看；操作者資訊規則（R1b）動工時一併決定。(d) loot 值的來源未定（S48 第 3 點）。(e) 鍵不掃（S46 第 6 點），所以本身就是機密值的鍵會留在 `data` 裡，也會再出現在 `replacements[].field` 的 Pointer 裡一次；FR-053 的列因此可能帶著它。(f) 以引號開頭或結尾的字面值會連 JSON 文字的結構引號一起換掉，`_collapsed` 的包裝字串之後可能不再是合法的 JSON。(g) 引擎用 `Object.keys` 走訪，只認 JSON 能表示的值；`Map`、`Date`、有 `toJSON` 的物件裡的內容掃不到。R2 交給引擎的必須是從儲存讀出、`JSON.parse` 過的列。(h) 「對自己的輸出再跑一次沒有替代」只對不是替代標記一部分的字面值成立；denylist 裡若有 `REDACTED` 這種字，第二次會換到標記本身。(10) **T050 的 I 案例**：引擎層級能寫的是 I1、I2、I5、I9、I12，已各有一個固定案例；I3、I6、I7、I10、I11 是出口層級，I4、I8 要 R1b 的規則，隨那兩個切片補。 | FR-050、FR-051、FR-052、FR-092；tasks T050、T051 |

### 修訂（2026-12-07，切片 R1b 的規則定義；不是裁定）

S50 第 1 點留給下一個切片的規則，在這裡逐條寫定。FR-050 只列了名稱；下面一列是協調者讀過現有偵測程式後定的做法，擁有者可以推翻。還沒有任何程式照它寫。

| # | 修訂 | 落點 |
|---|---|---|
| S51 | (1) **範圍。** R1b 仍是純引擎，沒有呼叫者。FR-052 的規則 id 自此是一張 13 項的封閉清單：R1 已有的 `denylist`、`loot`、`header`、`cookie`、`too-deep`，加上 `password-flag`、`userinfo`、`bearer`、`token`、`private-key`、`named`、`hex-key`、`pii`。FR-052 原本舉例的 `query` 併入 `named`（第 7 點）。不在 R1b：`unredactable`（附件，隨 R2、R3）、`scanWrite`（T052 之後）、跨列的 loot 值從哪裡來（第 12 點）。 (2) **規則怎麼合併**（推廣 S50 第 6 點）。標頭名稱規則最先，整個葉或整棵子樹，不變。其餘都是文字規則：每一條在葉的原文上回報區段，全部收齊後重疊的併成一段，一段換成一個 `[REDACTED:<id>]`、記一次命中。併段的 id 取最先開始的那一段；同起點依固定順序：`denylist`、`private-key`、`loot`、`token`、`bearer`、`userinfo`、`password-flag`、`cookie`、`header`、`named`、`hex-key`、`pii`。替換過的文字不再掃。 (3) **文字裡的標頭行**（I4）。葉的文字裡出現 `名稱: 值` 而名稱符合 S50 第 5 點的標頭名稱時（例如指令裡的 `-H`、原始 HTTP 文字），值到行尾或到包住它的引號為止整段替換，id 與結構的情況相同（`header` 或 `cookie`）。名稱前面不得是英數字元或連字號。 (4) **`password-flag`、`userinfo` 與發行者的 token：用寫入端已有的偵測器，不另寫一份。** `src/core/credential-detector.ts` 的 `detectCredentialUse` 回報的位置：`password_flag` → `password-flag`（任何程式的 8 個長旗標；29 個程式的短 `-p`；curl 的 `-u`），`url_userinfo` → `userinfo`（只換密碼那一段），`token_literal` → `token`（6 個發行者的形狀）。它的 `auth_header` 不用，由第 3 點取代（那一條不要求有 scheme）。R1b 不擴充旗標清單：擴充改的是這一個偵測器，寫入與交付同時受益，是另一個切片。今天已知認不得的寫法：沒有 scheme 的 `使用者:密碼@主機`（impacket 的工具）、`/p:<值>`（xfreerdp）、`-U 使用者%密碼`（smbclient）、curl 的 `-b`。**成本**：協調者量過（2026-12-07，本機 Node 24.12），`fromUrlUserinfo` 的樣式在一段全是英數字元的文字上是平方成本：8,192 個字元 45 ms，65,536 個字元 3.3 秒。這個樣式今天也在寫入路徑上對每個指令執行。R1b 先把它改成線性且不改變任何命中，等價與上限的測試照 `test/secret-patterns-linear.test.ts` 的寫法；做不到時，這三條只套在 4,096 個 code unit 以下的葉，超過的葉由 `uri_userinfo_credentials` 形狀整段替換。 (5) **`secret-patterns.ts` 的 22 個形狀，逐一定去向。** `loot`：`DETECT_AS_LOOT` 的九個（`crypt_password_hash`、`ntlm_hash_pair`、`private_key_header`、`aws_access_key`、`jwt_with_json_payload`、`named_secret_value` 的第 1 組、`database_url`、`shadow_entry`、`basic_auth_header`），取值的組別與 loot 偵測相同。這就是寫入時 loot 偵測在同一段文字上會找到的值；引擎自己比對，不需要誰把值傳進來。`token`：`github_pat`、`gitlab_pat`、`slack_token`、`npm_token`、`huggingface_token`、`prefixed_api_key`、`google_oauth_client_secret`、`jwt_three_segment`。`private-key`：PEM 標頭到最近的結尾；沒有結尾時到葉的結尾（截斷的金鑰整段換掉）。`bearer`：`Bearer` 後面接至少 16 個 token 字元；不用原來的 `bearer_token` 形狀，它沒有長度下限，會把 `WWW-Authenticate: Bearer realm="…"` 的 `realm` 換掉（探針確認）。**另外不採用的三個**：`named_secret_assignment`（名稱後面接受空白當分隔，`invalid token provided` 的 `provided` 會被換掉，探針確認；由第 7 點較嚴格的規則取代）、`der_base64_key`（`MII` 開頭的 base64 是任何 DER 結構，公開憑證也符合；裁定 44 要求不因外形就遮掉編碼內容）、`uri_userinfo_credentials`（只當第 4 點的後備）。**照搬的兩個已知誤判**：`crypt_password_hash` 符合 `awk` 指令裡的 `$1$2`；`database_url` 符合沒有帳密的連線位址（`redis://10.0.0.5:6379`）。這是 loot 偵測今天的誤判，交付時會變成替代。修它們會改變 loot 偵測記下的列，不在 R1b。 (6) **寫成 `/…/` 的 denylist 項目**（改寫 S50 第 6 點的最後一句）。開頭與結尾是 `/`、長度大於 2 的項目是樣式，讀法與 `src/core/redaction.ts` 相同。比對的方式也與寫入端相同：對葉裡每一段 16 個以上的 token 字元（`[A-Za-z0-9_\-./+=]`）測試，符合的整段替換。這樣同一個項目在寫入與交付命中同樣的東西；短於 16 個字元的值要用字面的項目。不能編譯的項目讓 `deliveryRedactionPolicy` 丟出錯誤，訊息帶項目在清單裡的位置、不帶內容，交付因此失敗而不是少一條規則。字面的項目照 R1：任何長度、任何位置，只換字面值本身（寫入端標的是包含它的整段 token）。 (7) **`named`：名稱像機密的值。** 名稱的判斷只有一個函式，兩個條件擇一：(a) 轉小寫、去掉非英數字元後包含 `password`、`passwd`、`passphrase`、`secret`、`credential`、`apikey`、`accesskey`、`privatekey`、`sessionid`、`sessid` 之一；(b) 在大小寫交界與非英數字元處切開後，有一段等於 `pass`、`pwd`、`token`、`jwt`、`auth`、`authorization`、`signature`、`sig`、`session`、`sid`、`pin`、`otp` 之一。刻意不列：`key`、`code`、`id`、`user`、`hash`（太常是一般資料）。**文字裡的三種寫法**，名稱是一串英數字元與 `_`、`.`、`-`、`[`、`]`、`%`：`名稱=值`（名稱前面是葉的開頭、空白、引號或 `?`、`&`、`;`；值到 `&`、`;`、`#`、空白、引號、`<`、`>` 或葉的結尾，以引號開頭時到對應的引號；URL query、表單 body、環境變數的寫法都是這一種）；`名稱: 值`（值到行尾，以引號開頭時到對應的引號）；JSON 文字裡的 `"名稱": "值"`，任何跳脫層級。JSON 的結尾引號用計數判斷，不用樣式：開頭引號前有 n 個反斜線時，前面的反斜線數除以 2n+2 餘 n 的引號才是結尾；值不是字串（數字、布林、物件、陣列）時這一條不替換，裡面的內容由其他規則照掃。**結構的情況**：葉的名稱（S50 第 4 點）通過判斷時整個葉替換，並像標頭名稱一樣對它底下的整棵子樹有效。例外是 `data` 根上 RedLog 自己的識別欄位，列在引擎裡一張有理由的封閉表，目前一項：`session_id`（AI 來源的工作階段識別碼）。一個測試拿 `test/kinds/examples.ts` 的每個範例列檢查：根的鍵被名稱判斷命中而不在表裡時失敗。表裡的欄位只免除名稱規則，內容仍由其他規則掃。 (8) **`hex-key`。** 一段連續的十六進位字元，長度至少 32，前後不是英數字元，而且同一行、它前面 64 個 code unit 之內有關鍵字：`key`、`apikey`、`secret`、`token`、`password`、`passwd`、`pwd`、`ntlm`、`hmac`、`auth`、`session`、`signature`，關鍵字前後不是英文字母，不分大小寫。`hash`、`sha`、`md5`、`checksum`、`digest` 不是關鍵字：檔案雜湊是證據（裁定 44）。 (9) **`pii`（選用）。** 政策多一個選用的輸入 `pii: { home, user, host }`，由呼叫者讀作業系統後傳入，引擎不自己讀。三個樣式由 `src/core/operator-pii.ts` 同一個建構函式產生（家目錄後面不得接英數字元；使用者名稱至少 3 個字元且前後有字界；主機名稱照字面），不另寫一份。替代值都是 `[REDACTED:pii]`；今天的 `<home>`、`<user>`、`<host>` 在 R2 接上的出口會改成它。列上 `data` 以外的 `hostname` 欄位（每一列都帶操作者的主機名稱）由 R2 的 `deliver` 處理，FR-053 怎麼記這一種替代也在 R2 定。 (10) **`\/`**（S50 第 9 點 (a) 的前一半）。`literalAtAnyEscaping` 也接受 `/` 前面的反斜線，denylist、loot 值與 `pii` 的字面值因此比得到 PHP 預設寫法的 JSON 文字。同一個函式今天也給 `scrubOperatorPii` 用，那條路徑會多換掉這一種寫法。線性時間的性質要保住（反斜線接 `/` 併成同一段，照該檔既有的做法）。`\uXXXX` 寫法的非 ASCII 字元仍比不到。 (11) **`policyVersion` 只涵蓋內建的規則表**（解決 S50 第 8 點；改寫 FR-050 的那一句）。它是引擎內建規則的正規化描述的 sha256 前 12 碼：規則 id 與順序、每個樣式的原文、名稱清單、關鍵字清單、不改寫的表、深度上限，加上偵測器匯出的同樣描述（8 個長旗標、短 `-p` 的 29 個程式、樣式原文）。操作者的 denylist、loot 值與 `pii` 的值都不進雜湊；交付紀錄對這些輸入只記數量與開關。原因：把值雜湊進一個隨交付送出去的 12 碼，收件者可以拿猜測的值算同一個雜湊來確認。同一個版本的程式對任何專案給出同一個 `policyVersion`；它回答「用哪一版規則」，不回答「操作者設了什麼」。 (12) **loot 值的來源：查過了，還沒有定。** loot 列存的 `preview` 是命中那一行去掉頭尾空白後的前 200 個字元（`lineExtractor`），值在第 200 個字元之後或被切斷時就不在裡面；一段文字超過 500 個新值時多的不記；關掉的 loot 規則不記列。所以 loot 列不能當值的來源。第 5 點的 loot 形狀給的是「同一段文字裡的值」，與寫入時的涵蓋相同。跨列的那一半（值在一列的輸出裡被認出，在另一列以沒有形狀的樣子出現，例如寫在標記的說明裡）需要專案範圍的值清單，三種做法各有代價：每次交付重掃整個專案、寫入時另存一份值、只掃這次交付的列。這是 Q33，R2 動工前問。引擎的 `lootValues` 輸入留著，R1b 不依賴它。 (13) **不涵蓋的，寫明。** 第 4 點列的旗標寫法；名稱只有 `key` 的參數（例如某些服務把 API 金鑰放在 `key=`）；數字與布林的值（S46 第 6 點）；JSON 文字裡機密名稱底下的物件或陣列（第 7 點只換字串值）；`名稱: 值` 一律換到行尾，同一行後面的內容一起不見；插件登記的 loot 規則與 denylist 項目引擎不執行（它們在有時間上限的 worker 裡跑，引擎是同步的純函式；loot 的值只能由 `lootValues` 進來，denylist 見 Q34）；第 5 點照搬的兩個誤判。 (14) **T050 的 I 案例。** R1b 補 I4（同一個 bearer 值在結構的標頭、文字裡的標頭行、單獨的 `Bearer <值>` 三處都被替換）與 I8 的引擎層級（`pii` 開與關）。「每個出口」的那一半在 R2。 | FR-050、FR-052、FR-092；tasks T050、T051；Q33、Q34 |

### 修訂（2026-12-07，裁定 46：Q33）

擁有者對 Q33 回覆「從來源列重算」（[當日紀錄](../../docs/records/2026-12-07/DECISIONS.md) §2）。下面一列的第 1、2 項是裁定與問題裡寫明的代價；第 3 到 7 項是協調者的讀法與跟著定的做法，不是裁定。還沒有任何程式照它寫。

| # | 修訂 | 落點 |
|---|---|---|
| S52 | (1) **跨列的 loot 值在交付時從來源列重算。** loot 列的 `_causes` 指向文字產生那筆命中的列。交付時沿 `_causes` 讀回來源列，對它的文字重跑 loot 的形狀，得到的值作為引擎的 `lootValues`。不新增儲存：專案資料庫不多一份值。(2) **問題裡寫明、隨裁定接受的漏失。** 沒有來源列的文字（直接送進 API 掃描的文字）；已關閉的 loot 規則（關掉的規則不記列）；來源列已被清掉的值。這三種情況的值不會進 `lootValues`，在別的列以沒有形狀的樣子出現時換不掉。(3) **讀哪些 loot 列：整個專案的，不只這次交付的。** 這是協調者定的。只讀這次交付的 loot 列的話，一個值的 loot 列被排除在交付之外、值卻寫在一筆交付的標記說明裡時，它會原樣交付。代價是每次交付多讀一輪 loot 列與它們的來源列；R2 接線之前在 5 萬列以上的專案量過這一輪的成本，量不過就在 R2 的 PR 裡寫明並回來問。(4) **重算的文字照寫入時的組法。** 寫入時掃的是 `command`、`stdout`、`stderr`、`output` 四個欄位以換行接起來的文字（`src/core/ingest.ts`）；重算用同一個組法，值的下限同樣是 6 個字元，單一值同樣截在 500 個字元。(5) **協調者查到、R2 要處理的三個缺口，都還沒有定。** (a) 終端機 session 的輸出與背景指令的後續輸出是分塊寫入的，寫入時每一塊接上同一來源前一塊的尾段再掃（`sessionTail`），所以橫跨兩塊的值掃得到；只重掃 `_causes` 指到的那一列掃不到。R2 要嘛連前一塊一起重掃，要嘛把它列為第四種漏失，動工時定並有測試。(b) `ingest.ts` 有一條在偵測器沒有 `findMatches` 時走的路徑，呼叫 `scan` 時不帶來源列的 id，寫出的 loot 列沒有 `_causes`。`LootDetector` 類別有 `findMatches`，所以這條路徑極可能只有測試用的替身會走；協調者沒有逐一查設定偵測器的呼叫端，R2 動工時確認。(c) 插件可以登記 loot 樣式（`registerLootPatterns`）。重算時跑不跑插件的樣式、怎麼限時，沒有定；它與 Q34（插件登記的 denylist 項目）是同一類問題。(6) **`loot` 作為跨列防線的狀態。** S48 第 3 點要求「先定值從哪裡來並驗證它完整」。來源自此已定；驗證是 R2 的工作。R2 合併之前，對外的說明仍不得把跨列的 loot 比對寫成已有的保護；R2 之後的說明要列出第 2 點與第 5 點留下的漏失。同一段文字裡的 loot 形狀（S51 第 5 點）不依賴本裁定。(7) **`policyVersion` 不變。** loot 值不進雜湊（S51 第 11 點）。FR-051 也不受影響：重算讀的是列的內容，不是寫入時記下的位置。 | FR-050；tasks T051、T052；Q34 |

### 修訂（2026-12-07，切片 R1b-1b 實作時定的；不是裁定）

S51 第 2 到 6 點與第 11 點、第 14 點的 I4 已寫成程式；引擎仍沒有呼叫者。下面一列是實作與獨立審查之後協調者定的或改寫 S51 的，擁有者可以推翻。第 1、2、4、7 點來自獨立審查的發現（[當日紀錄](../../docs/records/2026-12-07/DECISIONS.md) §4）。

| # | 修訂 | 落點 |
|---|---|---|
| S53 | (1) **同起點的順序，改寫 S51 第 2 點。** 新的順序：`denylist`、`private-key`、`cookie`、`header`、`userinfo`、`password-flag`、`bearer`、`token`、`loot`、`named`、`hex-key`、`pii`。原則是知道上下文的規則先於泛用的形狀。S51 的順序把 `loot` 排在 `header` 與 `password-flag` 之前；loot 的泛用形狀 `named_secret_value` 取的值與 `x-…-token: 值`、`--password=值` 的值同起點，於是同一個值寫在文字裡標成 `loot`、寫成鍵的值時標成 `header`，與 S51 第 3 點「id 與結構的情況相同」矛盾。最先開始的那一段仍然優先，這個順序只用在同起點。留下的兩個後果：`Authorization: Basic …` 的 loot 形狀從名稱開始比，所以從名稱起整段換成 `[REDACTED:loot]`，名稱不留；payload 是 JSON 的 JWT 標成 `token`，不是 `loot`。(2) **文字裡的標頭行，補 S51 第 3 點。** `x-…-key`、`x-…-token` 的名稱在文字裡只收英數字元與連字號（結構的規則較寬，鍵可以是任何文字）。名稱可以緊接在 JSON 文字裡跳脫過的換行之後（反斜線接 `n`、`r` 或 `t`）：S51 第 3 點「名稱前面不得是英數字元」照字面會把那個 `n` 當成英數字元，JSON 文字裡的標頭因此全部漏掉。值的結尾：真正的換行；名稱前面緊貼引號時到對應的結尾引號；否則到葉的結尾。結尾引號用反斜線計數判斷，與 S51 第 7 點同一條規則（開頭引號前有 n 個反斜線時，前面的反斜線數除以 2n+2 餘 n 的同款引號才是結尾），值裡跳脫過的引號不會讓值提早結束。JSON 文字裡兩個字元的 `\n` 不算行尾：後面的內容一起換掉，寧可多換。(3) **`bearer`，補 S51 第 5 點。** `Bearer` 前面不得是英數字元；後面至少 16 個 `[A-Za-z0-9_\-.~+/]`，結尾可以接 `=`；只換值，`Bearer` 這個字留著。(4) **偵測器，補 S51 第 4 點。** 引擎只向 `detectCredentialUse` 要 `password_flag` 與 `url_userinfo`。`token_literal` 不要：引擎自己的 token 形狀涵蓋偵測器六個形狀裡的五個，第六個（AWS key id）由 loot 形狀涵蓋，位置相同；而偵測器替 token 去重的做法是「已回報的項目數 × token 數」，同一段文字裡兩者都很多時是平方成本。寫入路徑上的指令很短，不受影響，所以這一片不改偵測器。偵測器回報了憑證而沒有位置時（例：旗標前面有重導向的指令），整個葉換掉。(5) **形狀的命中不設長度下限。** 寫入端對 loot 值有 6 個字元的下限，那是跨列比對用的（S52 第 4 點）；同一段文字裡形狀命中的值照換。(6) **`policyVersion`。** 它是 `deliveryRedactionPolicy` 回傳的 policy 物件上的一個欄位，沒有另外的匯出。雜湊的描述包含：格式編號、13 個 id 與同起點的順序、標頭名稱規則（四個名稱各自的 id 與 `x-…` 的樣式）、各文字樣式的原文與旗標、loot 與 token 形狀的原文與取值的組別、不改寫的表（說明文字與實作它的三個樣式）與依種類不改寫的表、深度上限、偵測器的描述（8 個長旗標、29 個程式、四個樣式的原文）。描述裡的鍵名也在雜湊之內。它不涵蓋函式的邏輯（值在哪裡結束、區段怎麼合併）：那種改動改的是程式與測試，這個值不會跟著變。內建樣式在建 policy 時編譯，不在模組層級。(7) **文字沒有變的葉不回報。** 值已經是替代標記的標頭行，再跑一次不產生替代紀錄，也不丟掉列上的 `redactions`。同一個葉另有別的替換時，那個已是標記的值仍計一次命中；這是已知的小誤差，沒有修。(8) **`/…/` 的 denylist 項目，確認 S51 第 6 點。** 長度剛好 2 的 `//` 是字面值；不能編譯的項目讓 `deliveryRedactionPolicy` 丟出錯誤，訊息帶它在清單裡的位置、不帶內容。(9) **已知不涵蓋，補 S51 第 13 點。** 都是寫入端偵測器今天的限制，交付沿用；擴充偵測器是另一個切片（S51 第 4 點）。短 `-p` 與 curl 的 `-u` 只在一段文字的前 32 個簡單指令裡找，遇到讀不懂的 token 或 here-document 之後不再找，所以很長的輸出或腳本後段的這兩種寫法認不得；長旗標、URL 裡的帳密、標頭行與各形狀是對整段文字比的，不受這個限制。指令前面有提示字元（`$ curl -u …`）時，這兩種寫法認不得。全是數字的短 `-p` 值被當成連接埠。同一段指令文字在一個葉裡出現兩次時，位置可能落在第一次出現的地方（讀程式的推論，沒有重現）。`-----BEGIN PGP PRIVATE KEY BLOCK-----` 不符合 PEM 標頭的樣式。(10) **留給 R1b-2。** 寫成 JSON 鍵的標頭名稱（文字裡的 `{"Cookie": "…"}`）這一片不認。S51 第 7 點的名稱清單沒有 `cookie`，所以 R1b-2 的三種文字寫法要同時認標頭名稱規則的名稱，id 照標頭規則。(11) **測試量得到與量不到的。** 固定案例、I4、每個輸入一個案例的線性上限（128 KiB、3 秒；同步的樣式比對不會被測試的逾時打斷，所以輸入刻意小）。上限測試的每個輸入只重複一種單位，量不到兩種東西同時很多的情況；第 4 點的平方成本就是這樣漏過測試、由獨立審查讀程式找到的。R2 接線之前在真實大小的列上量（S52 第 3 點）。 | FR-050、FR-052、FR-092；tasks T050、T051 |

### 修訂（2026-12-07，切片 R1b-2 實作時定的；不是裁定）

R1b-2 把修訂 S51 第 7 到 9 點寫成程式（`named`、`hex-key`、`pii`）。下面是實作與獨立審查之後定下來的，都是協調者的決定；其中第 4 點改掉 S51 第 7 點的一張清單，第 10 點改掉 S50 第 5 點的一個說法。經過見 [當日紀錄](../../docs/records/2026-12-07/DECISIONS.md) §5。引擎仍沒有呼叫者。

| # | 修訂 | 落點 |
|---|---|---|
| S54 | (1) **同起點的順序，改寫 S53 第 1 點。** 新的順序：`denylist`、`private-key`、`cookie`、`header`、`userinfo`、`password-flag`、`named`、`bearer`、`token`、`loot`、`hex-key`、`pii`。`named` 移到泛用形狀之前，理由與 S53 相同：同一個值寫在文字裡與寫成鍵的值時要標同一個 id。後果：`api_key=值` 自此標 `named`，不是 `loot`；`--password=值` 仍是 `password-flag`。 (2) **名稱的判斷**照 S51 第 7 點，一個函式。切段的做法：先在每一段非英數字元處切開，再在大小寫交界切（小寫或數字後面接大寫；連續大寫後面接「大寫加小寫」）。清單用自有屬性比對，名稱 `constructor`、`toString` 不算。已知認不得：黏在一起又沒有大小寫變化的名稱（`csrfmiddlewaretoken`、`accesstoken`）。 (3) **結構的情況。** 標頭名稱規則先判；名稱通過時整個葉換成 `[REDACTED:named]`，對底下整棵子樹有效。**名稱只在它被引入的地方判斷一次**：物件的成員、成對規則的第二個元素、`{name, value}` 的 `value`。陣列元素繼承的名稱不再判斷，上一層已經判過。這有兩個效果：根鍵 `session_id` 的豁免對它底下的陣列也成立（第一輪的寫法在陣列元素上失效）；一個很長的名稱配很多元素不再是「名稱長度 × 元素數」的成本（獨立審查量到 128 KiB 要 103 秒）。豁免只免除名稱規則，內容仍由文字規則掃；更深處的同名鍵不豁免。 (4) **`名稱=值` 與 `名稱: 值`，改寫 S51 第 7 點的起點。** S51 寫的是一張封閉清單（葉的開頭、空白、引號、`?`、`&`、`;`）。那張清單會漏：名稱前面是 `{`、`$`、`*`、`|` 或路徑的反斜線時（名稱例如三個字母的 `pwd`），值都原樣留下（獨立審查重現；loot 的形狀只認得 `password`、`token`、`secret`、`api_key` 幾個名稱，其餘名稱沒有別的規則接住）。新的起點：名稱前面不是名稱字元（任何其他字元，或葉的開頭），或緊接在跳脫過的換行之後（反斜線接 `n`、`r`、`t`）。名稱不通過判斷時從下一個字元重試，所以 `\n` 後面的名稱找得到。`=` 兩邊不得有空白（`名稱 = 值` 不算這種寫法；有空白的寫法由 loot 的形狀接住它認得的名稱）。`=` 的值到 `&`、`;`、`#`、空白、引號、`<`、`>` 或葉的結尾；停在引號時，引號前的反斜線不算值。`:` 的值到行尾。以引號開頭的值到對應的結尾引號、真正的換行或葉的結尾，只換引號裡面。`:` 的名稱前面緊貼引號時，值到那個引號的結尾引號（`-H "名稱: 值"` 的寫法）；這一條先於「值以引號開頭」，否則 `-H "Authorization:" x` 的結尾引號會被當成值的開頭。 (5) **引號鍵。** `"名稱": "值"` 在任何跳脫層級，單引號也收（Python 的 dict 寫法；S51 只寫了 JSON）。鍵由引號界定，所以鍵裡可以是任何字元，除了引號、反斜線與換行：含空白的鍵（例如 `Client` 加一個空白再加 `secret`）寫成真正的物件鍵時會被換掉，文字裡也要一致。三個引號（鍵的開頭、鍵的結尾、值的開頭）前面的反斜線數必須相同，否則不算。值不是字串時不替換。名稱不通過判斷時從值的開頭引號繼續找，巢狀 JSON 字串裡的鍵因此找得到。 (6) **標頭名稱規則的名稱在這三種寫法裡用標頭規則的 id**（S53 第 10 點留下的）：文字裡的 `{"Cookie": "…"}` 標 `cookie`。 (7) **`hex-key`** 照 S51 第 8 點。關鍵字只在切下來的 64 個 code unit 視窗裡找，所以剛好從視窗第一個字元開始的關鍵字不論前面是什麼都算。 (8) **`pii`** 照 S51 第 9 點。引擎呼叫 `operatorPiiReplacements` 時三個成員一律傳入，缺的傳空字串：那個函式對 `undefined` 的成員會改讀作業系統，引擎不得讀它所在的機器。 (9) **已經是替代標記的區段不算替代。** 合併後的區段文字剛好是一個標記（13 個 id 之一）時丟掉；名稱規則下整個葉剛好是任何 id 的標記時不動。`名稱[REDACTED:id]`（名稱字元集含 `[`）會被讀成名稱 `名稱[REDACTED` 加值 `id]`：只有值剛好是「id 加 `]`」時不替換，其他情況照換。S53 第 7 點記的小誤差（已是標記的標頭值在同一個葉另有替換時多計一次命中）因此消失。 (10) **原則：可以多換，不可以少換。改寫 S50 第 5 點的說法。** S50 寫「引擎對自己的輸出再跑一次沒有任何替代」。這只在值剛好是一個標記時成立。第二次執行可能多換：`名稱=p&c=1`（名稱是 loot 的形狀也認得的名稱，值只有一個字元）第一次只換值，第二次 loot 的形狀把 16 個字元的標記連同 `&c=1` 讀成一個長值，尾巴一起換掉；兩個相鄰的標記會被讀成一個值；`pii` 的值若是 `REDACTED` 的一部分會換到標記裡面。這些都不洩漏。要讓它們不變，引擎就得把「看起來像自己輸出」的文字放過，而引擎分不出自己的標記與別人寫進來的同樣文字；writer 第一輪加的跳過條件就讓 `名稱[REDACTED:header]: 值` 的值留下（獨立審查重現），已改成第 9 點的寫法。協調者沒有查產品裡有沒有對引擎的輸出再執行一次的路徑；有的話後果是多換。 (11) **loot 的分組區段不吃引號前的反斜線。** `named_secret_value` 取值的樣式不含引號但含反斜線，JSON 文字裡結尾引號的反斜線因此被當成值的一部分換掉，外層的 JSON 文字就壞了。這在 R1b-1b 就有。現在區段結尾後面是引號時，往回退過緊貼的反斜線。 (12) **`policyVersion`** 的描述多了：兩張名稱清單、切段的兩個樣式、根鍵豁免表（鍵與理由）、`名稱=值` 與引號鍵的樣式、未加引號的值的停止字元、十六進位的兩個樣式與視窗大小、以及 `operatorPiiReplacements` 對固定佔位值建出的三個樣式（它的建法改了，版本就動；操作者的值不進雜湊）。 (13) **已知不涵蓋，補 S51 第 13 點。** 以引號開頭的值在真正的換行結束，後面的行留著；SQL 的寫法（值裡把引號連寫兩次代表一個引號）在第一個引號結束；`\"名稱\":\n \"值\"` 這種冒號後面先接跳脫換行的寫法；XML 元素（`<名稱>值</名稱>`）；含另一種引號的引號鍵；`\x` 加名稱（`x` 是名稱字元，整段不通過判斷）。**已知多換**：名稱有 `auth`、`session` 一段的環境變數（`SSH_AUTH_SOCK=`、`XDG_SESSION_ID=`、`DBUS_SESSION_BUS_ADDRESS=`）；`名稱: 值` 一律換到行尾。 (14) **測試。** I8 的引擎層級（`pii` 開與關）已有固定案例。`test/kinds/examples.ts` 每個範例列的每個根鍵都拿去探一次：被名稱規則命中的根鍵必須在豁免表裡，目前只有 `session_id`。線性上限多了新樣式的單位與四個走訪的案例（很長的鍵配很多元素）。性質測試的模型補上名稱規則；它的名稱判斷是照規格另寫的一份，不是不同的依據。 (15) **沒有量的。** 名稱判斷對每個被引入的名稱執行一次，在真實大小的列上沒有量過；R2 接線之前與 S52 第 3 點一起量。 | FR-050、FR-052、FR-092；tasks T050、T051 |

### 修訂（2026-12-07，裁定 47：Q34）

擁有者對 Q34 回覆「字面算，樣式不算」（[當日紀錄](../../docs/records/2026-12-07/DECISIONS.md) §6）。第 1、2 點是裁定與問題裡寫明的代價；第 3、4 點是協調者的讀法。

| # | 修訂 | 落點 |
|---|---|---|
| S55 | (1) **插件登記的字面 denylist 項目在交付時算。** 交付的 denylist 是操作者的項目加上交付當時已登記的插件的字面項目；替代值都是 `[REDACTED:denylist]`。 (2) **插件登記的樣式項目（`/…/`）在交付時不執行。** 它需要時間上限（寫入端在有時間預算的 worker 裡跑），引擎是同步的純函式。代價隨裁定接受：只有某個插件的樣式認得的值，在「已遮蔽」的交付裡原樣送出。 (3) 協調者的讀法，不是裁定：插件的項目是不是樣式，用與操作者項目相同的判斷（開頭與結尾是 `/`、長度大於 2）；被判成樣式的插件項目整個略過，不當成字面值。操作者自己寫的同一個樣式仍是操作者的項目，照 S51 第 6 點執行。「已登記」指交付當時啟用中的插件；停用的插件的項目不算。合併由 R2 的呼叫者做，引擎的輸入不變。 (4) 還沒有做：沒有任何程式照它寫（R2）。交付畫面要不要說明「插件的樣式不在交付時執行」在 R3 定。問的時候協調者說明今天沒有任何內建插件登記這種項目；那是對 `plugins/` 的一次搜尋，沒有看使用者自己裝的插件。 | FR-050；tasks T052；Q34 |

### 修訂（2026-12-07，切片 R2 的範圍與切片 R2a；不是裁定）

R2 把遮蔽引擎接到出口。動工前對照程式定了範圍與切片；R2a 把修訂 S52（裁定 46）的重算寫成程式。下面都是協調者的決定，其中第 6 點補上 S52 沒有寫到的一個來源，第 7、8 點定了 S52 第 5 點的兩個缺口，第三個缺口（第 9 點）已向擁有者提出（Q35）。經過見 [當日紀錄](../../docs/records/2026-12-07/DECISIONS.md) §7。`lootValuesAt` 還沒有呼叫者；S48 第 3 點的限制不變：R2b 合併之前，對外的說明不得把跨列的 loot 比對寫成已有的保護。

| # | 修訂 | 落點 |
|---|---|---|
| S56 | (1) **R2 的範圍是四種檔案格式。** json、ndjson、timeline、HAR（含 `GET /api/export/har`，它用同一個 writer）。API 的列讀取（`GET /api/events`、`/api/events/search`、`/api/http-body/:sha`、`/api/terminal/replay`）不在 R2；它們留在 T052 的其餘部分，在那之前只套用過渡步驟。依據是 S47 第 1 點：提前的只有四種格式。後果寫明：R2 合併後，同一列從匯出檔出去有新引擎的遮蔽，從 API 讀取出去沒有。 (2) **切片。** R2a：`lootValuesAt`，沒有呼叫者（本修訂第 4 到 8 點）。R2a-2：引擎的字面值前置篩選（第 10 點）。R2b：`deliver` 接線與 json、ndjson、timeline。R2c：HAR 的 writer 與 `GET /api/export/har`。每一片獨立審查後才合併。 (3) **引擎的輸入由誰組（R2b 的計畫，實作時以 R2b 的修訂為準）。** 匯出在 `worker_threads` 的 worker 裡跑（`src/main/services/export-worker.ts`），worker 有自己的模組狀態：主行程登記的插件 denylist 與插件 loot 樣式在那裡都是空的。一次匯出跑三次 `deliver`（計畫、重驗、寫出），三次的列摘要必須相同，所以三次的輸入要一樣。操作者的 denylist 讀專案設定（`plan.policyFingerprint` 已涵蓋整份設定）；插件的字面項目由主行程在派工時放進 task；`lootValues` 在 worker 裡照快照重算；`pii` 在 `scrubPii` 開時由呼叫者讀作業系統。 (4) **`lootValuesAt(snapshot)` 讀什麼。** 快照內兩層的每一列 loot（分頁讀完）；每一列 `_causes` 裡每個非空字串是一個來源列的 id；每個不同的 id 讀一次來源列。回傳排序、不重複的值，與五個計數：`lootRows`、`withoutCause`、`sourceMissing`、`sourcesRead`、`sidecarMissing`。不匯入偵測器，不讀時鐘，不把任何值寫進錯誤訊息。 (5) **重建哪些文字。** 只有 shell 列有文字可重建，因為寫入端只掃 shell 列（`src/core/ingest.ts` 的 `enrich`）。三種，適用的都掃，結果取聯集。(A) 列有純量的 `command`、而且不是 `command_start`：指令文字、`stdout`、`stderr`、`output` 四者中非空的，以換行接起來。(B) `session_output`、有終端機、`stdout` 非空。(C) `command_output`、有 `command_id`：`stream` 是 `stderr` 就讀 `stderr`，否則讀 `stdout`。 (6) **大輸出在 sidecar。這一點是實作時才發現的，S52 沒有寫。** `command_end` 的 `stdout`／`stderr` 超過 4096 個字元時，寫入端在 loot 掃描**之後**把它搬進 sidecar 檔，列上只剩 `stdout_ref`／`stderr_ref`。只讀列的重算會漏掉所有長輸出裡的值。所以 (A) 在欄位不在列上、而 ref 的 `encoding` 是 `text` 時，以 `readBody` 讀回全文。不用 `readBodyForDelivery`：它在雜湊不符時丟例外，找值的掃描不該因此停下一次交付。檔案讀不到或讀取丟例外：這個欄位當作沒有，`sidecarMissing` 加一。 (7) **S52 第 5 點的缺口 (a)：補上，不列為第四種漏失。** (B) 與 (C) 的來源列是分塊寫入的。重算在同一張表裡往前找同一來源的前幾塊（同一個終端機；或同一個 `command_id` 與同一個 `stream`），範圍是來源列之前的 2,000 列（rowid 的有界範圍掃描），取到合計至少 4096 個字元為止，尾段是它們照寫入順序接起來的最後 4096 個字元。**「這一塊本身」與「尾段接這一塊」兩段文字都掃。** 理由是獨立審查的發現：重建的尾段可能比寫入端當時的長（寫入端在 `session_start`、`session_end`、`final` 的那一塊、重啟、換專案、同時超過 64 個串流時清掉尾段），而前綴不只是多掃：接在一塊前面會讓樣式比到另一個更長的字串，或讓以行首為準的樣式比不到，寫入端當時從這一塊單獨找到的值就不在清單裡。不模擬那些清空點：重啟與換專案在資料裡沒有記號。 (8) **S52 第 5 點的缺口 (b)：計數，略過。** 沒有 `_causes` 的 loot 列算進 `withoutCause`，它的值不重算。會寫出這種列的是直接送進 API 掃描的文字（`api-server.ts` 呼叫 `scan` 時不帶來源），那已是 S52 第 2 點接受的漏失；`ingest.ts` 的另一條路徑只在偵測器沒有 `findMatches` 時才走，`LootDetector` 有。 (9) **缺口 (c) 還沒有定（Q35）。** 重算只跑內建的 loot 樣式（`DETECT_AS_LOOT`），不跑插件登記的。插件的樣式沒有登記在 worker 裡，而且需要時間上限。只有插件樣式認得的值因此不在 `lootValues` 裡。已向擁有者提出，R2a 不等答覆。 (10) **取值的規則與寫入端相同。** 每個內建樣式的每個命中取它宣告的那一組，截在 500 個字元，長度至少 6 才留。關掉的 loot 規則不另外排除：重算跑全部內建樣式，只會多不會少。 (11) **重算找不到的，全部列在這裡。對外的說明要列。** S52 第 2 點的三種（沒有來源列的文字、關掉的規則、來源列已不在）；沒有 `_causes` 的 loot 列；只有插件樣式認得的值（Q35）；前幾塊在 2,000 列以外的分塊值；讀不到的 sidecar 檔；偵測器沒有記下的命中（沒有操作者身分時 `emit` 不寫列，loot 列寫入失敗時不重試）；寫入端掃過但沒有存進表的那一塊（它的文字在寫入端的尾段裡，不在表裡）；寫入端當時的尾段比重建的短、但不是空的，而且較長的尾段改變了比對結果（兩端都掃了，中間的長度沒有）。 (12) **量到的成本（writer 量的，協調者沒有重跑；一台 macOS）。** `lootValuesAt` 在 10 萬列、1,000 列 loot 的專案：來源都在列上時 109 到 160 毫秒；500 個來源各有 2 萬字元在 sidecar 時 229 到 284 毫秒。S52 第 3 點要求的量測到此完成，這一輪的成本可以接受。引擎本身（2,000 列、每列約 2 KiB 文字）：0 個字面值 316 到 331 毫秒，100 個 353 毫秒，1,000 個 760 毫秒，10,000 個 4,770 毫秒。0 個字面值時，各 regex 合計 180 毫秒（`longRun` 48、`assign` 40、一個 loot 形狀 24、`hexRun` 17），其餘 135 毫秒在走訪與合併。 (13) **R2b 接線之前先做字面值的前置篩選（R2a-2）。** 引擎今天對每個字面值各掃一次每個葉，成本隨字面值的數量線性增加。一份網域帳號的雜湊傾印就有上萬個值，所以這個數量會出現。做法在 R2a-2 定；要求是輸出與今天逐一掃描的結果完全相同，以 property test 對照。`policyVersion` 不因此改變：前置篩選不是規則。0 個字面值時的基本成本先不動，R2b 在真的匯出路徑上量出整體數字再報告。 (14) **種類字面比較的基準線上調。** `loot-values.ts` 照寫入端以種類判斷哪一列掃哪些文字，尾段的查詢在 SQL 裡寫明 `agent_type`。沒有登記處可以改問。`test/kinds/kind-literal-ratchet.test.ts`：agent 286 到 288，subtype 316 到 319（實測值）。 (15) **沒有驗證的。** 第 12 點的數字沒有由協調者重跑；`TAIL_SCAN_ROWS` 的 2,000 是估的，沒有測試釘住它，也沒有資料支持；4096 的尾段長度沒有測試釘住；`readBody` 丟例外的那個分支沒有測試（`readBody` 自己接住錯誤，存進去的列做不出這個情況）；只在 macOS 跑過。 | FR-050；tasks T052；Q35 |

### 修訂（2026-12-10，裁定 56：工作階段列）

擁有者對「對 `ssh host` 這類指令按『不納入交付』時，工作階段列算不算它的一部分」回覆「選 (a) 算同一筆操作」（[當日紀錄](../../docs/records/2026-12-10/DECISIONS.md) §5）。第 1 點是裁定；第 2、3 點是協調者的讀法。

| # | 修訂 | 落點 |
|---|---|---|
| S57 | (1) **一條指令開啟的互動工作階段，它的列屬於那條指令的操作。** `session_start`、`session_output`、`session_end` 帶 `command_id` 時，與同一個 `command_id` 的指令列是同一筆操作（R10、FR-022 第 3 項已經稱這段互動是那條指令的輸出）。扣下其中任一列，整筆扣下；`clear` 也以整筆為單位。 (2) **不帶 `command_id` 的工作階段列照舊各自一列**：內建終端機的錄製列，以及 `redlog-session` 沒有拿到 `command_id` 時寫的列。 (3) **排除規則與提問分組用同一個單位**，與 R31、R32 的處理相同；Activity 的分組（`activityKey`）不變。 (4) **既有的註記照新的單位解析，不搬資料**：只扣一段輸出的註記現在扣下整筆；之後在這筆操作上 `clear`，整筆交付，含原本單獨扣下的那一段（S18 (b)）。 (5) **詳情面板的排除狀態一律從該列的 closure 讀**，與匯出的答案相同；原本沒有規則時走的較短讀法已刪除 | FR-008；`operationKey`；`exclusionStatus`；`test/delivery/session-operation.test.ts` |

### 修訂（2026-12-24，T052 的 bundle 部分與 T053、T054；不是裁定）

Bundle v5 接上遮蔽引擎時，對照 FR-053 的條文與 Phase 3 的格式定了下面幾點。都是實作者的決定。

| # | 修訂 | 落點 |
|---|---|---|
| S58 | (1) **遮蔽後的 body 放在列裡，不另附 `http-bodies/<原 sha>.redacted`。** 以文字儲存的 body 有替代時，遮蔽後的文字寫進列的同名欄位，`*_ref` 移除，原 body 不隨 bundle 出去；這與四種檔案格式的做法相同（`file-mask.ts`）。`system:redacted` 對那個葉宣告雜湊，verifier 用同一條規則檢查，不需要新的附件種類。 (2) **`system:redacted` 是 `events.jsonl` 的倒數第二行，在 seal 之前。** 它和 seal 一樣寫在匯出邊界之後，所以不與前一列連結；seal 的 `events.sha256` 涵蓋它的那一行；`events.count`、`events.headHash` 與 `manifest.chainHead` 仍是邊界的；`tiers.chained` 計入它。 (3) **`replacements[]` 是 `{event, field, sha256}`。** `field` 是從 `data` 起算的 JSON Pointer（S46 第 4 點）；`sha256` 是交付的字串葉的 UTF-8 位元組的 SHA-256；被移除的成員（替代後移除的 `*_ref`、寫入時的 `redactions`）是 `null`。數字與布林不列：沒有東西能拿它們對鏈核對。手動替代（`sanitized_events`）與新引擎的替代都在同一張表。 (4) **兩層都列。** `manifest.redacted.rows` 是表上不同列的數目；兩個 verifier 都要求兩者相等，並要求每個宣告的葉存在且雜湊相符。seal 的 `delivery.result.redacted` 是同一個數字。 (5) **v4 也套用同一個遮蔽。** 縮小的選取仍寫成 v4（Phase 3 的待裁定）；被遮蔽的列列入 `evidence.transformedEventIds`。在此之前 v4 bundle 不套用新引擎，同一列從 json 出去被遮蔽、從 bundle 出去沒有。只有明確指定 `bundleVersion: 4` 的呼叫照舊只套用手動替代：那是釘住的 v4 向量用的，正式程式沒有這種呼叫。 (6) **`manifest.unredactable`**（FR-054）：隨 bundle 出去、遮蔽讀不到的檔案路徑：截圖、錄影、以位元組儲存的 body、artifact。 (7) **bundle 不提供操作者個資遮蔽。** 主機名稱是列雜湊涵蓋的欄，不在 `data` 裡；匯出面的遮蔽區段對 bundle 不顯示那個開關，計數照樣顯示。 | FR-051、FR-053、FR-054；tasks T052–T054 |

### 修訂（2026-12-26，遮罩涵蓋的補強；不是裁定）

黃金遮罩語料（`test/delivery/helpers/masking-corpus.ts`）補上的寫法，與刻意接受的界線。都是實作者的決定。

| # | 修訂 | 落點 |
|---|---|---|
| S59 | (1) **值所在的 JSON 字串的跳脫層級。** 引擎從字串的開頭引號前的反斜線數讀出層級；開頭引號是前一個非空白字元為 `:` 或 `[` 的引號（十六進位規則另收 `,`，陣列元素）。在 JSON 字串裡，標頭值在那一層的跳脫換行結束（第 0 層是奇數個反斜線接 `n` 或 `r`），所有值在字串的結尾引號結束（同一層的反斜線數的引號；值裡跳脫過的 `\"` 是內容，不結束字串；字串裡更深一層的字串各自追蹤；外層字串的結尾引號連同它裡面還沒結束的字串一起結束）；不在 JSON 字串裡的文字，反斜線接 `n` 是值的兩個字元。 (2) **刻意接受的界線**：純文字裡冒號或 `[` 後面緊接引號的寫法（`key:"Cookie: a\nb; x=…"`）會被讀成 JSON 字串，`Cookie` 的值在 `\n` 結束，後面那一段不在標頭值裡；名稱本身是機密名稱的值仍由 `named` 規則換掉。`,"` 不算開頭引號，所以 `x,"Cookie: …"` 照純文字讀。 (3) **破解後的雜湊行**（`<雜湊>:<明文>`，冒號後沒有空白）連明文一起換掉：在行首（縮排、真正或跳脫的換行、真正或跳脫的 tab 之後，tab 前是檔案雜湊標籤、而且冒號後是路徑時除外；跳脫是奇數個反斜線，`\\t` 是反斜線加字母）、JSON 字串的開頭引號之後（字串是檔案雜湊標籤鍵的值、而且冒號後是路徑時除外，例如 `{"md5":"<雜湊>:/etc/passwd"}`；路徑是已知根目錄之下（`/etc`、`/usr`、`/home`、`/var`、`C:\Windows` 等）或至少兩段，`/Zq7pw`、`./x`、`C:/pw` 不算；刻意接受的界線：兩段以上的明文（例如 `:/pw/x`）會被當成路徑而不遮）、`$NT$` 之後或冒號之後。`<雜湊>: /path` 與 `request <雜湊>: 200 OK` 不換。明文讀一次，掃描從明文之後繼續。 (4) **AWS**：三個憑證檔名稱（`aws_access_key_id`、`aws_secret_access_key`、`aws_session_token`）在 `= ` 之後仍取值，值以引號開頭時（任何跳脫層級）取引號裡面；其他名稱的 `名稱= 下一個字` 仍是空值。`aws … --output table` 的 `SecretAccessKey`、`SessionToken` 欄，表頭下一個資料列同一欄的格子換掉：格子依欄線間的位置對齊，空格子也占一欄；欄線可以是 `|` 或框線字元（`│`），分隔列可以用整個 Box Drawing 區段的字元（含 `═`）；只有在 JSON 字串裡時，字串的引號才結束一列，純文字表格裡的引號是格子的內容；跳脫換行要奇數個反斜線（`C:\\new` 不是換行）；換行（真正或跳脫，CRLF 算一次）之後最多往下看四列，四列之內的空白列跳過，沒有欄線的列結束表格；格子本身是欄名時不當成值；值列的邊框和表頭不同（`|| a | b ||` 對 `| v1 | v2 |`）時，兩列有內容的格子數相同就依格子順序對應、同時也遮欄位位置下的格子（空格子會讓順序偏移），數目不同就依欄位位置對應，任何一個機密欄下面沒有格子時，整列的格子都遮（不確定時就遮）；JSON 字串裡格子內跳脫過的引號（`\"hi\"`）是格子內容，不結束這一列。兩格的列以 `SecretAccessKey`、`SessionToken` 或 `AccessKeyId` 開頭、另一格不是欄名時，不論長短都換第二格；以機密欄名開頭的列同時也當表頭讀（不確定時就遮）。 (5) **URL 編碼的遮罩字**：每段含 `%XX` 的 URL 字元解碼一到兩次（三次以上的編碼不涵蓋）（百分比十六進位不分大小寫、`+` 是空白），解碼後找到的遮罩字換掉它來自的原字元。遮罩字本身仍區分大小寫。 (6) **仍不涵蓋**：遮罩字的大小寫變化、HTML entity、沒有名稱的 40 字元機密、base64 過的遮罩字、全形字元。 | FR-050、FR-052；tasks T050 |

### 修訂（2026-12-30，B2d-4：重新匯出帶著來源的匯出，bundle v6；擁有者裁定 A）

重新匯出（C3.2(a)）改為把來源的匯出整段帶著。格式版本是擁有者的裁定（2026-12-30，owner chose A）；其餘是實作者依 [設計說明](reexport-nested-source.md) 的決定，那份說明有完整的理由與第一次審查的發現。

| # | 修訂 | 落點 |
|---|---|---|
| S60 | (1) **含來源區段的重新匯出寫 `bundleVersion` 6；一般匯出仍寫 5。** v6 = v5 加上必填的 `manifest.source: {manifest: "source/manifest.json", lines: K}`。舊的兩個 verifier 讀到 v6 以「版本太新」exit 2 停下，不檢查任何東西；新的 verifier 照舊驗 v1–v5；匯入檢視接受 5 與 6。 (2) **來源區段**：`events.jsonl` 的前 K 行是來源的 `events.jsonl`（鏈位置、來源的 approval、redaction row 與 seal），`source/manifest.json` 是來源的 manifest，`events_logged.jsonl` 是來源的檔案或空檔。兩個 verifier 用來源的金鑰檢查這一段：來源 seal 的 `manifestSha256`、`events`、`delivery.result.withheld` 與 `stubIdsSha256`，來源 redaction row 的每個宣告，logged 列對來源 manifest 的檔案摘要。 (3) **遮罩**：來源有 redaction row 時，每一列都原樣帶出，遮罩會改動任何一列就拒絕（`source-sealed-masked`）；沒有時，遮罩改動的鏈上列由重新匯出的 redaction row 宣告，verifier 印出來源 seal 不對它之前的位元組核對。logged 列在遮罩會改動時整批不帶，計入 `withheld.logged.operatorExcluded`。 (4) **只有一層**：來源本身是 v6 時拒絕（`source-nested`）。`source-redacted` 刪除。 (5) **exit code**：來源區段的宣告或來源 manifest、seal、redaction row 是 verifier 不懂的格式時 exit 2；其餘來源區段的問題 exit 1，訊息以 `SOURCE` 開頭。 (6) **verifier 分開印出來源**：簽署者與指紋（或「未簽署、operator id 是來源自己的聲明」）、鏈位置與 stub 數、來源的遮蔽筆數與 `policyVersion`、logged 列是否帶出；外層的 `Redacted` 與 `Withheld` 行只講重新匯出者的部分。外層 seal 的 `delivery.basis.policyVersion` 是重新匯出者的政策。 | C3.2(a) B2d-4；`docs/audit-trail.md` §「Re-exports: the source section (bundle version 6)」 |

### 本規格自行決定的（理由與被否決的替代方案見 plan.md）

1. **交付狀態是投影，決定是註記**：操作者的每一個決定是一列上鏈的 `system:delivery_mark`，從不修改被指到的列；撤回是另一列（plan D1）。
2. **優先序固定**：已清除 > 最新的明確註記 > 規則 > 範圍關係 > 待確認（plan D2）。
3. **只有確定的目標承接算數**：沒有目標的列（`target_via: none`）不算；確定承接的封閉清單在 FR-022（plan D3）。
4. **一張私人規則表、兩種動作**：`withhold`（記錄、不交付）與 `skip`（不記錄）是同一張機器層表的兩個動作（plan D4）；「一律交付」只在專案層（plan D5）。
5. **規則在讀取時依生效時間評估**，不蓋進列（plan D6）。
6. **Bundle 的唯一格式**以 stub 佔位：被扣下的列只留 `id`、`hash`、`prev_hash`、理由碼，交付範圍內每個鏈位置都在，連結照常驗證（plan D7、D8）。
7. **遮蔽過的列「內容無法驗證、連結可驗證」是設計**（plan D9）。
8. **私人列不從全文索引刪除，而是讀取時排除**；token 只由清除內容移除（plan D10；Q2）。
9. **遵循 shell 歷史排除預設關**（plan D11；Q1）。
10. **在私人 shell 裡打的攻擊指令 v1 不支援補錄**；以一個標記加備註代替（plan D12）。
11. **附件跟著列走**；跨到被扣下列的整檔附件（cast 分段）不交付（plan D13）。AI 原始 transcript 不是附件：預設不交付，只經 [Spec 080](../080-approved-ai-transcripts-in-export/spec.md) 的預覽與核准隨單一 bundle 出去（擁有者 2026-12-25 §2，取代 2026-12-02 的「任何交付都不含它」；FR-054）。
12. **在 app 內選「私人」也扣下這個終端機已記錄的列**（plan D16）。
13. **名稱與位址**：目標有名稱與位址兩面；比對規則、觀察到的對應、RedLog 自己的查詢的邊界見 K 段（plan D17–D19）。
14. **交付一律遮蔽**：匯出面沒有「不遮蔽」的選項；今天的「清洗操作者資訊」開關成為遮蔽區段內的一項（plan D20）。
15. **範圍外的「這次包含」不寫註記**，只屬於那一次匯出；要永久改變用「交付」註記（plan D21）。
16. 既有的 `do_not_export`、`personalDomains`、`sanitize`／`sanitized_events`、`system:sanitized`、`/api/sanitize`、bundle 與 `redact-export` 兩套遮蔽全部刪除（R8；tasks 刪除清單）。

> **Superseded（2026-11-13，修訂 S3–S6）**：第 4 項改為「一張機器層排除規則表，只有 `withhold`」（`skip` 隨 S6 取消）；第 8 項取消：被排除的列照常出現在搜尋中（S5）；第 9、10、12 項取消（S6、S3）。
17. （修訂 S1）**用詞對照只寫一次**：DECISIONS §12 的「納入／排除／待確認」就是本規格的 `deliver`／`withhold`／`ask`；下文只用後者（FR-112）。
18. （修訂 S1）**每次產生交付產物都上鏈一列 `DeliveryRecord`**；串流式的讀取（API 讀取、L0）在回應中帶同樣的欄位、不逐次上鏈（FR-113、plan D24）。
19. （修訂 S2）**範圍版本不新增種類**：沿用 `system:config_changed`，多一個鍵 `scope.effective`；開專案與存檔時發現磁碟上的範圍與鏈上最後的版本不同，先補一列 `basis: observed`（FR-115、plan D25）。

### 前提更正與已確認的事實（2026-11-13 於 `origin/main@ea91d268` 開檔確認）

- **今天沒有 CSV 匯出。** 格式只有 `json`、`ndjson`、`bundle`、`har`、`timeline`（`src/core/export-capabilities.ts:7,17-23`）。CSV 是 Spec 076 FR-084 的對齊列。
- **「不得匯出」是一張可變的旁表**：`do_not_export`（`src/core/db/index.ts:306-312`，「INSERT = mark; DELETE = unmark」），切換在 `src/core/db/do-not-export.ts:3-12`，不上鏈、撤銷不留痕跡；它把背景輸出一併算入（`:18-42`）。
- **個人流量的丟棄只在經計畫的匯出被計數**：預覽列出 `excludedDoNotExport`、`excludedPersonal`（`export-planning.ts:47-48,91-92`；`ExportMenu.tsx:604-605`），bundle manifest 有 `personalDropped`、`doNotExportDropped`（`bundle-export.ts:349-366,865-866`）。**仍是靜默的**：API 的 HAR 與 bundle 不帶 `personalDomains`（`api-server.ts:488,759-762`）；`GET /api/events`、`/api/events/search`（`api-server.ts:418-469`）既不排除 `do_not_export` 也不排除個人流量。報告 10 引用的 `bundle-export.ts:298-301` 行號已過時。
- **任何列被省略的 bundle 都變成 projection，而 projection 不檢查連結**：`bundle-export.ts:827`；兩個 verifier 只在非 projection 時比對 `prev_hash`（`bundle-verify.ts:200`、`tools/redlog-verify.py:488`），轉換過的列不重算雜湊（`bundle-verify.ts:207-211`）。今天扣下一列的代價是整份 bundle 不再驗證連結。
- **鏈的雜湊涵蓋整個 `data`**：`chainedRowCanonical`（`src/core/evidence-rules.ts:123-144`）；寫入在 `event-write.ts:619-631`。`no_update_events_hash` 禁止 UPDATE `data` 等欄位（`event-write.ts:214-224`），`no_delete_events` 禁止刪除（`:205-212`）。
- **事件 id 是隨機 UUIDv4**（`event-write.ts:602`），不含時間。
- **全文索引是 contentless 且允許以 rowid 刪除**（`db/index.ts:445-448`）。
- **範圍分類只有一個**：`classifyScope`（`scope-evaluator.ts:229-259`）。有允許清單時，兩份清單都沒有的主機是 `out-of-scope`；沒有允許清單時是 `no-scope`，而它的 `distance` 是 `in_scope`（`:233-235,244`）——今天的匯出遮罩把「沒設範圍」當成範圍內。分類器不區分名稱與位址，也不使用任何名稱對應。
- **目標擷取只看指令參數**，不看輸出（`target-extractor.ts:29-60`）。`sshHost` 取第一個 `@` 之後的字（`:31`），所以 `ssh -J jump@j user@target` 得到跳板；`sshuttle`、`chisel`、`ligolo` 取的是樞紐主機（`:57-59`）。
- **今天的目標承接**：`ACTIVE_TARGET_FALLBACK_TYPES = shell, marker, screenshot` 承接全域目前目標（`ingest.ts:71,250-254`）；071 FR-010 已決定改為 `explicit`／`operator-selected`／`extracted`／`command`／`none` 五個值並寫 `target_via`（沒有 `terminal-last`）；O18 的確定因果尚未實作。
- **`hooks/command-class.json` 不是工作／私人的分類**：它決定執行方式（`:46-47`；`ssh` 是 `pty`）；其 `wrappers`（`:87-88`）可用來解析真正的可執行檔名，只適合當分組的鍵。
- **今天的 shell hook 不遵循歷史排除**：bash 在前導空白時退回 `$BASH_COMMAND` 照樣記錄（`hooks/shell-bash-hook.sh:358-379`）；zsh 的 `preexec` 收到整行（`hooks/shell-zsh-hook.zsh:424,687`）；沒有 hook 讀 `HISTIGNORE`／`HISTORY_IGNORE`。
- **名稱解析的現況**：(a) RedLog 程式碼中唯一的 DNS 呼叫是出口位址檢查：`Resolver` 對 `208.67.222.222`、`216.239.32.10` 查 `myip.opendns.com`、`o-o.myaddr.l.google.com`（`src/main/services/producers/ip-signal-producer.ts:25-60`），`ipMode` 預設 `auto`、`offline` 預設 `false`（`src/core/config.ts:49,57,281-282`），offline 時拒絕（`ip-signal-producer.ts:222`）；**沒有任何目標或範圍的程式做 DNS 查詢**（`src/` 中 `dns` 模組的使用只有這一處）。(b) 被動的對應只在操作者以 mitmproxy 的 DNS 模式執行 addon 時存在：`dns_query`（`hooks/mitmproxy-addon.py:1659-1693`）與帶 `answers` 的 `dns_response`（`:1700-1730` 一帶）。(c) HTTP 列記錄 URL 主機、TLS 憑證的 SAN（`:1098-1125`），**不記錄連線的遠端位址**；只有 TCP 流記錄 `_tcp_peer`（`:747-757,1847,1921`）。(d) 沒有任何程式讀 hosts 檔（`/etc/hosts`、`drivers\etc\hosts`，grep 無結果）。
- 遮罩的 18 條路徑與 12 處不一致以報告 11 B 段為準；本規格抽查了 P9–P11、P14 與 API 讀取（`sanitize.ts:84-146`、`redact-export.ts:65-114`、`bundle-export.ts:357-416`、`api-server.ts:418-509`），其餘依報告。

**範圍在鏈上的現況**（修訂 S2，2026-11-13 於 `main@b2d56fb7` 開檔確認）：

- **存檔造成的範圍變更在鏈上**：`config:save` 的每一次存檔經 `config-apply.ts:157-158` 呼叫 `logConfigDiff`（`src/main/index.ts:708-724`），寫一列 chained `system:config_changed`，`changed` 含 `scope.targets`、`scope.excludeTargets`、`scope.scopeFile`、`scope.warnOnViolation` 的 `{from, to}`（`src/main/config-audit.ts:23-39`）。目標頁的「加入範圍」也走這條（`index.ts:1615-1624` → `configStore.patch`）。
- **建立專案時的範圍不在鏈上**：`project:create` 以 `configStore.commit(…, {reason:'create'})` 寫檔（`index.ts:1518-1532`），而 `commit` 在 `create` 時不呼叫 `apply`（`src/main/config-store.ts:84-88`），所以不寫 `config_changed`；開專案的 `session_start` 不帶範圍（`index.ts:1062`）。第一列帶範圍的鏈上紀錄是**第一次改範圍**的那一列，它的 `from` 才說出初始範圍；從未改過範圍的專案，鏈上沒有任何範圍。
- **在 app 外改 `config.yaml` 不在鏈上**：沒有監看設定檔的程式（`src/main`、`src/core` 中 `fs.watch`／chokidar 只用於檔案監看、PowerShell transcript、tailer）。下一次 app 內存檔以磁碟上的檔案為 `diskPrev`（`config-store.ts:47,65`），所以手改的值成為下一列的 `from`——與前一列的 `to` 不相接，但沒有任何列說明這段落差。
- **`scope.scopeFile` 的內容不在 `config_changed` 上**：只記路徑（`config-audit.ts:36`）。有效範圍是設定清單加檔案內容（`snapshotScope`，`src/core/config.ts:501-526`）；檔案內容只以 `scope_recomputed.scope_file{path, sha256, entries}` 與（≤ 200 項時）合併後的 `targets` 出現（`scope-recompute-run.ts:252-267`），而重算只在存檔後排程（`config-apply.ts:170-178`）。磁碟上的檔案內容改了、沒有存檔，鏈上沒有痕跡。
- **交付沒有記下範圍版本**：只有 bundle 寫 `export_sealed`（`evidence-rules.ts:17`、`bundle-export.ts:94-98`）；其他格式不在鏈上留任何紀錄。匯出計畫凍結範圍快照（`export-plan.ts:432-460`，含 `sourceHash`），但只在計畫中、不上鏈。

**遮蔽與偵測的現況**（2026-11-14 於 `main@cbba85fa` 開檔確認；其中標「審查」的來自 PR #778 的獨立審查，動工前重新確認）：

- **寫入時的偵測只認得兩種東西**：高熵字串（`minLength: 20`、`entropyThreshold: 4.5`，`src/core/redaction.ts:10-15,226-228`）與 denylist（含本專案 loot 的值）。短密碼（`-p Passw0rd!`）不會被認出來。
- **寫入時只掃九個欄位**：`output`、`output_preview`、`command`、`stdout`、`stderr`、`request_body_preview`、`response_preview`、`ws_preview`、`tcp_preview`（`src/core/ingest.ts` 的 `REDACTED_FIELDS`）。`url`、標頭、cookie、`params` 不在其中。它只記下 `data.redactions` 的位置，不改內容。
- **`sanitize.ts` 只讀 `events` 表**（`src/core/sanitize.ts:62`），所以動不到 `events_logged` 層的列；HTTP 流量在那一層。
- **範圍遮罩是列舉式的**（`src/core/scope-sanitize.ts` 檔頭）：沒被點名的欄位原樣匯出；只處理範圍外與未分類的列，範圍內的列完全不遮；指令文字不遮。沒有強迫每個來源欄位都被分類的 ratchet。
- **分類的缺口**（審查）：範圍內的列帶著範圍外的內容（`prev_url`、`Referer`、`Location`）時不遮；HTTP addon 以 Host 標頭決定目標；偵測不到主機的 shell 列落到目前啟用的目標；`GET /api/export/har` 與 `/api/http-body` 只以目標清單判斷範圍，`GET /api/events` 回傳未經處理的列；未分類列的截圖與 artifact 會交付，而它們的列被遮。

上列每一項都落在既有的需求內（A、C、E、F、K），不新增需求；它們是 Phase 1 與 Phase 4 的 RED 測試要涵蓋的現況。

## User Scenarios & Testing *(mandatory)*

本規格只有**一個操作者面**：既有的匯出對話框（`ExportMenu`，標題列的按鈕開啟，`App.tsx:419`、`ExportMenu.tsx:441-468`）。「交付什麼」在那裡被決定、也在那裡被看見：包含什麼（範圍內／範圍外／待確認／已排除，各帶數字）、遮蔽（帶數字、可查看）、格式、目的地（資料夾或已安裝的 Exporter），一個主動作「匯出」。其餘一切——註記、規則、範圍分類、名稱對應、單一交付點、stub、遮蔽引擎、讀取 API 規則——都是這一面背後的機制。活動紀錄中的一個鍵只是把數字餵給這一面；清除內容是一個列動作，不屬於匯出。（修訂 S3：原文另有「來源列的『私人』」，已取消。）

| 故事 | 優先級 | 摘要 |
|---|---|---|
| US1 在匯出面上看見並決定交付 | P1 | 四個包含數字、範圍外的包含開關、一個匯出動作，端到端：預覽的數字＝交出的位元組 |
| US2 待確認在同一面上分組回答 | P1 | 不另開對話框；每組一個回答；未回答的扣下；「以後一律」 |
| US3 活動紀錄裡的一個鍵，餵進同一組數字 | P1 | 選取任意列或一段時間、一個鍵 → 「已排除」數加 N；可撤回；列照常可見（S4、S5） |
| US4 進入目標的工作階段算是那個目標的 | P1 | ssh 等工作階段的互動紀錄承接開啟它的指令的目標 |
| US5 扣下列之後 bundle 仍完整驗證 | P1 | stub 佔位；verifier 說「N 列由操作者扣下」 |
| US6 遮蔽是匯出面上的一個區段 | P1 | 預設開、帶數字、可查看；每個出口同一個引擎 |
| US7 名稱與位址不會互相矛盾地分類 | P2 | 名稱或位址任一在範圍內；衝突時進待確認；對應是有時間的事實 |
| US8 一律規則 | P2 | 規則從「以後一律」產生（修訂 S3、S6：私人終端機與「略過」取消） |
| US9 Exporter 是目的地清單中的一項 | P2 | 同一面、同一組數字；擴充功能的讀取經同一交付點 |
| US10 清除內容是一個列動作 | P2 | 不可逆、上鏈、驗證說「內容已由操作者清除」 |

### User Story 1 — 在匯出面上看見並決定交付（P1）

操作者打開匯出（它匯出目前看到的範圍）。在既有的格式、範圍、附件、目的地之間，包含區段寫：

```
範圍內      1,384   交付
範圍外          1   不交付    [ ] 這次包含
待確認        612   不交付    ▸
已排除         14   不交付
遮蔽          9 個欄位         ▸
```

他按「匯出」。bundle 中 1,384 列完整、627 個位置是 stub；manifest 與對話框的數字逐一相同。

**Why this priority**：R5、R7、R9 與擁有者對形狀的指示——交付只在一處被決定與看見。這是 Phase 1 的全部可見成果：數字在每個出口端到端成立（待確認在 Phase 1 一律扣下，分組回答在 Phase 2）。

**Independent Test**：(a) e2e：同一份 fixture 經對話框匯出 json、ndjson、bundle、HAR，對話框的四個數字與遮蔽數等於檔案中的 `delivery` 摘要或 manifest；(b) 交付點 property test（FR-091）：任何被扣下列的內容不出現在任何出口；(c) 決策表：{範圍內、排除、範圍外、`no-scope`、衝突、無目標} × {無註記、withhold、deliver} × {無規則、withhold 規則、deliver 規則} × {包含範圍外 開、關} 的每一格。

**Acceptance Scenarios**：

1. **Given** 一列 `target_via: extracted`、目標在允許清單，**Then** 計入「範圍內」並交付。
2. **Given** 一列範圍外，**Then** 計入「範圍外」，不交付；紀錄與 `scope_violation` 照常看得到。
3. **Given** 勾「這次包含」，**Then** 範圍外的列本次交付（經遮蔽），不寫任何註記；下一次打開時又是不勾。
4. **Given** 一列範圍內但被操作者排除，**Then** 計入「已排除」，不交付（R7：操作者的明確決定優先於範圍）。
5. **Given** 以 API（`/api/export/bundle`、`GET /api/events`）取資料，**Then** 套用同樣的狀態，回應帶同樣的計數（`excluded`）；沒有任何出口繞過這一面的規則。

### User Story 2 — 待確認在同一面上分組回答（P1）

「待確認 612」展開後，在**同一個對話框裡**是約 20 組：`cd · 212`、`ls · 140`、`vim · 31`、`AI 工作階段 3f2a · 44`、`nc · 3`……每組一列，兩個選擇「交付／不交付」與一個勾選「以後一律」。他回答了六組就按匯出；其餘仍是不交付。第二天再匯出，只出現新的列所屬的組。

**Why this priority**：R7。逐列詢問不可行；推測「可能私人」已被否決（R7，且「私人」分類本身已由 R19 取消）。這是匯出面的一個區段，不是另一個對話框。

**Independent Test**：(a) 問題組的鍵（FR-025）每條一案例；(b) 問題數（SC-003）；(c) 回答後重新解析計畫，數字即時移動（「待確認」減、「範圍內」或「已排除」不變而「交付」增）。

**Acceptance Scenarios**：

1. **Given** 一列 `target_via: none`（`cd`、`ls` 這類沒有主機的本機指令），**Then** 在「待確認」中，依可執行檔分組，不作判定。
2. **Given** 對 `cd` 組選「交付」，**Then** 鏈上一列 `delivery_mark{decision:"deliver", reason:"answer", selector:{ids:[…]}}`，計畫重新解析；第二次匯出不再問這些列；新的 `cd` 列再問，除非勾了「以後一律」（成為專案層交付規則）。
3. **Given** 未回答就匯出，**Then** 未回答的列不交付（stub `unanswered`）；匯出從不被擋。
4. **Given** 一組太粗，**When** 選「依終端機分開」，**Then** 那一組在原處變成每個終端機一組。

### User Story 3 — 活動紀錄裡的一個鍵，餵進同一組數字（P1）

操作者在已綁定的 zsh 裡查了自己的銀行網站、`cat` 了自己的筆記。下午他在活動紀錄選取那幾列、按一個鍵。它們仍在紀錄裡（收合成一列）；下一次打開匯出，「個人」多了那幾列。選錯一列，再按一次，那一列回到原來的分類。

> **Superseded（2026-11-13，修訂 S4、S5）**：不再區分「私人」：操作者登入自己的 GitHub、處理了另一個客戶的資料、打錯的指令、任何一段時間——都是同一個動作「不納入交付」，計入「已排除」。列不收合，照常出現在活動紀錄與搜尋中，只多一個「不交付」標示（FR-015、FR-007 的修訂）。這個動作不保護已寫入本機的內容；要讓它不存在，只有事前暫停（Spec 071 FR-080–FR-084）或事後清除內容（US10）（R21）。

**Why this priority**：R2 的主路徑（R19：不需要先判斷是不是私人）。它沒有自己的介面：它只是改變匯出面上的數字。

**Independent Test**：按鍵前後解析同一個計畫，「已排除」數的差等於選取數加連帶列；撤回後回到原值；按鍵前後同一個搜尋的結果列數相同。

**Acceptance Scenarios**：

1. **Given** 選取三列，**When** 按鍵，**Then** 鏈上一列 `delivery_mark{decision:"withhold", reason:"operator-excluded", selector:{ids:[…]}}`；三列仍各自在原處，各帶「不交付」標示，且仍出現在文字搜尋結果中（修訂 S5；原文為「三列在活動紀錄收合為一列」）。
2. **Given** 上一步，**When** 選取其中一列再按，**Then** 一列 `decision:"clear"`，該列回到規則與範圍的結果。
3. **Given** 一列 `command_end` 被扣下，**Then** 同一指令的 `command_start`、背景輸出列、推導列（`loot`、`credential_use`、`scope_violation`）一併扣下。
   > **修訂（2026-12-03 晚，S17；R33）**：不限 `command_end`。一筆指令的任一列（`command_start` 或 `command_end`）是 `operator-excluded` 時，同一筆指令的其餘列與它的輸出列一併扣下，含之後才送達的結束列與輸出列，不論結束列到了沒有（FR-008）。推導列不變：承接第一個 `_causes` 來源列（Edge Cases）。
4. （修訂 S4）**Given** 以右鍵選單的「這個終端機從這裡到……」選一段時間（FR-011），**Then** 一列 `delivery_mark{selector:{t:'terminal', from, to}}`，該段內的每一列（含之後才送達、時間落在段內的）計入「已排除」；不需要也沒有「這是私人的」選擇。

（修訂 S17，R31–R33）另加四個情境，測試 T024：

5. **Given** 一次 HTTP 往返的請求列被選取並按鍵，**Then** 同一次往返的回應列、`http_response_chunk` 與 `http_error` 一併是 `withhold`／`operator-excluded`；HAR 裡沒有這次往返的項目；它引用的 body 只在另有交付的列引用時才交付（FR-046）。只選回應列時結果相同。另一次往返（另一個 `flow_id`，同一個網址）不受影響。
6. **Given** 一條 WebSocket 連線的其中一則 `ws_message` 被選取並按鍵，**Then** 升級請求、回應、這條連線的每一則 `ws_message` 與 `websocket_end` 一併扣下，含之後才送達的訊息；「已排除」增加的數等於這條連線的列數。
7. **Given** 一列 `tool_call` 被選取並按鍵，**Then** 同一個 AI 工作階段裡同一個 `tool_use_id` 的 `tool_result`、`tool_interrupted` 一併扣下。同一個工作階段的其他列不受影響；另一個工作階段裡 `tool_use_id` 相同的列不受影響；那次工具呼叫引起的 shell 指令列是另一筆操作，不因此扣下。只選 `tool_result` 時結果相同。
8. **Given** 情境 3、5、6、7 的任何一筆操作已被扣下，**When** 選取這筆操作的任一列再按，**Then** 一列 `decision:"clear"`，整筆操作回到規則與範圍的結果。註記前後，這筆操作的每一列在活動紀錄與閱讀器顯示同一個狀態；不會出現一列「不交付」、同一筆的另一列沒有標示。
   > **修訂（2026-12-03 深夜，S18）**：撤回之後，每一列**各自**回到規則與範圍的結果，各列可以不同（請求在範圍內、回應待確認）。相同的是「不交付」標示：被扣下的期間每一列都帶，撤回之後每一列都不帶。
   > **修訂（2026-12-03 深夜，S19）**：一個例外，與 FR-008 修訂的 (c) 相同：扣下這筆操作的是排除規則，而操作者對其中一列有生效中的 `deliver` 註記時，那一列交付、不帶標示，其餘的列帶。這是操作者明確要的結果（plan D29），不是標示漏掉。

（修訂 S18）另加兩個情境，測試 T024：

9. **Given** 一筆操作依序收到落在 A 列的 `withhold`、落在 B 列的 `clear`，**Then** 這筆操作不是 `operator-excluded`，A、B 各自是規則與範圍的結果。**When** 之後重開 app、重建投影、同一筆操作有新的列送達，**Then** 結果不變：第一筆 `withhold` 不再生效。**When** 再對 A 列寫一筆 `deliver`，**Then** A 是 `deliver`，B 仍是規則與範圍的結果，不因為同一筆操作而跟著交付。**When** 最後再對 B 列寫一筆 `withhold`，**Then** 整筆扣下，A 的 `deliver` 不再生效。
10. **Given** 被扣下的操作還沒有結束（指令沒有結束列、工具呼叫沒有結果、請求沒有回應、WebSocket 還開著），**When** 其餘的列之後才送達，**Then** 它們一送達就是 `withhold`／`operator-excluded`，不需要再按一次，匯出計畫在它們送達前後都不帶出這筆操作的任何一列。**Given** 一列缺少配對要用的身分欄位（HTTP 列沒有 `flow_id`；AI 列沒有 `tool_use_id` 或工作階段），**Then** 它自己是一筆：標記它只扣下它，標記同一次往返的另一列不會扣下它。這是已知的限度（Edge Cases），測試釘住它，不把它寫成保證。

### User Story 4 — 進入目標的工作階段算是那個目標的（P1）

操作者在綁定的 shell 打 `ssh admin@10.0.0.5`，在遠端跑了半小時，`exit`。這整段互動是 `ssh` 這一條指令的輸出；目標由指令擷取為 `10.0.0.5`，範圍內，整段計入「範圍內」。他接著打 `ssh -J me@jump.mine admin@10.0.0.9`：目標是 `10.0.0.9`，不是跳板。

**Why this priority**：R10、R12。

**Independent Test**：fixture：`ssh` 的 start／output／end；`ssh -J`；`ssh -D`＋`proxychains nmap`；`evil-winrm -i`；`nc -lvnp` 收到的反向 shell；操作者自己跳板上的遠端 hook 列。斷言每一列的範圍關係與 `target_basis`（FR-022）。

**Acceptance Scenarios**：

1. **Given** `ssh admin@10.0.0.5` 在範圍內，**Then** 它的 start、end 與每一個輸出列計入範圍內，`target_basis: session-command`。
2. **Given** 在工作階段裡又打 `ssh 10.0.0.77`（巢狀跳轉），**Then** 那段互動仍是外層指令的輸出，屬於 `10.0.0.5`；RedLog 不切開輸出。
3. **Given** `nc -lvnp 4444` 接到反向 shell，**Then** 沒有確定的目標，整段進待確認，組 `cmd:nc`。
4. **Given** 操作者自己的跳板上的遠端 hook 送來 `nmap 10.0.0.12`，**Then** 依擷取的目標分類；同一主機上的 `ls` 進待確認，組 `remote:<名稱>`；跳板本身從不是目標。

### User Story 5 — 扣下列之後 bundle 仍完整驗證（P1）

bundle 中 40 列被扣下（12 已排除、20 範圍外、8 待確認）。客戶執行 `redlog-verify.py`：`VERIFIED`，另一行「40 rows withheld by the operator (operator-excluded 12, out-of-scope 20, unanswered 8)」，再一行說明這是經篩選的交付物、不是完整的原始鏈（FR-114）；從第一列到 head 每一個位置都在，連結逐一檢查。

**Independent Test**：雙 verifier 共用向量：stub 在中間、開頭、最後（由 seal 的 `headHash` 承諾）、連續 1,000 個；stub 的 `hash` 被改；stub 被刪；manifest 的扣下數與 stub 數不符；stub 帶額外欄位。

**Acceptance Scenarios**：

1. **Given** 上述 bundle，**Then** 兩個 verifier 結束碼 0，輸出扣下總數與各理由的數。
2. **Given** 有人把 stub 換成捏造的完整列，**Then** 雜湊重算不符 → 1。
3. **Given** 有人把交付的列換成 stub，**Then** 扣下數與 seal 不符 → 1 或 5。
4. （修訂 S1，I5）**Given** 上述 bundle，**Then** manifest 的 `evidence.selection` 為 `filtered`，兩個 verifier 都印出「經篩選的交付物」一行；**Given** 沒有任何扣下的 bundle，**Then** `selection` 為 `all`、不印這一行；有人把 `filtered` 改成 `all` → manifest 雜湊不符 → 失敗。

### User Story 6 — 遮蔽是匯出面上的一個區段（P1）

`mysql -u root -pS3cretPass! -h 10.0.0.5` 範圍內，照常交付；交付的 `command` 是 `mysql -u root -p[REDACTED:password-flag] -h 10.0.0.5`。匯出面的「遮蔽 9 個欄位 ▸」展開後，在同一個對話框裡逐項列出：哪一列、哪個欄位、哪條規則（不顯示原值）。「無法遮蔽」的附件在既有的附件清單中標明，可逐項取消。

**Why this priority**：R5；076 Q4 依賴它。今天 HAR 原樣交出 `Authorization`，四種匯出預設都不套用偵測到的 span。

**Independent Test**：遮蔽 property test（FR-092）；預覽的遮蔽數＝輸出的替代數。

**Acceptance Scenarios**：

1. **Given** 今天才加的 denylist 值，**When** 匯出昨天的列，**Then** 套用（交付時以目前政策重掃）。
2. **Given** 一列被遮蔽，**Then** bundle 的 `system:redacted` 列出 `{event, field, sha256}`，verifier 報告「N rows redacted by policy <版本>; their content cannot be checked against the chain」。
3. **Given** >4 KiB 的 stdout 在 sidecar，**Then** 同樣重掃，遮蔽後以 `http-bodies/<原 sha>.redacted` 交付；二進位 body、截圖、cast 列為無法遮蔽。

### User Story 7 — 名稱與位址不會互相矛盾地分類（P2）

範圍寫 `*.client.example`，`nmap` 打的是 `203.0.113.10`。代理在 09:12 觀察到 `app.client.example → 203.0.113.10`。09:30 的 `nmap 203.0.113.10` 計入範圍內，閱讀器寫「範圍內·依 09:12 觀察到的對應」。`curl -H 'Host: other.example' http://203.0.113.10/` 計入範圍外。

**Independent Test**：比對表（FR-101、plan D17）逐格；對應的時間選擇；查詢與觀察不一致時觀察勝並顯示；`offline` 時查詢為 0。

**Acceptance Scenarios**：

1. **Given** 範圍只有名稱、列只有位址、沒有對應，**Then** 待確認，不是範圍外。
2. **Given** 名稱在範圍內、位址被明確排除，**Then** 待確認，組 `conflict:`，標籤寫出兩邊。
3. **Given** 一列已交付後，晚到的事實使它的分類改變，**Then** 下一次匯出面多一行「分類改變 k」，從不靜默。

### User Story 8 — 一律規則與私人終端機（P2）

在待確認區段勾「以後一律」不交付 `host: *.mybank.example`，之後所有專案中它都直接計入「個人」。在設定既有的「私人」一列下，他把一條規則的動作從「不交付」改為「不記錄」。在來源列上，他把一個 tmux pane 的綁定改為「私人」。

> **Superseded（2026-11-13，修訂 S3、S4、S6）**：本故事只剩「以後一律」的排除規則：勾「以後一律」不交付 `host: *.mybank.example`，之後它直接計入「已排除」（層級預設本專案、可選所有專案，情境 5–8）；在設定的「排除規則」一列下檢視或刪除。「不記錄」的動作（S6）與來源列的「私人」（S3）取消。Independent Test 只剩 (a)、(c)；情境 2–4 取消，情境 1 的「個人」讀作「已排除」。

（修訂 S10、S11）另加四個情境，測試 T037、T038：

5. **Given** 在待確認區段對 `host:*.mybank.example` 回答「不交付」並勾「以後一律」、層級不動，**Then** 本專案 `config.yaml` 的 `delivery.rules[]` 多一條 `action: withhold`，鏈上一列 `system:delivery_rule{scope:'project'}`；另一個專案不受影響。
6. **Given** 同上但把層級改為「這台機器的所有專案」，**Then** 規則寫進 `machine.yaml` 的 `delivery.excludeRules[]`，每個專案開啟時在自己的鏈上留 `system:delivery_rule{scope:'machine'}`（只含雜湊）。
7. **Given** 客戶 A 的行動中把主機 H 設為機器層「不交付」；之後客戶 B 的專案把 H 列入範圍，**When** B 匯出，**Then** H 的列既不計入「已排除」也不計入「範圍內」，而是待確認中的一組 `rule:<規則 id>`，標籤寫出那條機器層規則與 B 範圍中的 `H`；未回答時依 Q4 扣下為 `unanswered`；回答「交付」寫註記，該組之後不再出現，規則本身不變。
8. **Given** 在 B 專案內對 H 建立**專案層**排除規則，**Then** H 的列 `withhold`／`operator-excluded`，即使 H 在 B 的範圍內——這是操作者在這個專案裡的選擇，不是衝突。

（修訂 S13，R27）另加一個情境：

9. **Given** 活動紀錄裡一列在 `/home/op/personal-project` 下的 `git status`，**When** 在它的右鍵選單對「那個資料夾」選「以後一律」不納入交付、層級不動，**Then** 本專案 `delivery.rules[]` 多一條 `{kind:'path', pattern:'/home/op/personal-project', action:'withhold'}`；之後在該資料夾與它的子資料夾下的 shell 指令列、以及工作路徑在其下的 AI 列都是 `withhold`／`operator-excluded`；在 `/home/op/assessment` 下的 `git status` 不受影響（沒有目標，仍是 `ask`，組 `cmd:git`）；`/home/op/personal-project-2` 下的列不符合；`since` 之前的列不受影響。

（修訂 S14、S15，R28、R29）另加兩個情境，並改寫情境 5、6、9 與下面情境 1 裡鏈上那一列的內容：

10. **Given** 情境 5、6 或 9 建立的排除規則，**Then** 鏈上的 `system:delivery_rule` 帶 `pattern_salted_sha256`，不帶 `pattern`，不帶鹽，兩層都一樣；規則的原文與鹽只在 `config.yaml`（專案層）或 `machine.yaml`（機器層）。**When** 以每一種格式與每一條 API 出口交付這個專案，**Then** 輸出的位元組裡找不到 `mybank.example`、`/home/op/personal-project` 與任何一條規則的鹽（FR-098）。操作者出示原文與鹽時，任何人都能算出同一個雜湊。
11. **Given** 專案裡已經有 12 列符合的舊列（`created_at` 早於規則的 `since`），**When** 以情境 5 或 9 的動作建立排除規則，**Then** 同一個動作另寫一列 `delivery_mark{decision:'withhold', reason:'operator-excluded', selector:{t:'ids', batch}}`，涵蓋本專案這 12 列；它們立刻計入「已排除」，不出現在待確認。沒有新的勾選或對話框。**When** 對這一批按撤回，**Then** 一列 `clear`，12 列回到規則與範圍的結果，規則本身不變。機器層規則只對建立它的那個專案寫這一列；其他專案的舊列不動，照它們自己的狀態。

**Independent Test**：(a) 規則評估表；(b) `skip` 規則的 hook 向量：不送、不寫交接檔、用掉序號、計 `ignored-rule`；(c) `since` 之前的列不受影響；(d) 綁定控制項「私人」：寫終端機狀態檔的停止原因，hook 下一個 prompt 停送；該終端機已記錄的列計入「個人」。

**Acceptance Scenarios**：

1. **Given** `withhold` 規則 10:00 加入，**Then** 10:00 之後符合的列計入「個人」；專案鏈上一列 `system:delivery_rule`，只含主機的雜湊。
2. **Given** `skip` 規則，**Then** 符合的內容從未到達 RedLog 的磁碟；狀態讀數該來源的列寫「略過 N」。
3. **Given** 開啟「遵循 shell 歷史排除」且 `HISTCONTROL` 含 `ignorespace`，**When** 打 `␠curl …`，**Then** 不記錄、計 `shell-history-rule`；`ignoredups` 永遠不被遵循。
4. **Given** 在來源列把 pane 設為「私人」，**Then** 它之後不送任何項目，已記錄的列計入「個人」；改回「綁定」後恢復記錄，先前的扣下仍在。

### User Story 9 — Exporter 是目的地清單中的一項（P2）

操作者安裝並核准了一個上傳 Exporter（076），在本專案啟用。匯出面的「目的地」除了資料夾，多了那個 Exporter。選它時格式固定為對齊列，層級取自它的核准；包含與遮蔽的數字與選資料夾時相同；按「匯出」送出一批。

**Why this priority**：R5；076 E9 以「匯出確實套用遮蔽」為前提。上傳不是另一個流程，是另一個目的地。

**Independent Test**：同一計畫選資料夾與選 Exporter，交付的列 id 集合與遮蔽替代相同；`system:export_shipped` 帶 `withheld`；L0 讀取與 L2 面板的資料經同一交付點，被扣下的列不回傳（除非 `reads.withheld` 明列）；Exporter 宣告 `reads.withheld` 含 `personal` 時載入失敗。（修訂 S19：這裡的 `personal` 是 S4 之前的字，現在是 `operator-excluded`，與 FR-071 的錯誤碼 `withheld-excluded-not-allowed` 一致。）

**Acceptance Scenarios**：

1. **Given** 本規格 Phase 1 與 Phase 4 已合併，**Then** 076 的 `command`／`content` 層級可以啟用（FR-074）；之前目的地清單中的 Exporter 只能 `meta`。
2. **Given** L2 面板收到被扣下列的 `selectionChanged`，**Then** 面板拿到 `null` 與 `excluded:1`。

### User Story 10 — 清除內容是一個列動作（P2）

操作者在指令列貼了自己的密碼，扣下不夠，他要它從磁碟上消失。他選取那一列，右鍵「清除內容」，輸入確認。之後 app 內的驗證與任何 bundle 都說「1 row's content cleared by the operator」。

**Independent Test**：清除後掃描：臨時 home 中寫入帶標記字串的指令（含 >4 KiB 輸出、loot 命中、FTS、交接檔、隔離檔），清除，checkpoint；grep 整個臨時 home 出現 0 次；兩種驗證都為 0 並報告 cleared 1。

**Acceptance Scenarios**：

1. **Given** 清除一列，**Then** 它的 `data` 變成 `{"_content_cleared":"<清除紀錄 id>"}`，`hash`、`prev_hash`、`signature` 不變；鏈上一列 `system:content_cleared`。
2. **Given** 清除後，**When** 嘗試交付，**Then** 不可能：清除的列永遠是 stub（`cleared`），計入匯出面的「已排除」之外的一行「已清除 d」（只在 d > 0 時出現）。
3. **Given** 清除內建終端機的一列，**Then** 確認時寫出同一 cast 分段中一起失去回放的列數。

### 情境對照

| 情境 | 本規格的處理 |
|---|---|
| 在綁定的 shell 打了一條不該交付的指令（修訂 S4：原文「私人指令」） | 照記；在活動紀錄選取、按鍵，匯出面的「已排除」加一（US3）。符合排除規則則自動（US8） |
| 事後才想起來 | 任何時候都可以；已交付的副本無法收回，鏈上的 `export_sealed`／`export_shipped` 記著它曾離開 |
| 從錄製中的 shell `ssh` 到與這次任務無關的主機，直到 `exit`（修訂 S4：原文「私人主機」） | `ssh` 是一條 pty 類指令，整段互動是它的輸出（US4）。主機不在範圍內 → 範圍外，預設不交付（R9）；要明確 → 扣下這一條指令（選擇器 `command_id`，涵蓋 start、end、全部輸出）。那台主機上不會有遠端 hook（R12） |
| 經擷取代理的私人瀏覽 | 主機不在範圍內 → 範圍外，預設不交付；「以後一律」→ 機器層 `host` 規則；連記錄都不要 → 同一規則改 `skip`，在 addon 端丟棄並計數。**Superseded（修訂 S6）**：沒有 `skip`；連記錄都不要 → 事前暫停（Spec 071 FR-080–FR-084） |
| 綁定的 AI 工作階段裡問了與任務無關的問題（修訂 S4：原文「私人問題」） | AI 回合沒有目標 → 待確認，依工作階段分組；在閱讀器選那幾個回合扣下（選擇器 `ai_session`＋區間） |
| 標錯、撤回 | 另一列 `clear` 註記；最新的有效；兩列都在鏈上。清除內容不可撤回 |
| 交出一份扣下 40 列的 bundle | US5 |
| 指令列貼了 secret | 交付時遮蔽，匯出面的遮蔽區段可查看（US6）；要從磁碟上消失 → 清除內容（US10） |
| 在私人終端機打了攻擊指令（**Superseded（2026-11-13，修訂 S3）**：私人終端機取消，本列不再適用） | **v1 不支援補錄**：私人終端機什麼都不送，沒有可補的內容；保留私人內容的緩衝等於把「不記錄」變成「記錄但藏起來」。以一個標記（可指定時間，DECISIONS §4）加備註記下它；改回「綁定」後的指令照常記錄 |

### 擁有者的例子（修訂 S7；DECISIONS §12 與擁有者同日的例子）

每一列是一個驗收情境，由決策表測試（FR-095）逐列斷言；「本規格」欄是 FR-004、FR-021、FR-022、K 段今天給出的答案。

| # | 例子 | 擁有者 | 本規格 | 依據 | 一致 |
|---|---|---|---|---|---|
| E1 | 掃描範圍內主機 | 交付 | `deliver`／`in-scope` | FR-021 第 1 列 | 是 |
| E2 | 掃描範圍外主機 | 排除 | `withhold`／`out-of-scope` | FR-021 第 2 列、R9 | 是 |
| E3 | 無法判斷目標的 shell 指令（`whoami`、`ip route`） | 待確認 | `ask`，組 `cmd:whoami` | FR-022「不是確定的目標」、FR-025 | 是 |
| E4 | 範圍外但相關的 DNS 查詢 | 待確認 | `withhold`／`out-of-scope`：`dns_query` 的查詢名稱是擷取的確定目標，範圍有名稱型項目時判範圍外；只有在範圍只有位址型項目且沒有對應、或 `no-scope` 時才是 `ask` | FR-022 第 1 項、FR-101 第 1、6 條 | 原為否；**Q6 裁定 (B) 後一致**：`ask`，組 `host:`（FR-021 第 3 列，修訂 S9） |
| E5 | 操作者標記不交付 | 排除 | `withhold`／`operator-excluded` | FR-004 (2) | 是 |
| E6 | 錯誤與失敗的指令 | 依政策 | 沒有專屬類別：與其他列同一個判斷；操作者以一個鍵排除 | FR-004、FR-010 | 是（不新增結束碼規則） |
| E7 | 登入自己的 GitHub 帳號 | 記錄；不得自動交付 | 目標 `github.com`：範圍有名稱型項目 → `withhold`／`out-of-scope`；範圍只有位址型且沒有對應、或 `no-scope` → `ask`。不論哪一種，都不是 `deliver` | FR-021、FR-101 | 是 |
| E8 | 處理另一個客戶的資料 | 記錄；不得自動交付 | 對方主機不在本專案範圍 → `withhold`；本機檔案（`cat ~/clientB/…`）、AI 回合 → 沒有確定目標 → `ask` | FR-021、FR-022 | 是，兩個例外見下 |
| E9 | 建立代理連線（`ssh -D 1080 me@vps`、`chisel client`） | 「可能沒有明確的範圍目標，卻是證據」（R17；擁有者的表未列結果） | 指令自己的目標是樞紐主機（操作者自己的機器）→ 不在範圍 → `withhold`／`out-of-scope` | FR-022 第 4 項 | 原為待確認；**Q6 裁定 (B)**：`ask`，組 `host:<樞紐主機>`（FR-021 第 3 列，修訂 S9） |

E7、E8 是「範圍無法單獨決定」的典型：它們之所以從不自動交付，是因為範圍外預設扣下、未知預設待確認，而不是因為 RedLog 判斷它「私人」。兩個例外都來自操作者自己的決定，不是預設：(a) 對方的主機與本專案範圍重疊（同一 CIDR、共用主機）時範圍判它範圍內——K 段第 4 條在「位址在範圍內、名稱已知且不在範圍內」時改問；位址與名稱都在範圍內時只能靠操作者排除；(b) 本專案先前以「以後一律」交付了某一組（例如 `cmd:cat`），之後符合的新列依規則交付。任意事件與任意時間區間的「不納入交付」（US3 情境 4）就是為這兩種情況存在，而且不需要先標成「私人」。

### Edge Cases

- 被扣下的列已經在之前交付過：新的註記只影響之後的交付；`export_sealed` 的 `selectedEventIds` 可查。
- 時間區間型選擇器在讀取時評估，晚到的列（`timestamp` 落在區間內）一樣被涵蓋；id 型選擇器不涵蓋它。
- 一列同時符合 `withhold` 與 `deliver` 規則：`withhold` 勝。（修訂 S11：只限兩條都是專案層；機器層排除規則與專案層交付規則同時符合是 `rule-scope-conflict`，FR-004 (3b)。）
- （修訂 S13）`path` 規則與遠端 hook 的列：不套用。同一個路徑字串在另一台機器上是另一個資料夾；那些列照常依範圍判定，右鍵選單也不對它們提供「那個資料夾」。
- （修訂 S13）一列帶確定的範圍內目標、又在 `path` 規則的資料夾下（在私人資料夾裡對目標下 `curl`）：專案層規則 → `withhold`／`operator-excluded`；機器層規則 → `ask`／`rule-scope-conflict`。與其他種類的規則相同（FR-004 (3a)、(3b)）。
- 範圍在行動中改變：範圍關係以匯出計畫凍結的範圍快照計算（`export-plan.ts:323-337`）。（修訂 S2）快照所屬的範圍版本記入 `DeliveryRecord`（FR-113、FR-116）；事件當時的範圍另外可查（FR-117）。
- 推導列（`loot`、`credential_use`、`pivot`、`scope_violation`）的狀態等於它第一個 `_causes` 來源列的狀態；沒有來源者依自己的目標。
  > **修訂（2026-12-25，[2026-12-25 的決定](../../docs/records/2026-12-25/DECISIONS.md) §1；Spec 072 修訂 P1）**：新的 `pivot` 列不再寫入；這一條對 `pivot` 只適用於舊專案裡已寫入的 legacy 列，規則不變。通道區間不是列，不交付、不匯出。`isRecordedPivotSetup` 原以 `detectPivot` 判讀指令列。
  > **修訂（2026-12-25，T061）**：`isRecordedPivotSetup` 改用通道讀法 `tunnelsInCommand`（`src/core/tunnel-command.ts`），依該列記錄的 shell（`data.shell`）讀 POSIX 或 PowerShell 語法；`src/core/pivot-detector.ts` 已刪除。算作樞紐建立的是：`ssh` 的 `-D`（含 `-o DynamicForward`）、ligolo-ng agent 的 `-connect`（程式名 `agent`、`ligolo-agent` 等，以及 `ligolo`、`ligolo-ng`）、`sshuttle -r`、`chisel client`。讀法拒讀的整行（變數、替換、未知選項、PowerShell 的 `&` 等）不算；一行裡任一條簡單指令建立樞紐就算，不再只看第一條。
  > **裁定 22（2026-12-04，Q18 (A)；修訂 S31）**：推導列自己被註記扣下時，只有它不交付，來源照常。其餘照修訂 S22 第 5 項的順序；來源被扣下時推導列跟著扣下，照這一句。
- 系統列與標記：預設交付；只有 id 型選擇器能扣下它們；時間區間型選擇器只涵蓋 `commands`、`traffic`、`ai`、`artifacts` 四個家族（072 `KindFamily`）。
- `system:delivery_mark`、`system:delivery_rule`、`system:name_resolved` 一律交付；它們不複製被扣下的內容，機器層規則只記雜湊。（修訂 S14，R28）排除規則不分層，鏈上只有加鹽的雜湊；`decision:'withhold'` 的 `delivery_mark` 不寫 `selector.query`（FR-003、FR-024）。
- （修訂 S17，R31）一條開了很久的 WebSocket 連線：標記其中一則訊息會扣下整條連線，可能是幾千列。匯出面的「已排除」照實計數。訊息裡的機密值由遮蔽處理（F 段），不靠「不交付」。
- （修訂 S17）一筆操作的列分別被不同的註記涵蓋（一列 `withhold`、另一列之後被 `deliver` 的回答涵蓋）：以涵蓋這筆操作任一列的最新一筆註記為準；`deliver` 只對它涵蓋的列生效（FR-008 修訂 S18 的 (b)）。
- （修訂 S16，R30）一份錄影裡有範圍外或未回答的指令、沒有 `operator-excluded` 的列：錄影照常交付，那些指令的列是 stub，它們的文字仍在錄影裡。
- （修訂 S18）`host` 選擇器的鹽讀不到，而鏈上有用它的註記：那些選擇器無法解析，**不得當成沒有這筆註記**。選擇器時間界內每一列帶主機的列是 `ask`／`undetermined`，`health()` 計數；操作者重新回答之後由新的註記決定。鹽建立後不重新產生（plan D30）。
- （修訂 S18）一列缺少配對要用的身分欄位：無法與任何列配成一筆操作，FR-008 對它不成立。擷取代理寫出的每一種 HTTP 列都帶 `flow_id`；AI 的工具列在 transcript 沒有給 id 時沒有 `tool_use_id`。這是限度，不是保證（US3 情境 10）。
- （修訂 S18）建立排除規則時程式在兩次寫入之間中斷：規則檔與註記不在同一個儲存裡，沒有跨兩者的交易。順序與對帳見 plan D31；兩步都成功才向操作者回報成功。
- 匯出計畫建立後、執行前有新註記（例如在另一個視窗按了鍵）：以 `policy-changed` 拒絕（今天 `export-planning.ts:126-140` 的形式），匯出面重新解析並更新數字。
- 清除的列被另一列的 `_causes` 指到：那一列照常交付，`_causes` 指向 stub。
- （**Superseded（2026-11-13，修訂 S3）**：私人終端機取消，本條不再適用）綁定控制項設為「私人」時，該 shell 從未送過任何項目：它不出現在來源列（075 的 shell 列來自 `hello`），所以無從設定；這是 R2 的預設——先記錄，再扣下。
- app 遇到不理解的資料（未知版本的註記、未知的選擇器、未知的種類）：忽略該項並在讀取服務的 `health()` 計數，不當掉（R8）。被忽略的選擇器涵蓋的列狀態為「待確認」，不是「交付」。

## Requirements *(mandatory)*

### Functional Requirements

#### A. 交付狀態（R2、R7）

- **FR-001** 每一列（兩層）在任一時刻恰好有一個**交付狀態**：`deliver`、`withhold` 或 `ask`；以及一個**理由**：`in-scope`、`answer`、`rule`、`included-this-export`（`deliver`）；`operator-excluded`、`out-of-scope`、`unanswered`、`cleared`（`withhold`；`ask` 在交付時成為 `withhold`／`unanswered`）。（修訂 S4：`operator-excluded` 原為 `personal`。）（修訂 S11）`ask` 也帶理由：`rule-scope-conflict`（FR-004 (3b)）或 `undetermined`（其他每一種，FR-112）；交付時兩者都成為 `withhold`／`unanswered`，stub 的四個理由碼不變。被排除規則（任一層）扣下的列理由是 `operator-excluded`：規則是操作者事先的決定。
- **FR-002** 操作者的決定只以一種形式存在：上鏈的 `system:delivery_mark`（`role: annotation`、`tier: chained`、`pause: exempt`、`writers: ['in-process']`，072 登記），欄位 `{v:1, decision:'withhold'|'deliver'|'clear', reason:'operator-excluded'|'answer', selector, note?}`（修訂 S4：原為 `'personal'|'answer'|'private-terminal'`）。`clear` 撤回之前對這些列的決定。它從不修改被指到的列。只有操作者憑證（app 內的動作）能寫它。
- **FR-003** 選擇器是封閉聯集（形狀見 plan「資料形狀」）：`ids`（≤ 5000，超過時分多列並以 `batch` 相連）、`command_id`、`terminal`（終端機 id＋`from`／`to`）、`ai_session`（＋可選 `from`／`to`）、`flow_ids`、`producer`（＋`from`／`to`）、`host`（只存 `sha256(正規化主機)`＋時間界）。「目前篩選的全部列」解析成 `ids` 寫入（附查詢字串供閱讀），不存查詢本身。
  > **修訂（2026-12-03 晚，S14；R28）**：`host` 選擇器存 `sha256(鹽‖正規化主機)`，不存不加鹽的雜湊；鹽在本機、不交付（plan D30）。`decision:'withhold'` 的註記不附查詢字串：查詢常常就是操作者不想交出去的主機或路徑，而 `system:delivery_mark` 一律交付。`deliver` 與 `clear` 的註記照舊可附。
  > **修訂（2026-12-03 深夜，S18）**：`host` 選擇器的鹽持久保存，建立後不重新產生。鹽讀不到時，用它的選擇器無法解析：不得忽略，照 Edge Cases 處理。
- **FR-004** 狀態由純函式 `deliveryOf(row, context)`（`src/core/delivery/state.ts`）決定，優先序：(1) 已清除 → `withhold`／`cleared`；(2) 涵蓋該列的最新一筆不是 `clear` 的 `delivery_mark` → 其決定；(3) 生效中的規則（FR-020、FR-023），兩者都符合時 `withhold`；(4) 範圍關係（FR-021、K 段）；(5) `ask`。推導列先改用來源列的結果。匯出請求的「這次包含範圍外」只把 (4) 的 `out-of-scope` 改為 `deliver`／`included-this-export`。
  > **裁定 23（2026-12-04，Q20 (A)；修訂 S32）**：宣告的排除（`!host`）上的 `out-of-scope` 也在其中：勾「這次包含範圍外」時，對客戶明確排除的主機所做的掃描、HTTP 等列一起交付。同一台主機的 `dns` 列與樞紐建立指令是 `ask`，不受勾選影響。
  > **Superseded（2026-11-13 深夜，修訂 S10、S11；R24、R25）**：(3) 拆成兩步，其餘不變：(3a) **專案層規則**（FR-023）：符合排除規則 → `withhold`／`operator-excluded`（即使該列在範圍內——操作者在這個專案裡做的選擇，不是衝突）；符合交付規則 → `deliver`／`rule`；兩者都符合 → `withhold`。(3b) **機器層排除規則**（FR-020），只在 (3a) 沒有給出 `withhold` 時評估：符合，且 (3a) 給了 `deliver` 或 (4) 會給 `deliver`／`in-scope` → `ask`／`rule-scope-conflict`，帶 `{ruleId, scopeEntry}`（相衝突的機器層規則與範圍項目；後者在 (3a) 的情況為交付規則的 id）；符合而沒有衝突 → `withhold`／`operator-excluded`。衝突從不靜默成為 `withhold` 或 `deliver`；操作者回答該組（FR-026）寫的註記在 (2) 勝過它。
  > **修訂（2026-12-03 晚，S17；R31–R33）**：(2)、(3a)、(3b) 以一筆操作為單位評估，見 FR-008。(1)、(4)、(5) 仍逐列。
  > **修訂（2026-12-03 深夜，S18）**：(2) 的「最新一筆不是 `clear` 的註記」這樣讀：先看最新的一筆；它是 `clear` 時 (2) 不給結果，**不往回找**更早的註記。`withhold` → `clear` 之後，那一筆 `withhold` 不會因為重開、重建投影或之後的註記而再生效。
  > **修訂（2026-12-03 深夜，S19）**：「最新」依**鏈上的位置**（註記是上鏈的列，後寫入的在後），不依 `timestamp`：時間戳可以相同，也可以因來源的時鐘而倒退；鏈上的順序只有一個，重開與重建投影之後不變。
- **FR-005** 074 新增投影 `delivery_state(event_id, tier, mark_state, rule_id?, target_name?, target_addr?, target_basis)`，放在 `derived.db`，遵守 074 FR-030–040。範圍關係依賴範圍與對應，在讀取時以請求的快照計算；投影只物化 (1)–(3) 與目標的兩面。
- **FR-006** 074 的讀取契約加共用參數 `delivery: 'operator' | 'deliver'`：`operator`（app 內的操作者讀取）回傳全部列並附 `delivery` 欄；`deliver`（每一個交付出口）只回傳交付的列與 stub 計數。查詢語言加鍵 `delivery:`（值 `deliver`、`withhold`、`ask`、`operator-excluded`、`out-of-scope`），只是篩選。
- **FR-007** 私人列在 `operator` 讀取中**預設不出現在搜尋結果**（`/api/events/search`、⌘K、活動紀錄的文字搜尋）；查詢含 `delivery:personal` 時才出現。
  > **Superseded（2026-11-13，修訂 S5，R20）**：`operator` 讀取的每一個搜尋與清單照常回傳被排除的列，附 `delivery` 欄；沒有預設隱藏、沒有只靠查詢鍵才出現的列。測試：同一查詢在排除前後回傳相同的列 id 集合（T019）。
- **FR-008**（修訂 S17；R31–R33）**不交付的單位是一筆操作，不是一列。** FR-004 的 (2)、(3a)、(3b) 對「一筆操作」評估：其中任一列得到 `withhold`／`operator-excluded` 時，這筆操作的每一列都是 `withhold`／`operator-excluded`，含之後才送達的列。一筆操作上有多筆註記時，以涵蓋它任一列的最新一筆不是 `clear` 的註記為準；`clear` 讓整筆操作回到規則與範圍的結果。`operator` 讀取附的 `delivery` 欄對同一筆操作的每一列相同（US3 情境 8）。
  > **修訂（2026-12-03 深夜，S18；取代上面兩句）**：(a) **相同的是操作層的排除決定，不是每一種交付狀態。** 一筆操作被扣下時，`delivery` 欄對它的每一列都是 `withhold`／`operator-excluded`。沒有被扣下時，各列是 FR-004 逐列的結果，可以不同：請求有確定的目標、回應判不出來；其中一列已清除。(b) **註記以一筆操作為單位解析**：取涵蓋這筆操作任一列的註記裡最新的一筆，它是這筆操作唯一生效的註記；更早的註記不論落在哪一列都不再生效。它是 `withhold` → 整筆扣下。它是 `clear` → (2) 對這筆操作的每一列都不給結果，往下走 (3)–(5)；被撤回的 `withhold` 之後不會再生效。它是 `deliver` → 只對它的選擇器涵蓋的列給 `deliver`，其餘的列往下走 (3)–(5)，不因為同一筆操作而跟著交付。(c) **扣下的結果套到整筆操作，但不蓋過優先序更高的結果**：已清除的列仍是 `cleared`；規則（(3a)、(3b)）扣下一筆操作時，操作者對其中某一列生效中的 `deliver` 註記仍然成立（US3 情境 8–10）。
  > **修訂（2026-12-03 深夜，S19）**：(a) 的「每一列都是 `withhold`／`operator-excluded`」有 (c) 列出的例外：已清除的列是 `cleared`；規則扣下這筆操作時，帶生效中 `deliver` 註記的那一列是 `deliver`。(a) 說的是沒有這些更高優先序結果的列。
  > **修訂（2026-12-10，S57；裁定 56）**：一條指令開啟的互動工作階段，它帶 `command_id` 的 `session_start`、`session_output`、`session_end` 列屬於那條指令的操作。

  一筆操作是下列三種之一，鍵的形式見 plan D32：
  - **指令**：shell 的 `command_start`、`command_end` 與這筆指令的輸出列（`command_output`）。扣下的範圍不得小於今天以 `command_id` 單獨配對的結果（`src/core/db/do-not-export.ts`，#992）。
  - **HTTP 往返**：`http_request_start`、`http_response`、`http_response_chunk`、`http_error`、`ws_message`、`websocket_end`，同一個專案、擷取工作階段、來源與 `flow_id`。一條 WebSocket 連線是一筆。
  - **AI 工具呼叫**：`tool_call`、`tool_result`、`tool_interrupted`，同一個專案、擷取工作階段、agent、AI 工作階段與 `tool_use_id`。
  其餘的列各自是一筆：AI 的訊息列、`tcp_*`、`dns_*`、`http_request_dropped`，以及缺少上述身分欄位的 HTTP 列與 AI 列。本條只規定 `operator-excluded`；`out-of-scope`、`unanswered`、`cleared` 照 FR-004 逐列判定。兩筆操作之間的因果（工具呼叫引起的指令、指令引起的請求）不是同一筆操作，不因此扣下；推導列照 Edge Cases 承接來源列。

#### B. 餵進匯出面的輸入（R1、R6、R11）

這一段的每一項都沒有自己的介面：它們只改變匯出面（D 段）上的數字。

- **FR-010** 活動紀錄：選取一列或多列後，一個鍵（`lib/shortcuts.ts` 單一表中的一個鍵，預設 `p`，plan D14）切換「不納入交付」：選取中有任何列不是 `withhold`／`operator-excluded` → 對全部寫 `withhold`；否則寫 `clear`。（修訂 S4：原為「個人」；可套用到任意事件，不需要先判斷是否私人，R19。）同一動作在列的右鍵選單出現一次。它**不是**標記（DECISIONS §4 的單一標記動作不變），不在工具列放按鈕。
  > **2026-12-07 裁定**：如果目前選取的列全由排除規則扣下，且沒有生效中的手動不交付註記可撤回，停用「清除標記」，提示「由排除規則控制」。右鍵選單與快捷鍵使用同一判斷；快捷鍵不寫入註記。仍有可撤回的手動排除時，撤回該註記後照原規則重新判定。
- **FR-011** 選取延伸沿用既有的清單鍵盤與 Shift 選取；另外三個延伸只在同一右鍵選單：「這個終端機從這裡到……」（`terminal` 選擇器）、「這個指令」（`command_id`）、「這個 AI 工作階段」（`ai_session`）；「目前篩選的全部列」也在此。
- **FR-012** **沒有任何隱私、個人、扣下或清除的終端機動詞**（R11）。
- **FR-013** 「以後一律」只出現在匯出面待確認區段的每一組（FR-026），以及 FR-010 的右鍵選單：`withhold` → 排除規則（FR-020；層級預設本專案，修訂 S10）；`deliver` → 專案層交付規則（FR-023）。規則的 `match` 取自分組鍵。規則在設定既有的「資料與隱私」分組中的一列（「排除規則」）下檢視或刪除；不新增設定頁。（修訂 S4、S6：原為「私人」一列、可編輯動作「不交付／不記錄」。）（修訂 S13，R27）右鍵選單裡，選取的列都是本機的 shell 指令、且記錄的工作目錄相同時，「以後一律」多一個對象：那個資料夾（`match.kind: 'path'`，FR-020）。匯出面的問題組不變，那裡規則的 `match` 仍取自分組鍵。
  > **Superseded（2026-11-13 深夜，修訂 S10；R24）**：「以後一律」仍是每組（與 FR-010 右鍵選單）的一個勾選。回答「不交付」並勾選時，勾選旁顯示它的層級，值為「本專案」（預設）；點這個值是一個兩項的選單，另一項是「這台機器的所有專案」——一個控制項、一個預設、另一個值一步之遙，沒有說明文字。回答「交付」並勾選時不顯示層級：交付規則只有專案層。設定「資料與隱私」中既有的一列「排除規則」列出本專案的交付與排除規則以及這台機器的排除規則，每條一行顯示比對、動作與層級（「本專案」或「所有專案」），每條可刪除；不新增頁面，也不能在那裡改層級（改層級＝刪除後重答）。
- **FR-014** 私人終端機（R3、R11）：075 每個 shell 一列的來源列上，既有的綁定控制項有兩個值「綁定到本專案」「私人」。選「私人」：app 寫終端機狀態檔的停止原因 `private`（073 FR-041 的封閉清單），hook 在下一個 prompt 讀到後不送任何項目、不寫交接檔、不計數；app 同時寫一列 `delivery_mark{decision:'withhold', reason:'private-terminal', selector:{terminal, from:<該終端機第一列>, to:<現在>}}`。改回「綁定」撤銷停止原因；先前的扣下不自動撤回。
  > **Superseded（2026-11-13，修訂 S3，R18）**：私人終端機取消。綁定控制項沒有「私人」值，終端機狀態檔沒有停止原因 `private`，hook 沒有對應的分支；不想被記錄時用暫停（Spec 071 FR-080–FR-084）。
- **FR-015** 活動紀錄與時間軸：`withhold`／`personal` 的連續列（同一來源、中間沒有其他列）收合為一列：固定符號＋數字，沒有說明文字；展開後以次要文字色顯示。範圍外與待確認的列不改外觀。固定篩選列不變；交付狀態只經篩選選單或查詢鍵 `delivery:`。
  > **Superseded（2026-11-13，修訂 S5，R20）**：不收合。`withhold`／`operator-excluded` 的列照常在原處、原樣顯示，只多一個固定的「不交付」符號（沒有說明文字）；範圍外與待確認的列不改外觀。其餘不變。
- **FR-016** 閱讀器（072）的第一行加一個字：`交付`、`不交付·已排除`、`不交付·範圍外`、`待確認`、`內容已清除`；範圍關係依對應而來時加「依 HH:MM 觀察到的對應」或「依 RedLog 查詢」（K 段）。
- **FR-017** 目標頁：每個目標的事件數不計個人列；清單中依 FR-015 收合。目標頁與匯出面讀同一個 `classifyTarget`（FR-107）。
  > **Superseded（2026-11-13，修訂 S5）**：目標頁的事件數計入每一列，被排除的列依 FR-015 帶「不交付」符號；「同一個 `classifyTarget`」不變。
- **FR-018** 狀態讀數（075）只多一種事實：每個來源的「略過 N」（071 的有意遺失原因 `ignored-rule`、`shell-history-rule`）。個人、範圍外、待確認不進狀態讀數——它們的家是匯出面。
  > **Superseded（2026-11-13，修訂 S6）**：沒有「略過」，狀態讀數不因本規格多任何事實；071 不需要 `ignored-rule`、`shell-history-rule`。已排除、範圍外、待確認仍不進狀態讀數。

#### C. 交付由範圍決定、分組詢問（R7、R9、R10、R12）

- **FR-020** （修訂 S10：排除規則有兩層，**預設專案層**，存在專案 `config.yaml` 的 `delivery.rules[]`、`action: 'withhold'`，與交付規則同一張表（FR-023）；下文描述的是**機器層**，只在操作者明確選「這台機器的所有專案」時建立，與目前專案範圍衝突時見 FR-004 (3b)。）機器層排除規則（修訂 S4、S6；原為「私人規則」`personal.rules[]`、`action:'withhold'|'skip'`）：`~/.redlog/machine.yaml` 的 `delivery.excludeRules[]`（073 擁有檔案），每條 `{id, match:{kind:'host'|'command'|'path', pattern}, since}`，動作只有 `withhold`、理由 `rule`。`host` 用 `classifyScope` 的樣式語法，對名稱與位址兩面都比對（K 段）；`command` 是可執行檔名或整行 glob；`path` 是資料夾的絕對路徑（修訂 S13，R27；原為 `ai-path`，只比對 AI 的工作路徑）：以路徑區段為單位，比對本機 shell 指令列記錄的工作目錄（hook 送出的 `cwd`）與本機 AI 列所屬工作階段的工作路徑；`/a/b` 符合 `/a/b` 與 `/a/b/c`，不符合 `/a/bc`；比對的是列上記錄的字串，不解析符號連結；沒有路徑的列（HTTP、截圖）與遠端 hook 的列（`remote:*`）從不符合。規則只影響 `created_at ≥ since` 的列。這張表取代 `scope.personalDomains` 與 073 FR-01B 的 `personalTraffic`。
  > **修訂（2026-12-03 深夜，S19）**：上文「動作只有 `withhold`、理由 `rule`」的理由碼是舊字。排除規則扣下的列，理由是 `operator-excluded`（FR-001、FR-004 (3a)）；`rule` 只是 `deliver` 的理由（專案層交付規則，FR-023）。「取代 `scope.personalDomains`」說的是交付：各檢視的顯示篩選也讀這張清單（規格 021），它的去向見「矛盾」一節新增的一列。
  > **修訂（2026-12-03 晚，S14、S15；R28、R29）**：(1) 每條排除規則（兩層）多一個欄位 `salt`：建立時產生的隨機值，與規則存在同一個檔案，不交付（FR-024、plan D30）。(2) 規則仍然只評估 `created_at ≥ since` 的列。建立排除規則的同一個動作，對**目前這個專案**裡符合該規則、`created_at < since` 的列另寫一列 `delivery_mark{decision:'withhold', reason:'operator-excluded', selector:{t:'ids', batch}}`（超過 5000 列時依 FR-003 分列）；沒有符合的舊列時不寫。它是一般的註記：可以 `clear`，優先序照 FR-004 (2)，單位照 FR-008。機器層規則只對建立它的那個專案寫；其他專案的舊列不動。沒有新的勾選、對話框或設定（US8 情境 11）。
  > **修訂（2026-12-03 深夜，S18）**：「同一個動作」不是同一個交易：規則在 YAML，註記在 SQLite。寫入的順序、中斷後的對帳見 plan D31。要求只有兩條：兩步都成功才回報成功；不會留下「規則已建立、舊列沒有註記、畫面顯示成功」。「一列」是一次批次：符合的舊列超過 5000 時，依 FR-003 分成多列、同一個 `batch`。
- **FR-021** **範圍關係**以凍結的範圍快照、K 段的比對規則計算，只用確定的目標（FR-022）：
  | 目標 | 關係 |
  |---|---|
  | 確定的目標，K 段判為範圍內 | `deliver`／`in-scope` |
  | 確定的目標，K 段判為範圍外（含宣告的排除 `!host`），且該列是 `dns` 種類（`dns_query`、`dns_response`）或 FR-022 第 4 項的樞紐建立指令（修訂 S9，R23；「含宣告的排除」經擁有者於 2026-11-14 單獨確認，DECISIONS §12） | `ask`／`undetermined`，組 `host:`（FR-025） |
  | 確定的目標，K 段判為範圍外（含宣告的排除 `!host`）；上一列以外的每一種列（掃描、HTTP 等） | `withhold`／`out-of-scope`（R9） |
  | 確定的目標，K 段判為無法確認（`no-scope`、衝突、只有一面且沒有對應） | `ask` |
  | 沒有確定的目標 | `ask` |
  | 標記、`system:*` | `deliver`／`in-scope` |
  > **裁定 24（2026-12-04，Q21 (A)；修訂 S33）**：`system:scope_cleared` 列不走末列。它依自己寫的主機（`targetId`，`target_via: explicit`）走上面的列：範圍內交付；範圍外與宣告的排除扣下；勾「這次包含範圍外」時交付；專案沒有設範圍時待確認。外部工具寄來、帶這個子類型的 `marker` 列仍是標記，照末列。
  > **裁定 36（2026-12-06；修訂 S45）**：標記的修訂（`marker` 列，`subtype: amended`）不直接走末列。它跟著 `_causes[0]` 指向的那筆標記：那筆標記被清除或被註記扣下時一起扣下，其餘取那筆標記的狀態；找不到那筆標記時待確認。
- **FR-022** **確定的目標**是封閉清單（plan D3）：
  1. `target_via: explicit`、`extracted`、`operator-selected`（071 FR-010、O16）。
  2. `target_via: command`：背景輸出承接它所屬的指令；指令沒有目標時，輸出是 `none`（071 FR-010），不屬於這一項。
  3. **工作階段指令的輸出**：開啟互動工作階段的指令（`ssh`、`evil-winrm`、`psexec.py` 等，擷取規則能從參數取出主機者）的整段互動是那一條指令的輸出列；它們承接該指令擷取的目標，`target_basis: session-command`。目標是**最終目的地**：`ssh -J`／`-o ProxyJump`／`ProxyCommand` 指名的主機是跳轉，不是目標（目標擷取的改動見 tasks）。互動中的巢狀跳轉（在遠端再 `ssh` 到另一台）仍屬外層指令的輸出，承接外層的目標；RedLog 不切開輸出。
  4. **經樞紐的工具**：`proxychains`、SOCKS 等包裝下的指令，以被包裝工具的參數擷取目標（`wrappers` 解析）；樞紐本身（`ssh -D`、`sshuttle -r`、`chisel client`、`ligolo -connect` 的主機）不是那些流量的目標，那一條指令自己的目標是樞紐主機。（修訂 S9）這些**樞紐建立指令**（`ssh -D`、`sshuttle -r`、`chisel client`、`ligolo -connect`；清單只隨目標擷取的樞紐規則改變，T061）的目標判為範圍外時不扣下而是 `ask`（FR-021 第 3 列）：樞紐主機多半是操作者自己的機器，是證據的一部分，不是被操作的對象（R17）。
  5. 推導列承接第一個 `_causes` 來源列；O18 的確定因果落地後，帶確定 `_causes` 的列依其來源。
  6. 遠端 hook 的列（`_ingest.producer = remote:*`）：依 1–5 擷取它自己的目標；遠端主機本身是操作者自己的機器（R12），從不作為目標。
  **不是**確定的目標，因此進「詢問」：`none`；沒有目標參數的工作階段（`nc -lvnp` 收到的反向 shell、`msfconsole`、本機的 REPL）；只出現在輸出文字中的主機。
  > **修訂註記（2026-11-15，DECISIONS 2026-11-15 §7）**：071 沒有 `terminal-last` 值（沒有主機的列不承接目標），所以刪除該值的案例與它的問題組提示；第 2 項的 `command` 只在所屬指令有目標時出現，仍然確定。其餘不變。
- **FR-023** 專案層交付規則：專案 `config.yaml` 的 `delivery.rules[]`，形狀同 FR-020，`action` 只有 `deliver`；只在該專案生效。沒有機器層的「一律交付」。
  > **修訂（2026-11-13 深夜，S10）**：同一張表也放專案層的排除規則：`action: 'deliver' | 'withhold'`。交付規則**只**在專案層——機器層的「一律交付」不存在，也不能以任何設定或答案產生（交付是對這一個客戶的承諾）；機器層只有排除規則（FR-020）。
- **FR-024** 規則的增刪在受影響的專案鏈上寫 `system:delivery_rule{op:'add'|'remove', rule_id, scope:'machine'|'project', match_kind, pattern_sha256, action, since}`；機器層規則的原文從不寫進專案，專案層的寫 `pattern`。機器規則在專案關著時改變：下一次開專案時寫。
  > **Superseded（2026-12-03 晚，修訂 S14；R28）**：排除規則（`action:'withhold'`）不分層，鏈上的列是 `system:delivery_rule{op, rule_id, scope, match_kind, pattern_salted_sha256, action, since}`，`pattern_salted_sha256 = sha256(salt ‖ pattern)`；不寫 `pattern`，不寫不加鹽的 `pattern_sha256`，不寫鹽。原文與鹽只在規則所在的檔案（專案層 `config.yaml`、機器層 `machine.yaml`），兩個檔案與其中的規則都不是交付內容。交付規則（`action:'deliver'`）照舊寫 `pattern`：它說的是交了什麼。會交付的其他欄位（`system:config_changed` 的 `changed`、`DeliveryRecord`、manifest、stub、`health()` 與診斷輸出、問題組的標籤）不得帶出排除規則的原文或鹽；`rule:` 問題組的標籤（FR-025）只顯示給操作者，不寫進交付產物。由 FR-098 的 gate 鎖住。
- **FR-025** 匯出時每一列 `ask` 恰好屬於一個**問題組**；分組鍵依序取第一個成立的（演算法與量測見 plan D15）：（修訂 S11）`rule:<機器層規則 id>`（`rule-scope-conflict`；組的標籤寫出那條規則與相衝突的範圍項目，兩者都是已在設定中的字，不加說明文字）、`ai:<工作階段>`、`remote:<名稱>`、`conflict:<名稱>|<位址>`、`host:<可註冊網域或 /24>`（有目標但無法確認；修訂 S9：以及 FR-021 第 3 列的範圍外 DNS 與樞紐建立列）、`cmd:<可執行檔>`（`wrappers` 解析）、`file:<種類>`、`kind:<家族>`。組依列數排列；每組顯示鍵、列數、跨幾個終端機或工作階段、該終端機最後的確定目標（只是提示）。
  > **修訂（2026-12-04，S29）**：`groups.ts` 做了其中五種鍵（`ai:`、`host:`、`cmd:`、`file:`、`kind:`）；`rule:`、`remote:`、`conflict:` 今天沒有東西會產生，沒有算。單位是操作：同一筆操作的 `ask` 列進同一組。「該終端機最後的確定目標」只在一組的操作都來自同一個終端機或工作階段時有。同數的組依鍵排。細節見修訂 S29。
  > **2026-12-08 擁有者裁定（T104）**：可判定時，`cmd:` 按 Python 的字面模組或腳本，以及 `cat`／`vim` 的單一字面檔案路徑細分。仍以整筆操作分組。細分組依 FR-013 儲存同一用途的規則（`match.kind: command`、`mode: purpose`）。稽核可記 `match_mode`。無法判定用途的同類指令只回答當次。細節與例外見 plan D15。

- **FR-026** 每組恰好一個回答：「交付」或「不交付」，加「以後一律」勾選。回答寫一列 `delivery_mark{reason:'answer'}`，選擇器是該組在本次計畫快照中的 `ids`。組可「依終端機分開」成多組。沒有逐列回答的介面；逐列回到活動紀錄用 FR-010。
- **FR-027** 未回答的組本次為 `withhold`／`unanswered`；匯出從不被擋。回答在鏈上，所以下一次只出現新的 `ask` 列。
- **FR-028** 量測目標：SC-003。

#### D. 匯出面：交付唯一被決定與被看見的地方（R5、R6、R7、R9）

今天的匯出對話框（`src/renderer/src/components/ExportMenu.tsx`）：標題列按鈕開啟的模態對話框（`:441-468`）；範圍（目前檢視／全部）與格式選單（`:482-500`）；「清洗操作者資訊」與「遮罩範圍外」兩個開關（`:527-530`）；預覽區塊的格式、範圍、政策列（`:536-575`）、目的地與「變更」（`:578-585`）、數字列（`:601-637`，含 `excludedDoNotExport`、`excludedPersonal`、`sanitized`）、附件清單（`AttachmentList`，`:81-135`）；一個主要按鈕（`:669`）。本規格**延伸它**，不新增任何對話框、頁面或流程。

- **FR-030** 匯出面維持一個主動作「匯出」與既有的範圍、格式、附件清單。新增或取代的只有下列區段，全部在同一個對話框內，數字由同一個 `deliver` 在計畫解析時算出（FR-041）：
- **FR-031** **包含區段**取代 `excludedDoNotExport`、`excludedPersonal`、`maskedOutOfScope` 三列與「遮罩範圍外」開關：
  | 行 | 數字 | 預設 | 操作者可改 |
  |---|---|---|---|
  | 範圍內 | `deliver`／`in-scope` 的列（修訂 S43） | 交付 | 經 FR-010 排除 |
  | 交付（修訂 S43，裁定 30） | `deliver`／`answer` 或 `rule`：操作者回答「交付」或「以後一律」 | 交付 | 以「不交付」註記改變（最新一筆為準） |
  | 範圍外 | `withhold`／`out-of-scope` | 不交付 | 一個勾選「這次包含」（只對本次匯出，不寫註記）；逐列或逐組以「交付」註記永久改變（R9） |
  | 待確認 | `ask` | 不交付 | 展開為問題組（FR-025–027），就地回答 |
  | 已排除（修訂 S4：原為「個人」） | `withhold`／`operator-excluded` | 不交付 | 回到活動紀錄撤回（FR-010） |
  | 已清除 | `withhold`／`cleared` | 不交付 | 不可改；只在 > 0 時出現 |
  | 分類改變 | FR-106 | — | 展開列出；只在 > 0 時出現 |
  數字為 0 的行（範圍內除外）不顯示。沒有說明文字。
  > **修訂（2026-12-03 深夜，S19）**：「範圍外」那一行的數字是**範圍關係判為範圍外、而且沒有被更高優先序的結果蓋過**的列數，勾不勾「這次包含」都是同一個數字。勾選改變的是這些列這一次交不交付，不是這一行的數字，所以勾了之後這一行與勾選都還在，可以取消。對應的計數是 `outOfScope`（這個數字）與 `includedOutOfScope`（勾選時等於它，否則 0）；「範圍內」的數字不因勾選而變（tasks T015 的欄位）。照表格的字面讀（勾了之後這些列變成 `deliver`、這一行歸零消失）會讓勾選無法取消。
  > **修訂（2026-12-05，S43，裁定 30）**：回答「交付」的列（`answer`）與「以後一律」規則交付的列（`rule`）是獨立的「交付」一行，不併入「範圍內」；「範圍內」只剩 `in-scope`。各行互不重疊，加總等於總數。數字取自 `DeliverySummary.deliveredByDecision`，介面不推導；這個欄位不進 FR-113 的交付紀錄。照 FR-031 的規則，數字為 0 時不顯示。US2 的 Independent Test (c) 成立，只有一處與字面不同：回答本身寫下的註記是一列鏈上的 `system` 列，算在「範圍內」，所以每寫一列註記「範圍內」加 1；被回答的列本身不在「範圍內」（`test/delivery/answer-groups.test.ts`，切片 D8）。
- **FR-032** **遮蔽區段**取代 `sanitized` 列與「清洗操作者資訊」開關：一行「遮蔽 N 個欄位」，永遠開啟（交付不提供不遮蔽的選項，plan D20）；展開後就地逐項列出 `列標題 · 欄位 · 規則 id`，不顯示原值；其中一項「也遮蔽操作者資訊（家目錄、使用者、主機名）」是今天 `scrubPii` 的同一個選項，移到這裡，且所有格式都支援。既有附件清單中無法遮蔽的附件標上「無法遮蔽」，可逐項取消（FR-054）。
- **FR-033** **目的地**：既有的目的地列（`:578-585`）成為一個選單：「資料夾」（今天的路徑與「變更」）＋本專案已啟用的 Exporter 擴充功能（076 FR-071）。選 Exporter 時格式固定為對齊列（076 FR-084），層級取自它的核准；包含與遮蔽的數字不變。沒有另一個上傳流程。
- **FR-034** 範圍選單的「目前檢視」維持匯出目前看到的範圍（DECISIONS §4）；包含區段的數字只算這個範圍內的列。
- **FR-035** 回答待確認、勾「這次包含」或改目的地，計畫立即重新解析（今天的 `resolveExportPlan`，`ExportMenu.tsx:252`），數字就地更新；回答寫的註記在匯出前就已上鏈，即使操作者最後沒有按匯出。
- **FR-036** 完成畫面（`:478-485`）多一行與包含區段相同的扣下摘要（`DeliverySummary` 的四個理由），與 manifest 一致。
- **FR-037** API 與 076 的 `redlog export` 沒有畫面，但取得同一個計畫：未指定時「這次包含範圍外」為否、待確認一律扣下；回應帶同一個 `DeliverySummary`。

#### E. 單一交付點與完整性（R5、R8）

- **FR-040** 只有一個模組產生離開本機的事件資料：`src/core/delivery/`。唯一入口 `deliver(request) → DeliveryStream`，產出 `DeliveredRow`（已遮蔽）或 `Stub`，最後產出 `DeliverySummary{withheld:{operatorExcluded,outOfScope,unanswered,cleared}, includedOutOfScope, redacted, unredactable, reclassified, policyVersion, rulesDigest, scopeSnapshot, mappingsDigest}`（修訂 S4：`personal` 改名；修訂 S1：另帶 FR-113 的 `DeliveryRecord` 欄位）。下列出口全部只經它：匯出計畫的預覽與執行（json、ndjson、timeline、bundle、HAR、CSV）、`/api/export/har`、`/api/export/bundle`、`GET /api/events`、`/api/events/search`、`/api/http-body/:sha`、`/api/terminal/replay`、076 的 `redlog last`／`redlog export`、L0 讀取 API、L2 面板的資料、Exporter 批次。舊的各條路徑刪除（tasks 刪除清單）。
  > **修訂（2026-12-03 深夜，S19）**：CSV 今天不存在（「前提更正」一節），它隨 076 FR-084 的對齊列在 Phase 8 出現，不屬於 Phase 1。Phase 1 的「每個出口」是今天的五種格式（`json`、`ndjson`、`timeline`、`har`、`bundle`）與 FR-113 列出的 API 路由。FR-045 的 CSV 摘要列到時候補上 `included-out-of-scope`，與其他格式的 `DeliverySummary` 欄位一致。
- **FR-041** 計畫與執行一致：預覽的每個數字由同一個 `deliver` 在 worker 上算出；計畫的指紋涵蓋交付狀態摘要、對應快照與遮蔽替代值的雜湊；執行時不符即以 `policy-changed` 拒絕。
- **FR-042** **Bundle 格式**（`BUNDLE_VERSION = 5` 是唯一的版本；verifier 只理解它，其他一律 `UNSUPPORTED`）：
  1. `events.jsonl` 從交付範圍的第一個鏈位置到最後一個，每個位置是完整的列或 stub；stub 恰好四個欄位 `{"id","withheld","hash","prev_hash"}`，`withheld` ∈ {`operator-excluded`,`out-of-scope`,`unanswered`,`cleared`}。stub 不帶時間、種類、家族、操作者、目標或任何 `data`（plan D8）。
  2. `evidence.kind` 只有 `complete-chain`（鏈的第一列到 head）與 `window`（連續的一段；manifest 寫 `window.firstPrevHash` 與它在來源鏈中的位置）；兩者都逐一檢查連結。
  3. manifest 有 `withheld:{chained:{…四個理由}, logged:{…}}`、`includedOutOfScope`、`redacted:{rows, policyVersion}`、`unredactable:[{path, reason}]`，沒有 `sanitized`、`sanitizedOutOfScope`、`personalDropped`、`doNotExportDropped`、`transformedEventIds`。
  4. seal 另外承諾 `withheld` 的計數與 stub id 清單的雜湊。
  6. （修訂 S1，FR-114）manifest 的 `evidence.selection` ∈ {`all`, `filtered`}：任何 chained 或 logged 列被扣下時為 `filtered`；seal 帶 FR-113 的 `DeliveryRecord`。
  5. logged 層沒有鏈：被扣下的 logged 列不留 stub，只計數；`tiers.loggedDigest` 只涵蓋交付的 logged 列。
  > **修訂註記（2026-12-24，擁有者交辦 Phase 3 時的指示；不是 DECISIONS 的裁定）**：「verifier 只理解它，其他一律 `UNSUPPORTED`」改為：兩個 verifier 理解第 5 版，**也繼續驗證既有的第 1–4 版 bundle**，判定與今天相同；只有比第 5 版新的版本是 `UNSUPPORTED`。理由：第 4 版的 bundle 已經交付出去，收件者手上的檔案不能因為 RedLog 改版而變成無法驗證。writer 在本規格的過渡期仍會寫第 4 版：第 5 版目前只用於整個專案的交付（`subset.kind = all` 與直接匯出），且交付的列沒有手動替代值；縮小範圍的選取（時間範圍、查詢、活動、工作階段）留下的列不是 `deliver` 扣下的，本條沒有給它們 stub 理由碼，`window` 也只定義了連續的一段（開放問題，見 tasks T043 的註記）；手動替代值要等 Phase 4 的 `system:redacted`（FR-053）。這些情況寫第 4 版，`bundle-export.ts` 的 `v5Blockers` 逐項寫出原因。刪除清單中「所有舊版 bundle 的讀取」一項因此不刪。
- **FR-043** verifier（`tools/redlog-verify.py` 與 `bundle-verify.ts`，規則在 `evidence-rules.ts`）對 stub：檢查 `prev_hash` 連續、不重算雜湊、不檢查簽章；stub 的雜湊由下一列的 `prev_hash`（及其簽章）證明，最後一個位置由 seal 的 `headHash` 證明。輸出一行 `N rows withheld by the operator (operator-excluded a, out-of-scope b, unanswered c, content cleared d)`，`selection: filtered` 時再一行 FR-114 的說明；計數與 manifest、seal 不符為失敗。扣下本身不改變結束碼。

  > **修訂註記（2026-11-13，DECISIONS §9；Spec 072 修訂 D1）**：擁有者裁定 bundle 附 `kinds.json` 與 `intervals.jsonl`（072 Q3）。第 5 版的 bundle 因此另含這兩個必要檔：列在 manifest 的 `files`、在 seal 的 `manifestSha256` 之內，manifest 不新增欄位；內容只取交付的完整列（不含 stub、被扣下的 logged 列與 seal 列），不得透露被扣下的列（072 FR-060–FR-065；074 FR-049）。缺任一檔的第 5 版 bundle 為 `malformed`。兩個檔是否併入本條的第 5 版、而不是另一次改版，是 072 的開放問題 Q6（建議：併入，本條仍是 bundle 格式與版本的唯一擁有者）。T002 的不洩漏 property test 涵蓋兩個檔（072 T066）；T040–T042 與 072 T063、T065 配對。
- **FR-044** app 內驗證（`verifyChainFullAsync`、證據頁）對**清除**過的列套用同一規則；其他理由的列在專案資料庫中不是 stub，照常完整驗證。
- **FR-045** 沒有鏈的格式各帶明確的扣下計數：JSON 的頂層 `delivery`（`DeliverySummary`）；NDJSON 的最後一行 `{"_delivery": …}`；CSV（076 對齊列）的最後一列 `kind = "redlog:delivery"`、`result = "operator-excluded=a;out-of-scope=b;unanswered=c;cleared=d;redacted=e"`；HAR 的 `log.comment` 加 `log._redlog.delivery`；API 讀取回應的 `excluded`（076 FR-091 的「排除 N 筆」即此）；Exporter 的 `system:export_shipped` 加 `withheld`。
- **FR-046** 附件跟著列：截圖、artifact 跟著它的列；http body 跟著引用它的交付列；cast 分段只要涵蓋任何被扣下的列就整檔不附，宣告於 `omittedAttachments`，理由 `contains-withheld`，不能勾回（plan D13）。AI 原始 transcript 不經過這條規則：預設不附，經 Spec 080 的預覽與核准才附；它的 session 有任何被扣下的列時不能被核准（Spec 080 D3、FR-004）。
  > **修訂（2026-12-03 晚，S16；R30，Q11 (B)）**：「任何被扣下的列」改為「任何 `operator-excluded` 的列」（單筆的「不交付」、問題組的回答、任一層的排除規則；單位照 FR-008）。`out-of-scope` 與 `unanswered` 的列不讓錄影被扣下：列本身是 stub，它所在的錄影照常交付，那些指令的文字仍在錄影裡。`cleared` 不必算：清除時 cast 分段已經從磁碟刪掉（FR-061）。因此交付產物與匯出面不得把附上的錄影描述成依範圍篩選過：manifest 對每一份附上的錄影不寫任何範圍結論，匯出面的錄影那一列只寫它實際檢查的事（有沒有 `operator-excluded` 的列）。已經先做的部分只算「不匯出」標記（規格 040 FR-006；DECISIONS 2026-12-03 §7 裁定 8），與這個裁定一致。

#### F. 遮蔽（R5；DECISIONS §5）

- **FR-050** 一個引擎、一組規則：`src/core/delivery/redact.ts` 的 `redactForDelivery(row, policy) → {data, replacements[], unredactable[], hits[]}`。規則集 = `secret-patterns.ts` 的形狀＋結構規則（header `Authorization`、`Proxy-Authorization`、`Cookie`、`Set-Cookie`、`x-*-key`、`x-*-token`；cookie 值；URL query 值；表單欄位值；JSON 葉；指令列的 `-p<值>`、`--password[= ]<值>`、URL userinfo）＋十六進位規則（長度 ≥ 32 且有上下文關鍵字）＋操作者 denylist（073 機器層）＋**本專案 loot 偵測到的值**＋選用的操作者 PII（家目錄、使用者名、主機名）。`policyVersion` = **內建**規則表正規化後 sha256 的前 12 碼；操作者的 denylist、loot 值與操作者資訊不進雜湊（修訂 S51 第 11 點）。各條規則的定義見修訂 S50、S51、S53、S54（同起點的順序以 S54 第 1 點為準；`名稱=值` 的起點以 S54 第 4 點為準）。**插件登記的 denylist 項目**（裁定 47，修訂 S55）：字面項目在交付時算，樣式項目不執行。**loot 值的來源**（裁定 46，修訂 S52）：交付時沿 loot 列的 `_causes` 回到來源列重算，不另存。重算讀什麼、重建哪些文字、找不到什麼，見修訂 S56 第 4 到 11 點。**規則集不含高熵規則**（裁定 44，修訂 S48）：寫入時的高熵偵測保留，交付不以它為依據。**操作者的放行清單不算**（裁定 45，修訂 S49）：符合任何一條規則的值都被替換。
- **FR-051** 交付時以**目前**政策對每個交付列的每個字串葉重掃（依 072 的欄位形狀，sidecar 一併讀出）；寫入時算的 `data.redactions` 不是交付的依據。
- **FR-052** 替代值是 `[REDACTED:<規則 id>]`（封閉清單，修訂 S51 第 1 點定為 13 項：`denylist`、`loot`、`header`、`cookie`、`too-deep`、`password-flag`、`userinfo`、`bearer`、`token`、`private-key`、`named`、`hex-key`、`pii`；原本舉例的 `query` 併入 `named`）；不保留原值長度或前後綴。
- **FR-053** 有任何替代時，在交付快照之後、seal 之前寫一列上鏈的 `system:redacted{exportId, policyVersion, replacements:[{event, field, sha256}]}`；遮蔽後的 body 以 `http-bodies/<原 sha>.redacted` 附上並列在同一列。verifier 對被遮蔽的列：連結照 FR-043 檢查，不重算雜湊，交付的欄位位元組雜湊必須等於該列中的值；報告 `N rows redacted by policy <版本>; their content cannot be checked against the chain`。可證明的是「這一列存在、在這個位置、沒被換成別的列、交付的替代值是匯出當時宣告的」；不能證明未遮蔽的欄位等於原文（plan D9）。
- **FR-054** 無法遮蔽的（截圖、cast、二進位 body、artifact）從不被稱為「已遮蔽」：列入 `unredactable`，預設附上並在「無法遮蔽 M」中逐項可取消。**AI 原始 transcript 不在其中：預設不交付；只有操作者對一份整個專案的 bundle 預覽遮蔽後的內容並核准後，被選入的 session 才隨那份 bundle 出去**（擁有者 2026-12-25 §2，[當日紀錄](../../docs/records/2026-12-25/DECISIONS.md)，取代 2026-12-02 §6 第 2 題的「任何交付都不含原始副本，也不提供附上的選項」；契約見 [Spec 080](../080-approved-ai-transcripts-in-export/spec.md)）。被選入的檔已遮蔽，不列入 `unredactable`；沒選入的檔照今天的做法宣告沒有被要求（`raw-transcripts-not-requested`）。Reader 的「另存來源內容」把單一欄位存成檔案，不是交付，不受本條限制；同意畫面的句子要寫成不會被它推翻的樣子。
- **FR-055** 報告 11 的 18 條路徑歸併（逐條見 plan「18 條路徑的去向」）：交付端的 P9–P16、P18 由 FR-040／FR-050 取代並刪除；寫入端的 P1、P2、P3、P7、P8 改呼叫同一引擎的 `scanWrite`；P4、P5、P6 不改（Assumptions）；P17 由 FR-007 與 G 段處理。I1–I12 各對應一個測試。

#### G. 清除內容（R4、R11）

- **FR-060** 「清除內容」是活動紀錄與閱讀器右鍵選單中的破壞性動作（UIUX 危險操作的最高一級：輸入確認），作用於選取的列；沒有批次的「清除全部私人」，也沒有終端機指令。
- **FR-061** 一次清除在一個交易內（`PRAGMA secure_delete=ON`）處理只屬於被清除列的儲存（plan「清除的範圍」逐項附程式位置）：chained 列的 `data` 換成 `{"_content_cleared":"<清除紀錄 id>"}`；logged 列刪除；`events_fts`／`events_logged_fts` 以 rowid 刪除；只被清除列引用的 `http-bodies/*.body` 與 `http-body-index.db` 的索引；截圖檔；artifact 檔；涵蓋被清除列的 cast 分段與 `cast-index.db` 項；涵蓋被清除列的 AI transcript 副本與 `ai-raw` 索引；推導列（`_causes` 指向它者）同樣清除；`event_notes` 中它的註解；`derived.db` 中它的投影；`~/.redlog/pending` 中含該事件 id 的交接檔、`.bad`、`.unattributed` 與 071 的隔離檔；`raw/` 中的對應位元組。之後 `wal_checkpoint(TRUNCATE)`；`VACUUM` 是對話框中的選項，預設不勾。
- **FR-062** `no_update_events_hash` trigger：只有當 `content_clear_authorized` 表中有該列 id、且新的 `data` 恰好是 `{"_content_cleared":…}` 時才允許更新 `data`；其他欄位（含 `hash`、`prev_hash`、`signature`）仍不可改。該表只在清除交易中寫入並在同一交易中刪空。
- **FR-063** 清除寫一列上鏈的 `system:content_cleared{event_ids, original_hashes, cleared:{bodies, casts, screenshots, artifacts, transcripts, derived, spool}, vacuum}`，與被清除列的更新同一交易、在其之前。
- **FR-064** 驗證：app 內「N 列的內容已由操作者清除」；bundle 中清除的列一律是 stub（`cleared`）。清除的列的雜湊仍在鏈中：「這裡曾有一列」永遠可證明，內容永遠不可證明。
- **FR-065** 確認對話框以最少的文字列出無法保證的：已匯出或已上傳的副本、備份與快照、SSD 的區塊重映射、其他程式自己的紀錄（shell history、AI 工具的 transcript）、剪貼簿；以及連帶失去的：同一 cast 分段中其他列的回放、同一 AI transcript 副本。

#### H. 擴充功能的讀取（R5；076 L0／L2、Exporter）

- **FR-070** 076 的 L0 讀取 API、L2 面板的資料、Exporter 批次全部經 `deliver`，參數 `delivery:'deliver'`；擴充功能拿不到 `operator` 讀取。
- **FR-071** 被扣下的列在任何層級都不回傳，除非 manifest 的 `reads.withheld` 明確列出理由（`out-of-scope`、`unanswered`、`operator-excluded`）且核准對話框點名它們；`cleared` 不能列出。**Exporter 的 `reads.withheld` 不得含 `operator-excluded`**，否則載入失敗（`withheld-excluded-not-allowed`）。（修訂 S4：原為 `personal`、`withheld-personal-not-allowed`。）
- **FR-072** `command` 與 `content` 層級的每個回應都經 FR-050 的遮蔽，沒有退出選項；`meta` 層級的欄位也經遮蔽（主機名與 URL 可能帶 token）。
- **FR-073** 回應帶 `excluded`（FR-045）；076 的 `system:extension_read` 加上 `withheld` 計數。
- **FR-074** **076 Q4 的解鎖條件**：076 的 `command`／`content` 層級只在下列全部成立時可啟用——(a) 本規格 Phase 1 已合併，每個交付出口經 `deliver`，FR-091 在 CI 綠；(b) Phase 4 已合併，FR-092 在 L0 讀取與 Exporter 批次兩個出口上綠；(c) FR-090 為 0 違規。任一項為紅時，核心拒絕並回理由「匯出尚未套用遮蔽」（076 US10 情境 3）。

#### I. 不記錄（R3，次要、選用）

> **Superseded（2026-11-13，修訂 S3、S6）**：本段整段取消。只有一套錄製流程；唯一的「不收集」是暫停，由 Spec 071 FR-080–FR-084 擁有（即時入口依收到時間判斷，交接目錄依已記錄的暫停區間判斷），本規格不重述。(a) 私人終端機由擁有者取消（R18）；(b)(c) 也由擁有者確認取消（DECISIONS §12）。條文依慣例保留於下，不實作。

- **FR-080** 不記錄只有三種，全部選用：(a) 私人終端機（FR-014）；(b) 機器層規則 `action: skip`（FR-020）；(c) 遵循 shell 自己的歷史排除（FR-082）。沒有一種預設開啟，沒有一種需要操作者改變輸入方式。
- **FR-081** `skip` 規則在來源端評估：`command` 規則由 hook（app 寫出編譯後的 `~/.redlog/personal-skip.json`，0600，與 `command-class.json` 的 overlay 同一讀法）；`host` 規則由 mitmproxy addon 與接收端在 commit 前評估（內容不落盤）；`ai-path` 規則由 AI tailer 的 `excludedPaths`。每次略過用掉一個序號並計為 071 的有意遺失 `ignored-rule`。
- **FR-082** 「遵循 shell 歷史排除」是機器層布林 `personal.followShellHistory`，**預設關**（Q1）。開啟時：bash 的 `HISTCONTROL` 含 `ignorespace`／`ignoreboth` 時前導空白的行、`HISTIGNORE`；zsh 的 `HIST_IGNORE_SPACE`、`HISTORY_IGNORE`；PowerShell 不支援（PSReadLine 的 `AddToHistoryHandler` 是任意程式碼）。`ignoredups`、`HIST_IGNORE_DUPS`、`HistoryNoDuplicates` **永遠不被遵循**。略過計 `shell-history-rule`。
- **FR-083** 依規則略過的只有計數，出現在狀態讀數該來源的列（FR-018）。私人終端機不計數（計數本身會洩漏私人 pane 的活動量）。

#### J. Gate 與測試

- **FR-090** 單一出口 gate（`test/delivery/single-exit.test.ts`）：`src/**` 中寫出匯出檔、回應 API 讀取、交給擴充功能主機的模組，若讀取 `events`／`events_logged` 或 `http-bodies`，必須只經 `src/core/delivery/`；以 import 圖與呼叫點掃描，允許清單為空；另掃描作用於事件陣列的 `JSON.stringify(`。
  > **修訂（2026-12-03 深夜，S19）**：「允許清單為空」說的是出口：沒有一個出口可以不經 `deliver()`。plan「Gate 實作」另寫的允許清單（`src/core/delivery/**` 與 074 的讀取服務）說的是哪些模組可以讀證據表再交給出口；兩句不衝突，以這一句為準。操作者自己的畫面（FR-113 的 `operator`）與寫入路徑、完整性檢查也讀這些表，它們不是出口，在 T001 的分類表裡各有標示。
- **FR-091** 「沒有出口能帶出被扣下的列」property test：fast-check 產生事件（每個登記的種類、兩層、含 sidecar）、註記、規則、範圍、對應；對每個出口執行；斷言被扣下列的每個 ≥ 4 字元的字串葉都不出現在輸出位元組中（含附件），stub 數等於 `withheld.chained`。
- **FR-092** 遮蔽 property test：同上的產生器，在任意字串葉植入 denylist 值、loot 值、各結構規則的 secret；斷言每個出口的輸出不含它們，預覽計數等於實際替代數。
- **FR-093** 突變檢查：逐一把 `deliver` 換成「略過狀態判斷」「略過遮蔽」「略過推導列承接」「把 `ask` 當 `deliver`」「忽略排除」，FR-091／092 必須失敗。（修訂 S1）另加兩項，由 FR-112 的計數斷言殺死：「把 `ask` 計為 `out-of-scope`」「把 `ask` 計為 `operator-excluded`」。
- **FR-094** 雙 verifier 共用向量（`test/evidence-vectors.test.ts`）涵蓋 US5、US6 情境 2、US10。
- **FR-095** 決策表測試涵蓋 FR-004、FR-021、FR-022、FR-102 的每一格；問題組測試涵蓋 FR-025 的每一條鍵。
- **FR-096** 清除後掃描（US10）。
- **FR-097** 已刪除機制的 gate：`do_not_export`、`personalDomains`、`isPersonalDomain`、`sanitized_events`、`redactEventForExport`、`subtype: 'sanitized'` 的寫入、`/api/sanitize` 在 `src/**`、`tools/**`、`hooks/**` 中出現 0 次（`verify:specs` 的 forbidden alias 機制）。
- **FR-098**（修訂 S14；R28）排除規則不外洩的 gate（`test/delivery/rule-text-not-delivered.test.ts`）：建立三種排除規則（`host`、`command`、`path`，兩層各一），樣式與鹽都帶可辨識的記號；另寫一筆 `host` 選擇器的註記與一筆從篩選建立的「不交付」註記。對 FR-040 列出的每一個出口與每一種格式執行，斷言輸出的位元組（含 manifest、stub、`DeliveryRecord`、附件清單）不含任何樣式、主機、查詢字串或鹽。另斷言：用原文與鹽算得出鏈上的 `pattern_salted_sha256`；換一個鹽算不出來。
  > **修訂（2026-12-03 深夜，S18）**：這個 gate 保護的是**政策資料與由它產生的欄位**：`system:delivery_rule`、`system:delivery_mark`、`system:config_changed`、`DeliveryRecord`、manifest、stub、附件清單、`health()` 與診斷輸出。fixture 讓記號只出現在規則、選擇器與被扣下的列裡，所以對這份 fixture 掃整份輸出是成立的斷言。它**不是**「這個字串不會出現在任何交付內容」的保證：同一個字可以合法地出現在交付的列裡，或出現在 R30 之下照常交付的錄影裡。交付引擎不得把排除規則的樣式當成遮蔽的字串清單；另加一個案例釘住這一點：一列交付的列自己的文字含有某條規則的樣式字串、但不符合該規則，它照常交付，文字不變。

#### K. 名稱與位址（範圍分類的契約）

- **FR-100** 一個目標有兩面：**名稱**（DNS 名稱）與**位址**（IP）。每一種列各自的來源：
  | 列 | 名稱 | 位址 |
  |---|---|---|
  | 指令 | 參數中寫的字面值，若它是名稱 | 參數中寫的字面值，若它是位址 |
  | HTTP（代理擷取） | URL 主機／`Host` header／TLS SNI（三者不同時以 SNI 為準，並記錄不一致） | 連線的遠端位址（`server_conn.peername`），**只在代理直接連線時**；經上游代理或 SOCKS 樞紐時位址是那個代理的，記為未知 |
  | DNS（addon 的 DNS 模式） | `query_name` | `answers`（成為對應，FR-103） |
  | TCP（addon） | — | `_tcp_peer` |
  | 經樞紐的流量（解析在遠端） | 工具參數中的名稱 | 未知 |
  範圍項目同樣分為名稱型（網域、萬用字元）與位址型（IP、CIDR）。
- **FR-101** **比對規則**（取代 `classifyScope` 的單面比對；`classifyScope` 改為對兩面各分類一次）：
  1. 任一面明確排除，且另一面沒有明確在範圍內 → **範圍外**。
  2. 一面明確在範圍內、另一面明確排除 → **衝突 → 無法確認**（詢問，組鍵 `conflict:`）。
  3. 名稱在範圍內（不論位址）→ **範圍內**（名稱是操作者選擇的對象；CDN 或共用主機背後的位址服務他人不改變這點）。
  4. 位址在範圍內、名稱已知且不在範圍內也未排除 → **無法確認**（共用主機上的其他虛擬主機是典型的範圍陷阱；詢問，組鍵 `host:<名稱>`）。
  5. 位址在範圍內、名稱未知 → **範圍內**。
  6. 兩面都不在範圍內：只有當範圍中**有與該面同型的項目**時，那一面才能判「範圍外」；列只有位址而範圍只有名稱項目（或反之）時，先用對應（FR-103）換成另一面再比；沒有對應 → **無法確認**。
  7. 範圍沒有任何允許項目（`no-scope`）→ **無法確認**。
- **FR-102** 比對表（FR-101 的 7 條 × 名稱｛在內、排除、不在、未知｝× 位址｛同｝）在 plan D17 列出全部格；測試逐格斷言。
- **FR-103** **對應是有時間的紀錄事實**：`(名稱 → 位址, 觀察時間, 來源)`，來源為封閉清單：`observed-dns`（addon 的 `dns_response`）、`observed-http`（同一 HTTP 流的 SNI／Host 與 `server_conn.peername`，只在直接連線時）、`hosts-file`（FR-104）、`lookup`（FR-105）。分類一列時，用**早於該列時間、最接近的**對應；同一時間點 `observed-*` 與 `hosts-file` 優先於 `lookup`。用了對應的分類在閱讀器中標明「依 HH:MM 觀察到的對應」或「依 RedLog 查詢」（FR-016），從不靜默。TLS 憑證的 SAN 不是對應（共用憑證）。
- **FR-104** **hosts 檔**：在專案開著時讀 `/etc/hosts`（Windows 為 `%SystemRoot%\System32\drivers\etc\hosts`）一次並監看變更；只把**提到範圍項目的名稱或位址**的條目寫成上鏈的 `system:name_mapping{source:'hosts-file', name, addresses, at}`；其他條目不讀進來。它是操作者自己在本機宣告的對應，不產生任何網路流量。
- **FR-105** **RedLog 自己的查詢**（分析見 plan D18）：
  1. 只做**正向解析**，只對操作者**宣告在範圍內的名稱**（不含萬用字元的前綴部分；`*.x` 只查 `x`）；從不對觀察到的任意名稱、範圍外或排除的名稱查詢；從不做反向查詢。
  2. 時機：範圍項目加入時（開關開啟時）與操作者在範圍設定中按「重新解析」時；沒有週期查詢。
  3. 用系統解析器（`getaddrinfo`，與本機工具同一個 vantage，尊重 hosts 檔與 VPN 的分割 DNS），不指定外部解析器。
  4. 服從與出口檢查相同的離線開關：`network.offline` 為真時不查（`ip-signal-producer.ts:222` 的同一判斷）；分類退回觀察到的對應與詢問。
  5. 每次查詢寫一列上鏈的 `system:name_resolved{name, answers, resolver:'system', at, trigger:'scope-added'|'operator'}`，讓 RedLog 自己的流量可被解釋。
  6. 查詢得到的對應來源為 `lookup`；與觀察到的對應不一致時，觀察到的勝，閱讀器與目標頁顯示兩者。
  7. 機器層開關 `network.resolveScopeNames`；不在離線時的預設值為 Q5。
- **FR-106** 對應改變（重新解析、DHCP、輪替）只影響它之後的列；先前的列用它們當時最接近的對應。一列已交付後若因晚到的事實（例如延遲送達的 DNS 列）而分類改變，下一次匯出的對話框寫「分類改變 k」並逐組列出，manifest 記 `reclassified`；從不靜默重新分類已交付的列。
- **FR-107** 歸屬：本段的分類契約屬本規格（交付依賴它）；`classifyScope`、目標擷取、addon 與目標頁的改動以 tasks 列出（T060–T068），目標頁與交付讀同一個 `classifyTarget(name?, address?, at, scope, mappings)`。

#### L. 擷取、審閱、交付的不變條件（修訂 S1；R14、R15、R21）

用詞只對照這一次：DECISIONS §12 的「納入／排除／待確認」＝本規格的 `deliver`／`withhold`／`ask`。三種操作各自獨立、從不互相代替（R21）：**交付排除**（`withhold`；列仍在本機）、**遮蔽**（F 段；交出去的內容被替換）、**清除內容**（G 段；本機的內容消失、不可逆、上鏈）。交付排除不保護已寫入本機的敏感資料；只有事前暫停（Spec 071 FR-080–FR-084）或事後清除做得到。

- **FR-110**（I1 範圍不控制擷取）擷取路徑上沒有任何一處因範圍、排除規則或交付狀態而拒收、丟棄、截斷或改寫一列；唯一的「不收集」是暫停，屬 Spec 071。擷取路徑＝071 的單一入口；它落地前是 `src/core/ingest.ts`（到 commit 為止）、`src/core/db/event-write.ts`、`src/core/api-server.ts` 的 `POST /api/events` 與 `POST /api/marker`、`src/core/spool-drain.ts`、`src/core/spool-replay.ts`、`hooks/**`、各 AI tailer。Gate：`test/delivery/capture-ignores-scope.test.ts`，兩半：
  1. **名稱 ratchet**（形狀同 `test/extensions/coupling-baseline.test.ts`，以 `test/helpers/import-graph.ts` 讀 import）：上列每個 TS 檔從 `scope-evaluator`、`scope-sanitize`、`config`（`snapshotScope`、`readProjectScope`、`loadScopeFile`）、`alert/scope-signal`、`delivery/**` 直接綁定的名稱，必須等於基準；基準今天只有一項：`ingest.ts` 綁定 `scopeSignalFor`（`ingest.ts:25`），只在 insert 之後用來派送範圍訊號（`:328-331`），結果是**新增**一列 `scope_violation`，不影響本列是否落盤。新增的名稱與過時的基準都失敗。另以文字掃描上列檔案與 `hooks/**`：`personalDomains`、`excludeTargets`、`scope.targets`、`excludeRules` 出現 0 次。不用遞移閉包：`ingest.ts` 經 `db/event-queries.ts`（讀取輔助）遞移地走到 `scope-evaluator.ts`，閉包 gate 第一天就會因與擷取無關的理由變紅。
  2. **行為**：對每一個入口（API `POST /api/events`、`spool-replay` 重放一個交接檔、程序內 `ingest` 的 marker 與終端機列）× 每一種範圍關係（允許清單內、`!host` 明確排除、不在允許清單、`no-scope`），同一筆輸入只換目標：每一筆都落盤，且落盤的 `data` 除目標欄位外逐位元組相同（大輸出的截斷與 sidecar 也相同）。
  這條守的是今天已成立的行為：RED 以突變證明——在 `ingest` 的 commit 前加一條「範圍外即 return」，兩半都必須失敗。
- **FR-111**（I2 範圍不修改原始證據）改範圍（`configStore.patch`）、隨後的範圍重算、以及一次交付的計畫與執行，都不改寫任何既有列：之前存在的每一列的 `id`、`hash`、`prev_hash`、`data` 逐位元組不變；新增的只有 `system:config_changed`、`system:scope_recomputed` 與其推導列、`DeliveryRecord`（FR-113）。`derived.db` 的投影（074）可以改變，它不是證據。Gate：`test/delivery/scope-change-append-only.test.ts`；RED 以突變證明（讓重算以 UPDATE 改一列的 `data`：trigger 擋下之外，測試本身也必須失敗）。
- **FR-112**（I3 未知不是安全、也不是範圍外）每一處無法判定的位置都給 `ask`，並在交付時成為**自己的**理由 `unanswered`，從不併入 `deliver`、`out-of-scope` 或 `operator-excluded`（Q4 的「扣下」因此不是默默排除：它在匯出面、manifest、stub、verifier、API 的 `excluded` 都以 `unanswered` 單獨計數，且下一次可以回答）。無法判定的位置是封閉清單：(1) `no-scope`（FR-021、FR-101 第 7 條；修正 `scope-evaluator.ts:233-235,244` 把沒設範圍當範圍內）；(2) 沒有確定目標（FR-022）；(3) 只有一面且沒有對應（FR-101 第 6 條）；(4) 衝突（FR-101 第 2 條）；(5) 不理解的註記、選擇器或種類（Edge Cases）；(6) 推導列沒有來源且自己沒有確定目標；(7) 事件當時的範圍無法確認（FR-117 的 `unknown`，只在 `scopeBasis: at-event` 時進入交付）；(8)（修訂 S11）機器層排除規則與目前專案的範圍（或專案層交付規則）衝突（FR-004 (3b)，理由 `rule-scope-conflict`）。(1)–(7) 的 `ask` 理由是 `undetermined`。**不是**未知、而是規則的：標記與 `system:*` 交付（FR-021 末列）；位址在範圍內而名稱未知時依位址（FR-101 第 5 條）。Gate：決策表（FR-095）與 FR-091 的每個案例斷言 `DeliverySummary.withheld.unanswered` 等於 `deliveryOf` 給出 `ask` 的列數；FR-093 的兩個新突變必須被殺死。
- **FR-113**（I4 交付政策集中執行，並保留政策版本與結果）
  1. **出口清單**（`main@b2d56fb7`）。`deliver`（只經 `deliver()`）：匯出計畫的預覽與執行（`data:resolveExportPlan`、`data:executeExportPlan`，`src/main/ipc/data-export.ts:93,118`；格式 `json`、`ndjson`、`timeline`、`bundle`、`har`，`src/core/export-capabilities.ts:7`；076 FR-084 的 CSV）；API `GET /api/events`（`api-server.ts:418`）、`/api/events/search`（`:430`）、`/api/export/har`（`:476`）、`/api/http-body/:sha`（`:495`）、`/api/terminal/replay`（`:670`）、`/api/export/bundle`（`:756`）；CLI `cli/redlog-cli.js` 的 `search`（`:192`）、事件查詢（`:212`）、`replay`（`:275`）、`export bundle`（`:419`），全部經上列 API；076 的 `redlog last`／`redlog export`；暫緩的 L0 讀取、L2 面板資料、Exporter 批次（H 段、Phase 8）。`operator`（操作者自己的畫面與動作，FR-006；plan「18 條路徑」P16、P18）：`events:*`、`content:*` IPC，含 `content:copySaved`、`content:save`（`src/main/ipc/events.ts:101,107`）與活動紀錄的「複製 JSON」（`Timeline.tsx:1659-1670`）。`no-event-content`：`/api/events/count`、`/api/chain`、`/api/anchors*`、`/api/bookmarks`（操作者輸入的書籤表，不是事件）、`/api/status`、`/api/capture`、`/api/config`、`/api/scope`、`/api/operators`、`/api/clock`、`/api/recording`、`/api/whoami`、`/api/health`、設定檔匯出（`profile-export.ts`，只含範圍，DECISIONS §10）。`/api/sanitize` 刪除（Phase 4）。
  2. **Gate**：FR-090 的 `test/delivery/single-exit.test.ts` 另持一張表，列出 `api-server.ts` 的每一個 `route ===`／`route.match`、每一個回傳事件內容的 `ipcMain.handle` 頻道與 `redlog-cli` 的每一個子指令，各標 `deliver`、`operator` 或 `no-event-content:<理由>`；表外出現新的路由、頻道或子指令即失敗，標 `deliver` 的處理函式不經 `deliver()` 也失敗。
  3. **保留政策版本與結果**：每次交付產生 `DeliveryRecord{v:1, exportId, at, format, destination, basis:{chainHead:{id,hash}, scopeVersion:{id,scopeHash}|null, scopeBasis, policyVersion, rulesDigest, mappingsDigest, includeOutOfScope}, result:{delivered:{chained,logged}, withheld:{…四個理由，分 chained／logged}, redacted, unredactable, reclassified, selectedIdsSha256, stubIdsSha256, artifactSha256?}}`。產生檔案的交付（任何格式的計畫執行、`/api/export/*`、CLI 匯出、Exporter 批次）把它寫進**一列上鏈的** `system:export_sealed` 的 `delivery` 欄：bundle 用它既有的 seal 列（簽章、是 bundle 的最後一行）；其他格式在檔案寫完後寫一列同種類的 seal（帶 `artifactSha256`，不在檔案內）。串流式的讀取（API 讀取、L0）在回應的 `delivery` 欄帶同樣的 `basis` 與 `result`，不逐次上鏈（plan D24；擴充功能的讀取已有 076 的 `system:extension_read`）。每個檔案內的 `DeliverySummary`（FR-045）也帶 `basis`。`chainHead` 涵蓋計畫當時鏈上的一切人工決定（註記、回答、專案層規則的增刪、範圍版本、對應），所以「哪些人工決定」由 `chainHead` 之前的鏈回答；機器層的規則與遮蔽 denylist 只以摘要出現（它們不在專案裡），可說明是哪幾條、只能在持有它們的機器上重現。計畫指紋（FR-041）涵蓋 `basis`。Gate：`test/delivery/delivery-record.test.ts`——交付一次，之後再加註記與改範圍；以同一請求對截到 `chainHead` 的鏈重跑 `deliver`，`selectedIdsSha256`、`stubIdsSha256` 與各計數相同。
  > **修訂（2026-12-03 深夜，S19）**：三點沒有寫明，補上。(a) **seal 寫不進去時**（非 bundle 格式）：順序固定為「檔案寫到暫存位置並算出雜湊 → seal 上鏈 → 檔案移到目的地」。seal 寫入失敗 → 檔案不移到目的地，匯出回報失敗。不會出現「檔案交出去了、鏈上沒有紀錄」。移動失敗而 seal 已上鏈時，匯出回報失敗，那一列 seal 留著（鏈不可改）：它說的是「產生過這個雜湊的檔案」，不保證檔案在目的地。(b) **Phase 10 之前** `basis.scopeVersion` 是 `null`（範圍版本還不在鏈上）；Gate 的重跑測試把第一次交付所用的範圍快照原樣傳入，「改範圍」那一半等 T101、T103。(c) **`stubIdsSha256`** 是被扣下的 chained 列 id（依鏈上順序）的雜湊，Phase 3 之前 bundle 還沒有 stub 時也照這個定義算；stub 出現之後它就是 stub id 清單的雜湊，值不變。
  > **裁定 25（2026-12-04，Q22 (A)；修訂 S35）**：上文「其他格式在檔案寫完後寫一列同種類的 seal」由擁有者確認，限 app 的匯出。還沒有確認的兩件：bundle 既有的 seal 加 `delivery` 欄（兩個 verifier 的 `SEAL_DATA_KEYS` 要一起改）；`/api/export/*`、CLI 匯出、Exporter 批次寫 seal。
  > **裁定 26（2026-12-04，Q23 (A)；修訂 S36）**：上文「bundle 用它既有的 seal 列」帶 `delivery` 欄，由擁有者確認。兩個 verifier 的 `SEAL_DATA_KEYS` 在同一個修改裡加入它。`/api/export/*`、CLI 匯出、Exporter 批次仍待問。
  > **裁定 29（2026-12-04，Q26 (A)；修訂 S42）**：上文「產生檔案的交付」中的 `/api/export/*` 與 CLI 匯出由擁有者確認：`POST /api/export/bundle` 的 seal 帶 `delivery`，`GET /api/export/har` 每次回應寫一列 seal（`artifactSha256` 是回應本文的雜湊）；CLI 的 `export bundle` 經前者。Exporter 批次仍待 Phase 8。
  > **修訂（2026-12-04，S20；於 `main@12b856ae` 讀處理函式）**：(a) **第四個標籤 `capture`**。第 2 項的三個標籤沒有一個適用於寫入口：`POST /api/events`、只在測試開啟的 `/api/events/seed`、`/api/marker`、`/api/screenshot`、`/api/loot/scan`，CLI 的 `log`、`mark`、`loot`、`screenshot`。它們不讀出既有的事件內容，回應只帶這次請求產生的東西。標 `no-event-content` 不實；標 `deliver` 會把寫入口列進「必須經 `deliver()`」。這個標籤是協調者加的，不是裁定。(b) **`/api/scope` 不是 `no-event-content`**。它的回應帶 `violations`：每一筆不在範圍內的判定一筆 `{target, command, timestamp, distance}`（`ObservationLogRow`，`src/core/alert/surface.ts:203`；`command` 是動作文字的前 200 字，最多 500 筆，存在記憶體，不從兩張表讀）。那是交付預設扣下的那些列的主機與指令文字。gate 依程式把它標 `deliver`，列入「尚未經 `deliver()`」的清單（七條）。這是讀程式得到的，沒有實際呼叫這條路由。它該回什麼（經 `deliver()`、拿掉 `violations`、或維持現狀）待擁有者決定，2026-12-04 提問。**同日已裁定：拿掉 `violations`（裁定 19，修訂 S25）；這條路由回到 `no-event-content`，清單剩六條。**(c) **`POST /api/loot/scan` 會寫入**：`LootDetector.scan()` 有符合且有操作者身分時呼叫 `emit()` 記一列 loot（`src/core/loot-detector.ts:195`），所以是 `capture`。(d) 第 1 項沒列到的其餘路由：`POST /api/http-verify` 是 `no-event-content`（驗證回報交給 sink，不入庫）；`POST /api/sanitize` 的回應是事件 id、欄位名、段數與替換值的雜湊，標 `no-event-content`，Phase 4 刪。(e) CLI 的 `chain export-ots` 走 `requestRaw`，表一併檢查。(f) IPC 頻道（166 個 `ipcMain.handle`）在同日的下一個切片入表：`deliver` 2、`capture` 6、`operator` 36、`no-event-content` 122，細節在 tasks T021 的完成註記。第 2 項寫「每一個回傳事件內容的頻道」；表列的是全部頻道，不回傳內容的也要有理由。主行程推給視窗的訊息（`webContents.send`）不是 `ipcMain.handle`，不在這張表；它們會帶事件內容，接收者只有 app 自己的主視窗與 HUD 視窗，測試記下每個檔的位置數。
  > **修訂（2026-12-04，S28）**：S19 註記 (c) 的「依鏈上順序」改為「排序後」。`selectedIdsSha256` 與 `stubIdsSha256` 都對依 UTF-8 位元組升冪排序的 id 算，每個 id 後面一個 LF：各格式讀列的順序不同，照離開的順序算會讓同一次交付有兩個雜湊。這一項目前只做到組出 `basis` 與 `result`（沒有呼叫者，不寫任何列）；紀錄今天帶哪些欄位、`chainHead` 怎麼取、`basis` 不凍結的兩件事，見修訂 S28。
- **FR-114**（I5 完整性與交付範圍分離）專案的鏈從不因交付排除而改變（D1、FR-111），app 內驗證不受影響（FR-044）。交付的 bundle **兩者都做**：(a) 選取證明＝stub 讓每個鏈位置都在（FR-042）、seal 簽章承諾各理由的計數與 stub id 清單的雜湊、`DeliveryRecord.basis` 指名政策；收件者能驗證「交付的列是原列、位置連續、扣下了哪些位置與理由碼、依哪一版政策」，**不能**驗證每個理由是否正確（那需要被扣下的內容）；(b) 明確標示：任何列被扣下時 manifest 的 `evidence.selection` 為 `filtered`，兩個 verifier 在扣下摘要之後各印一行「這是經篩選的交付物，不是完整的原始鏈：M 個鏈位置中 N 個是扣下的佔位（政策 <policyVersion>，範圍版本 <id>）」；結束碼不變（FR-043）。`window` 本身已宣告是一段。沒有鏈的格式（JSON、NDJSON、CSV、HAR）不宣稱任何鏈，FR-045 的扣下計數即其標示；本條另要求它們**一律**帶 `DeliverySummary`（計數為 0 時也帶），並加 `selection` 同一欄，使「沒有摘要」不會被讀成「沒有篩選」。Gate：FR-094 的共用向量加 US5 情境 4；`test/delivery/no-withheld.property.test.ts` 的每個 adapter 斷言摘要存在。

#### M. 範圍的歷史與事件當時的授權（修訂 S2；R16）

本段屬本規格；Spec 073（設定檔與 `config-store` 的寫入）、074（查詢鍵與投影）引用它（各規格的指標）。不新增擷取來源，也不新增儲存：範圍版本由鏈上的列重放。

- **FR-115**（範圍版本）**有效範圍**＝`snapshotScope` 的結果（設定清單加 `scope.scopeFile` 的內容、排除清單，`src/core/config.ts:501-526`）。RedLog 每次觀察到有效範圍改變，就在一列上鏈的 `system:config_changed` 中寫鍵 `scope.effective: {from, to}`，兩邊各為 `{hash, targets, excludeTargets, scopeFile:{path, sha256, entries}|null}`（`hash` 為 `scopeHash`，`src/core/scope-recompute.ts:136`；清單不截斷，重放需要全部），另帶 `basis: 'saved' | 'observed'`：
  1. `saved`：app 內存檔改了有效範圍時，寫在 `logConfigDiff` 的同一列（`src/main/index.ts:708-724`）。
  2. `observed`：開專案時（含建立後的第一次開啟）、每次套用存檔之前、每次建立匯出計畫之前，比較磁碟上的有效範圍與鏈上最後一個 `scope.effective.to`；不同（或鏈上還沒有）就先寫一列 `basis: 'observed'`，`from` 為鏈上最後的值（或 `null`）。這補上三個今天不在鏈上的變更：建立專案時的範圍、在 app 外手改 `config.yaml`、`scopeFile` 的內容在磁碟上改變（前提更正「範圍在鏈上的現況」）。
  **範圍版本**＝`scope.effective.to` 生效中的那一列的 `id`；兩個版本是否相同以 `hash` 判斷。第一列之前沒有版本（`null`，即未知）。限制：在 app 外的變更以「RedLog 觀察到的時間」記錄，不是「被改的時間」；不加設定檔監看（plan D25）。
- **FR-116**（交付記下範圍版本）`DeliveryRecord.basis.scopeVersion` 是計畫凍結的範圍快照所屬的版本；建立計畫前的 FR-115 第 2 項檢查保證快照的 `hash` 等於鏈上某一列的 `to.hash`，不相等時計畫建立失敗（不可能交付一個鏈上沒有的範圍）。
  > **修訂（2026-12-25，協調者答覆 Q2、Q3）**：(a) **欄位形狀是 `{id, scopeHash}`。** `id` 是 `basis.chainedMaxRowId` 當下（含）最後一列帶 `scope.effective` 的 `system:config_changed` 的 id；`scopeHash` 是該範圍的雜湊（`scopeHash`，即該列的 `to.hash`），不是該列的鏈上 `hash`，命名上不和 `chainHead.hash` 混淆。兩個 verifier 只讀 `id`，不受影響。(b) **「鏈上某一列」指 `basis` 當下最後一個版本**，不是任何一個歷史版本：快照的雜湊等於較早某個版本、但不等於最後一個版本時，表示磁碟上的範圍在最後一個版本之後又變了，當成不在鏈上。(c) **產生檔案的交付拒絕 `null`**：計畫建立（`data:resolveExportPlan`，錯誤碼 `scope-not-on-chain`）、`GET /api/export/har`、`POST /api/export/bundle` 都先寫 FR-115 第 2 項的 `observed` 列，再查版本，查不到就失敗、不產生檔案。(d) **API 讀取只查、不寫**：不寫 `observed` 列；磁碟上的範圍不是鏈上最後一個版本時 `scopeVersion` 是 `null`，讀取照常回答（`docs/api-reference.md`）。
- **FR-117**（每列「當時是否在範圍內」）純函式 `scopeAtEvent(row) → 'yes' | 'no' | 'unknown'`（`src/core/delivery/scope-history.ts`）：以該列發生時間（071 的蓋章時間）當時生效的範圍版本、與早於該時間的對應（FR-103），經同一個 `classifyTarget` 分類。`unknown` 當：該時間之前沒有版本；或該列落在某版本與其後一列 `observed` 之間、而 `observed` 的 `from` 不等於該版本的 `to`（中間有不在鏈上的變更）且兩個版本對它的分類不同；或分類本身是 `ask`。它從不改變「現在的範圍關係」（FR-021），也從不寫進列（R16：重新判定，不重新定義）。操作者看得到：閱讀器第一行（FR-016）在它與現在的關係不同時多一個字「當時範圍外」或「當時無法確認」；查詢鍵 `scope-then:`（值 `yes`、`no`、`unknown`；074 的查詢語言）。
  > **修訂（2026-12-25，T102 實作；R34 之外的部分不是裁定）**：(a) **第一個版本之前**：見 R34。(b) **「其後一列 `observed` 的 `from` 不等於該版本的 `to`」的實際條件**：`observed` 列的 `from` 是鏈上最後的 `to`（FR-115 第 2 項），所以兩者永遠相等；但 `observed` 本身就表示中間有一次不在鏈上的變更（在 app 外改了 `config.yaml` 或範圍檔，時間不知道）。實作的條件是：下一個版本是 `observed`，或下一個版本的 `from` 的 `hash` 不等於這個版本的 `to.hash`（舊資料或競態下的 `saved`）。T100 的第 3、4 案即依此判定。兩端對該列分類相同時答案不變。(c) **對應（FR-103）還不在鏈上**（T060），所以版本只以它的清單分類，與現在的範圍關係相同。(d) **閱讀器的字只在「當時」與「現在」不同時出現**，兩者都以同一個 `classifyTarget` 對各自的清單判定：當時 `no` 而現在不是 `no` →「當時範圍外」；當時 `unknown`（不含 R34 的情況）而現在不是 `unknown` →「當時無法確認」；當時 `yes` 而現在不同時不加字（第一行的交付字已經說了現在的關係）。只在閱讀器顯示單一列時計算。實作在 `src/core/delivery/scope-history.ts`（純函式）與 `activitySelectionStatus`（`src/core/delivery/load.ts`）。(e) 查詢鍵 `scope-then:` 等 074 的查詢契約落地，這次不做（tasks T102）。
- **FR-118**（依當時的範圍交付，選用）`deliver` 的請求欄位 `scopeBasis: 'current' | 'at-event'`，預設 `current`（R16：一般交付以目前的範圍重新評估）。`at-event` 時 FR-021 的範圍關係改用 FR-117：`yes` → `in-scope`、`no` → `out-of-scope`、`unknown` → `ask`；記入 `DeliveryRecord.basis.scopeBasis`。API 與 CLI 的參數；**不出現在匯出面**（Q8 已裁定 (A)，R26）。閱讀器照 FR-117 顯示當時的關係，每次交付照 FR-116 記下範圍版本。
  > **修訂（2026-12-25，T103 實作；不是裁定）**：(a) **參數**：`GET /api/export/har` 的查詢參數與 `POST /api/export/bundle` 的 JSON 欄位都叫 `scope_basis`（API 既有的命名，如 `target_id`），值 `current`（預設）或 `at-event`，其他值 `400`；CLI 為 `redlog-cli export bundle --scope-basis at-event`。API 讀取（`/api/events` 等）不接這個參數，永遠是 `current`。(b) **紀錄**：`DeliveryRecord.basis.scopeBasis` 從這次起每筆都有（含 app 的匯出，永遠 `current`）；之前的紀錄沒有這個欄位，即為 `current`。兩個 verifier 不讀它。(c) **`at-event` 改的是範圍關係本身**：`deliver` 讀的關係換成 FR-117 的答案，所以排除規則與範圍的衝突（R25）、DNS 與樞紐建立列的待確認（R23）、「本次包含範圍外」都對著當時的範圍判定。每個版本的關係照現在的做法算（含 HTTP 往返的對端配對 `resolveRecordedTargets`），每個版本算一次。(d) **版本以交付的 `basis` 為界**：只重放 `basis.chainedMaxRowId` 之前（含）的版本。(e) `unknown` 的列以 `unconfirmed`（`why: 'scope-then-unknown'`）進入 `ask`，交付時是 `unanswered`；第一個版本之前的列同此（R34）。
- **FR-119**（四個問題各自可答）當時做了什麼 → 列本身（不變，FR-111）；事件發生時的範圍 → FR-117；現在的範圍 → FR-021；某次交付用了哪個範圍版本與哪些人工決定 → 該次的 `DeliveryRecord`（`basis.scopeVersion`、`basis.chainHead` 之前的註記、回答與規則）。Gate：`test/delivery/scope-history.test.ts`，以擁有者的例子為主案例：14:00 掃描 `10.0.0.5`、14:30 把 `10.0.0.0/24` 加入範圍 → 現在的關係 `deliver`／`in-scope`；`scopeAtEvent` 為 `no`；`scopeBasis: at-event` 時 `withhold`／`out-of-scope`；`DeliveryRecord.basis.scopeVersion` 是 14:30 那一列。另三案：建立時帶範圍、從未改過 → 第一次開啟寫 `observed`，之後的列 `yes`；關著時手改 `config.yaml` 再開 → `observed` 一列，落差期間分類不同的列 `unknown`；只改 `scopeFile` 的內容 → 同上。

### Key Entities

- **交付狀態**：`deliver`／`withhold`／`ask`＋理由（FR-001）。
- **交付註記**：`system:delivery_mark`（FR-002）。
- **選擇器**：FR-003。
- **排除規則**：`withhold`；專案層（預設，`delivery.rules[]`）或機器層（明確選擇，`delivery.excludeRules[]`）（FR-013、FR-020、FR-023；修訂 S4、S6、S10）。
- **規則與範圍衝突**：`ask`／`rule-scope-conflict`（FR-004 (3b)）。
- **交付規則**：專案層，`deliver`（FR-023）。
- **確定的目標**：FR-022。
- **範圍關係**：FR-021、FR-101。
- **對應**：`system:name_mapping`、`system:name_resolved`、`dns_response`（FR-103–105）。
- **問題組**：FR-025。
- **交付點**：`src/core/delivery/` 的 `deliver`（FR-040）。
- **Stub**：FR-042。
- **遮蔽政策**：FR-050。
- **清除紀錄**：`system:content_cleared`（FR-063）。
- **交付紀錄**：`DeliveryRecord`，在 `system:export_sealed` 的 `delivery` 欄或讀取回應中（FR-113）。
- **範圍版本**：`system:config_changed` 的 `scope.effective`，以列 `id` 識別（FR-115）。
- **事件當時的範圍關係**：`scopeAtEvent`（FR-117）。

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** 單一出口 gate 0 違規；FR-091 在每個出口、10,000 個產生案例下 0 次帶出被扣下的內容；FR-093 的突變全部被殺死。
- **SC-002** FR-092 在每個出口 0 次帶出植入的 secret；報告 11 的 I1–I12 各有一個測試且全綠。
- **SC-003** 問題數：在 `test/fixtures/delivery/` 的 2,000 列標註樣本（plan D15）上，第一次匯出需要的回答 ≤ 30；加 500 列後第二次 ≤ 10；依組回答後與標註不一致的列 ≤ 1%（20 列）。`scripts/measure-delivery-questions.mjs` 印出三個數字，CI 以 gate 執行。
  > **裁定 27（2026-12-04，Q24；修訂 S40）**：第一次匯出的門檻 30 不計每一列都是 `dns` 列的組（R23：範圍外的 DNS 列依主機分組詢問，代價由擁有者接受），那些組的數目另外印出。第二次的門檻不變。分錯的門檻 20 不變。2026-12-08 T104 完成後，`test/delivery/question-measure.test.ts` 直接斷言此門檻。CI 的 gate 是單元測試裡的這個測試，它每次都把三個數字印進紀錄；腳本不在 CI 跑，是給人看數字、量自己的樣本用的。
- **SC-004** 扣下 40 列的 bundle 在兩個 verifier 上結束碼 0 並印出正確的理由數；FR-094 的每個竄改案例得到規定的結束碼。
- **SC-005** 預覽與位元組一致：e2e 匯出後對話框的每個數字等於 manifest 中對應的值。
- **SC-006** 清除後掃描：標記字串在臨時 home 中出現 0 次。
- **SC-007** 從決定「這列不交付」到完成：1 次選取＋1 個鍵；撤回同樣 2 步；不需要任何終端機指令。
- **SC-008** 沒有新增頁面、路由、對話框或設定頁；匯出面的主動作仍只有一個（快照測試）；新增介面字串每個語系 ≤ 24 個 key；`test/ui-copy.test.ts` 通過；固定篩選列快照不變。
- **SC-009** 076 的 `command`／`content` 層級在 FR-074 的三個條件之前無法啟用。
- **SC-010** `network.offline` 為真時，RedLog 為範圍分類發出的 DNS 查詢為 0（以注入的解析器計數）；為假且開關開啟時，每次查詢恰好一列 `system:name_resolved`。
- **SC-011**（修訂 S1）不變條件的 gate 全綠且各以突變證明能失敗：FR-110 的兩半、FR-111、FR-112 的計數斷言與兩個突變、FR-113 的出口表（表外 0 條）與重跑相等、FR-114 的共用向量。
- **SC-012**（修訂 S2）擁有者的 14:00／14:30 例子與 FR-119 的另三案在 `test/delivery/scope-history.test.ts` 中逐案通過；`main` 上任何專案的鏈中，第一列 `scope.effective` 出現在第一次開啟之內。

## Assumptions

- 威脅模型沿用 071 與 076：同使用者的程序不在防護範圍內；交付邊界防的是「接收者拿到不該拿的」。
- **AI tailer 寫入前的破壞性遮罩（P4）本規格不改**；那是寫入路徑與證據語意的變更，需另行裁定。交付引擎照常重掃 AI 的已遮蔽文字。
- **寫入時的內容部分承諾**（敏感欄位外移、列上只留 `{sha256,size}`，使遮蔽後仍可完整驗證；報告 11 G.ii）屬 071 的列格式，本規格不定。
- 交付註記、規則變更、對應紀錄由主行程的寫入者經 071 的單一入口寫入；操作者憑證需要能力 `append(delivery_mark)`；`agent-tools`、`plugin:*`、`remote:*`、hook 的憑證沒有它。
- mitmproxy 在直接連線時 `server_conn.peername` 可取得（`_tcp_peer` 已用它；HTTP 流是否同樣可靠：UNCONFIRMED，tasks T062 確認）。
- `getaddrinfo` 不告訴呼叫者實際用了哪個解析器；紀錄寫 `resolver:'system'`，不宣稱更多。
- 截圖依視窗排除、addon 端 host 丟棄的實機效果需要實機驗證。
- `shortcuts.ts` 尚未查證 `p` 是否已被佔用（plan UNCONFIRMED）。

## 不在範圍

- 報告產生、發現管理（產品不做）；收回已交付的資料；多人或中央架構；靜態加密。
- AI 寫入前遮蔽的取消；寫入時的內容部分承諾（Assumptions）。
- 截圖依視窗排除、剪貼簿自動清除、HUD 的內容保護、air-gap 即時生效、刪除專案的殘留清理（報告 11 G.vi、F）。
- 在私人終端機中補錄指令（plan D12）。（**Superseded（2026-11-13，修訂 S3）**：私人終端機取消，本項不再適用。）
- 反向查詢、為觀察到的任意名稱查詢（FR-105）。

## 與既有文件、程式註解、已驗證規格與兄弟規格的矛盾

| 位置 | 現在的說法 | 本規格 | 處置 |
|---|---|---|---|
| `redact-export.ts:6-11`、`TimelineEventInspector.tsx:483-484`、`Timeline.tsx:1661-1666`（報告 11 摘要 1） | 「單一出口」「layer 4 遮蔽一切離開的」 | 今天不成立；FR-040／050 才成立 | 註解隨模組刪除 |
| 根因審查 §4「Bundle 版本：較早版本照舊驗證」 | verifier 讀舊版 | R8：只有一個版本 | 記錄即可 |
| 根因審查 §4 晚間「標為私人（收合、不索引、不匯出）」 | 不索引 | 讀取時排除；token 只由清除內容移除（FR-007） | Q2 |
| 同上與本規格原 FR-007、FR-015、FR-017（修訂 S5） | 私人列不出現在搜尋、在活動紀錄收合、目標頁不計 | R20：被排除的列照常可搜尋、檢視與追溯，只多一個「不交付」標示 | 本規格內已標 Superseded |
| 報告 11「擷取邊界」§3 與問題 4（四值相關性 overlay、`privacy:mark`、匯出預設「已確認＋綁定來源的未知」） | 推測的相關性 | R7：範圍決定；分組詢問；`system:delivery_mark` | 記錄即可 |
| `classifyScope`（`scope-evaluator.ts:229-259`） | 單面比對；`no-scope` 的 distance 為 `in_scope` | FR-101：兩面、`no-scope` 為無法確認 | tasks T060 |
| `target-extractor.ts:31,57-59` | `ssh -J` 取跳板；樞紐指令取樞紐主機 | FR-022：最終目的地；樞紐不是被包裝工具的目標 | tasks T061 |
| DECISIONS §5 #1「提供把這個 shell 設為私人的指令」；071 A6、FR-086、FR-087；073 B4；076 決定 11、US5、FR-043、FR-044、FR-050 | `redlog private` 終端機指令 | R11：只在 app 的綁定控制項（FR-014） | 由協調者修改（報告列出） |
| 同上（修訂 S3）；073 FR-041 的停止原因 `private`；075 每個 shell 一列的綁定控制項；076 E8、決定 11、US5 情境 2–3、FR-044；071 FR-087 | 私人終端機（指令或綁定控制項的「私人」值） | R18：私人終端機整個取消；不想被記錄用暫停（071 FR-080–FR-084） | 各規格已加 2026-11-13 指標 |
| DECISIONS §8 第 6 項（「不記錄」暫緩）；071 FR-050 的 `ignored-rule`、`shell-history-rule`（本規格原本要求加入） | 暫緩，重新排入時再做 | 修訂 S6：取消（擁有者確認） | 071 指標已加；不新增這兩個原因 |
| Spec 071 FR-130–134（遠端 hook） | 沒有限制安裝主機 | R12：只裝在操作者自己的主機 | 由協調者修改（報告列出） |
| Spec 072 FR-008 | 索引不依種類過濾 | 不衝突：排除在讀取時 | 記錄即可 |
| Spec 073 FR-01B `personalTraffic`；US4 情境 3 | 機器層的個人流量清單，匯出時排除 | `delivery.excludeRules[]`（`host`；修訂 S4，原為 `personal.rules[]`；修訂 S10：兩層，預設專案層 `delivery.rules[]`） | 073 需改寫（報告列出） |
| Spec 074 FR-032（`sanitized_events`、`do_not_export`）、FR-065 的「不匯出標記」topic | 兩表存在 | 刪除；topic 為 `delivery` | 指標已加 |
| Spec 076 FR-072（「不得匯出或私人」「個人流量規則」）、US9 情境 2 | 舊機制名 | 「交付狀態為 `deliver` 的列」（FR-070） | 指標已加 |
| Spec 076 FR-084 對齊列 | 沒有摘要列 | FR-045 的最後一列 | 076 契約 §7 需加 |
| Spec 071 FR-050 的有意遺失原因、FR-070 的能力表 | 沒有 `ignored-rule`、`shell-history-rule`、`append(delivery_mark)` | 需要 | 指標已加 |
| Spec 071 FR-091、075 FR-059 | span 是遮蔽依據 | span 仍可寫，交付不讀 | 記錄即可 |
| `docs/redaction-design.md` 四層模型 | layer 4 = sanitize | 交付點取代 | tasks |
| （修訂 S19）Spec 021（已驗證）FR-001、FR-004：各檢視預設隱藏目標在 `scope.personalDomains` 的列，可切換顯示；2026-11-15 還調整過它（DECISIONS 2026-11-15，`hidePersonal` 不再排除 AI 原始紀錄） | 個人網域清單除了交付，也是檢視的顯示篩選 | R19 取消「個人／私人」分類；tasks T020 寫「刪除 `scope.personalDomains` 設定鍵與其讀者」，讀者包含這個篩選（時間軸、搜尋、HTTP 歷史、活動結果等與設定頁）。R19 與 R20 的情境是交付與標記，沒有問過檢視上的這個篩選 | **待擁有者**：T020 之前單獨問。問之前 T020 只刪交付這一半的讀者 |

## 開放問題（需要擁有者）

| # | 問題 | 建議 |
|---|---|---|
| Q1 | 「遵循 shell 歷史排除」預設開或關？ | **關**。Ubuntu 等預設 `HISTCONTROL=ignoreboth`，從筆記貼上的指令常帶前導空白；預設開會讓攻擊指令無聲地不被記錄，違反 R2。開啟是機器層一個開關 **已裁定（2026-11-13，DECISIONS §9）**：不適用：「不記錄」已暫緩（DECISIONS §8 第 6 項），重新排入時再答 **2026-11-13 深夜（修訂 S6）**：不再適用：遵循 shell 歷史排除隨「不記錄」一併取消（擁有者確認） |
| Q2 | 「不索引」：私人列要不要從全文索引實際移除？ | 不移除；讀取時排除（FR-007），實際移除只由清除內容。撤回時不需重建索引；「不被搜到」已達成；磁碟上不留內容是 R4 的工作 **已裁定（2026-11-13，DECISIONS §9）**：不移除，讀取時排除 **2026-11-13 深夜（修訂 S5，R20）**：答覆的「讀取時排除」被取代——被排除的列照常出現在搜尋中；「不從索引移除」不變 |
| Q3 | 沒有目標的本機指令（`target_via: none`）不算確定的目標（FR-022），所以一律詢問。接受嗎？（問題文字於 2026-11-15 依 DECISIONS §7 改寫：原問的是 `terminal-last`，該值已不存在；答覆不變） | 接受。這是「只允許確定的承接」的直接結果；代價由分組（SC-003）吸收；O18 落地後自動改善 **已裁定（2026-11-13，DECISIONS §9）**：接受 |
| Q4 | 未回答就匯出時，待確認的列扣下還是交付？ | 扣下（stub `unanswered`），對話框寫數字，從不擋匯出。交付出去的無法收回，扣下的下一次可以補交 **已裁定（2026-11-13，DECISIONS §9）**：扣下 |
| Q5 | 不在離線時，RedLog 查詢範圍內名稱（FR-105）預設開或關？ | **關**；範圍設定中一個「解析範圍內的名稱」動作，按一次查一次。理由見 plan D18：加入範圍項目的時刻常早於 VPN 或樞紐就緒，系統解析器會把客戶的名稱（含內部名稱）送到當時的 ISP、公司或公用解析器；被動的對應（代理、DNS 模式、hosts 檔）在大多數行動中已足夠，不足時操作者明確按一次，且每次都上鏈 **已裁定（2026-11-13，DECISIONS §9）**：關 |
| Q6（2026-11-13 新增） | 擁有者的例子把「範圍外但相關的 DNS 查詢」列為**待確認**，R17 也把「建立代理連線」列為可能的證據；本規格的規則對兩者都給 `withhold`／`out-of-scope`（E4、E9：DNS 的查詢名稱、樞紐指令的樞紐主機都是確定的目標，FR-022、FR-101；R9 範圍外預設扣下）。哪一個為準？ (A) 維持本規格：確定的範圍外目標一律扣下；操作者以「這次包含」或「交付」註記改變。 (B) 依擁有者的表：`dns` 種類（`dns_query`、`dns_response`）與 FR-022 第 4 項的樞紐建立指令，目標判為範圍外時改為 `ask`，以 `host:` 分組；掃描、HTTP 等其他種類維持 R9 | **(B)**。這兩類列的目標是基礎設施（名稱查詢、操作者自己的跳板），不是被操作的對象，所以「範圍外」說的不是「與這次任務無關」（R17）；改為待確認後每個網域或跳板只問一次，並可「以後一律」；R9 的主要對象（對範圍外主機的掃描與請求）不受影響。代價是 SC-003 的問題數，以同一份 fixture 量測。答覆前 FR-021 依 (A) 撰寫 **已裁定（2026-11-13 深夜，擁有者）**：**(B)**，與建議相同：`dns` 種類與樞紐建立指令目標判為範圍外時待確認、依主機分組；掃描、HTTP 等其餘範圍外的列仍預設不交付；擁有者接受組變多的代價（R23；FR-021、FR-022、FR-025 已改寫） |
| Q7（2026-11-13 新增） | 「以後一律不交付」產生的排除規則（FR-020）在哪一層？原本放在機器層的理由是「私人是對自己的」（plan D5），這個分類已由 R19 取消。 (A) 維持機器層（`machine.yaml`，所有專案生效）。 (B) 改為專案層，與交付規則同一張表 `delivery.rules[]`（`action: deliver | withhold`），只在該專案生效 | **(B)**。沒有「私人」這個前提後，機器層規則沒有依據說它對每個客戶都成立；它反而會越過另一個專案的範圍：在 A 專案對另一個客戶的主機答「以後一律不交付」，到了那個客戶自己的 B 專案，同一條規則讓範圍內的列被扣下（規則優先於範圍，FR-004）。代價是同一個習慣性的排除（例如自己的銀行網站）在每個專案要答一次。答覆前 FR-020 依 (A) 撰寫 **已裁定（2026-11-13 深夜，擁有者）**：**兩者皆非，擁有者提出第三種**：兩層都可設，預設這個專案；套用到這台機器的所有專案由操作者明確選擇（R24；FR-013、FR-020、FR-023）。另裁定機器層規則遇到範圍內的列為待確認（R25；FR-004 (3b)） |
| Q8（2026-11-13 新增） | 「依事件當時的範圍交付」（FR-118 `scopeBasis: at-event`）要不要出現在匯出面？ (A) 只是 API 與 CLI 的參數，匯出面不變。 (B) 匯出面包含區段多一個選擇「依事件當時的範圍」 | **(A)**。擁有者要求的是「涉及授權合規時要能查」：閱讀器與查詢鍵 `scope-then:`（FR-117）已讓操作者查得到，每次交付記下用了哪個範圍版本（FR-116）；匯出面多一個選擇違反一頁一個主動作與「不加說明文字」的形狀（R6、R13）。有人真的需要依當時的範圍交付一份檔案時再加 **已裁定（2026-11-13 深夜，擁有者）**：**(A)**，與建議相同（R26；FR-118） |
| Q9（2026-12-03 新增） | 專案層排除規則的原文要不要寫上鏈？FR-024 今天的條文：機器層只寫雜湊，專案層寫 `pattern`；`system:delivery_rule` 一律交付（Edge Cases）。R24 之後排除規則預設在專案層，所以預設情況下規則的原文會隨 bundle 交出去：`*.mybank.example`，或 R27 之後的 `/home/op/personal-project`（含帳號名與資料夾名）。只寫雜湊的保護是在排除規則只有機器層時設計的（plan D6），S10 改預設層級時沒有重看這一點。 (A) 維持：專案層寫原文。 (B) 排除規則（`action: withhold`）不論層級，鏈上只寫 `pattern_sha256`；原文只在 `config.yaml`／`machine.yaml`。交付規則（`action: deliver`）照舊寫原文 | **(B)**。排除規則指到的正是操作者不想交出去的東西，它的名字也不該交出去；驗證者仍能從雜湊確認規則沒有被換過。交付規則說的是交了什麼，原文留著。**2026-12-03 補充（第二十四份外部文件指出，協調者核對成立；[DECISIONS §8](../../docs/records/2026-12-03/DECISIONS.md)）**：`pattern_sha256` 是不加鹽的 SHA-256（FR-024；FR-003 的 `host` 選擇器同樣是 `sha256(正規化主機)`）。排除規則的樣式多半猜得到（銀行的網域、`/home/<帳號>/<資料夾>`），拿到 bundle 的人可以拿一份清單逐一雜湊來對。所以 (B) 擋得住順手看到，擋不住有心去猜；機器層今天的條文也是這樣。選 (B) 時還要再選一種：(B1) 照寫 `sha256(pattern)`，接受這個限度；(B2) 每條規則一個隨機的鹽，與規則一起存在 `config.yaml`／`machine.yaml`、不交付，鏈上寫 `sha256(鹽‖pattern)`：拿到 bundle 的人對不出原文，操作者日後仍能出示鹽與原文證明規則沒有被換過；(B3) 鏈上不寫樣式的任何形式，只留 `rule_id`、`match_kind`、`action`、`since`。協調者的建議是 **(B2)**：保住「沒有被換過」這個性質，只多一個欄位，沒有另一把要保管的金鑰。FR-003 的 `host` 選擇器要不要比照，同一題一起答 **已裁定（2026-12-03 晚，擁有者）**：**(B2)**，與建議相同；`host` 選擇器比照，其他會交付的欄位也不得帶出原文（R28；FR-003、FR-024、FR-098） |
| Q10（2026-12-03 新增） | 建立排除規則時，本專案裡既有的、符合該規則的列怎麼處理？今天的條文：規則只影響 `created_at ≥ since` 的列（FR-020）；問題組的回答另寫一列註記，涵蓋該組現有的列（FR-026）；從右鍵建立時只有被選取的列有註記。2026-12-03 第二十三份外部文件提議在建立規則時加一個勾選「同時排除目前專案中既有的符合紀錄」。 (A) 不變：未標的舊列是 `ask`，未回答就匯出時扣下（Q4），不會交出去；代價是待確認區段多幾組。 (B) 加那個勾選。 (C) 不加勾選：從列建立規則時，同一個動作另寫一列批次註記，涵蓋本專案既有的符合列，可撤回；機器層規則也只對目前專案這樣做 | **(C)**。與 FR-026 一致：回答涵蓋現有的，規則涵蓋以後的。對 `path` 規則差別最大：資料夾裡的舊列散在許多 `cmd:` 組、與工作的列混在一起，沒有一個組的回答能涵蓋它們。不多一個控制項 **已裁定（2026-12-03 晚，擁有者）**：**(C)**，與建議相同；其他專案的舊列不動（R29；FR-020） |
| Q11（2026-12-03 新增） | FR-046 寫「cast 分段只要涵蓋**任何被扣下的列**就整檔不附」。哪幾種扣下的理由算？FR-001 的理由有四種：`operator-excluded`（單筆的「不交付」、問題組的回答、任一層的排除規則）、`out-of-scope`、`unanswered`、`cleared`。今天已經先做的部分（規格 040 FR-006）只算「不匯出」標記：擁有者 2026-12-03 裁定個人網域的列不讓錄影被扣下（[DECISIONS §7](../../docs/records/2026-12-03/DECISIONS.md) 裁定 8），情境是預設專案裡透過 tunnel 打 `127.0.0.1` 的指令。個人網域清單在本規格刪除，同一種指令到時候改依範圍判定：`127.0.0.1` 不在範圍內時是 `out-of-scope`，判不出來時是 `unanswered`（協調者依 FR-004 的推論，沒有實作可量）。照 FR-046 的字面，沒有目標的本機指令是 `ask`（Q3），未回答就匯出時扣下（Q4）：一份錄影裡只要有一筆操作者沒有回答的 `ls`，整份就不附。 (A) 照字面：四種都算。 (B) 只算 `operator-excluded`：操作者明確說過不交付的才讓錄影整份不附；`out-of-scope` 與 `unanswered` 的列不交付，它所在的錄影照常交付，那些指令的文字仍在錄影裡（裁定 8 接受過的同一個代價）。`cleared` 不必算：清除時 cast 分段已經從磁碟刪掉（FR-061）。 (C) `operator-excluded` 與 `out-of-scope` 算，`unanswered` 不算 | **(B)**。與裁定 8 一致。第二十四份外部文件要求的是排除規則與手動標記對附件的效果相同，否則操作者以為規則保護了內容、內容卻從錄影出去；(A)、(B)、(C) 都滿足這一點，因為規則扣下的列理由就是 `operator-excluded`（FR-001）。(A) 與 (C) 會讓多數錄影在操作者什麼都沒標的情況下不附 **已裁定（2026-12-03 晚，擁有者）**：**(B)**，與建議相同；附上的錄影不得被描述成依範圍篩選過（R30；FR-046） |
| Q12（2026-12-03 晚新增） | 一次 HTTP 往返是好幾列（請求、回應、串流片段、WebSocket 訊息），同一個 `flow_id`；時間軸上各自可選。操作者只對其中一列按「不交付」時，其餘的列怎麼辦？今天的標記逐列：只標請求時，HAR 仍有這次往返的一筆項目，回應的狀態碼與 body 都在（DECISIONS 2026-12-03 §8 的量測）；回應列與每一則 `ws_message` 自己也帶網址與主機（`hooks/mitmproxy-addon.py`）。 (A) 整次往返一起扣下。 (B) 維持逐列。WebSocket 另問：只標一則訊息時，(A1) 整條連線；(A2) 只那一則，標請求或回應時才扣整條連線 | **(A)、(A1)**。另一列帶著同樣的網址、標頭或內容，逐列扣下擋不住它。規則只有一條：同一筆操作一起扣。代價是一個標記可能扣下一條連線的幾千則訊息 **已裁定（2026-12-03 晚，擁有者）**：**(A)**「HTTP 請求與回應一起排除」，WebSocket **(A1)**「整條連線」（R31；FR-008） |
| Q13（2026-12-03 晚新增） | AI 的一次工具呼叫是兩列（`tool_call`、`tool_result`，有時多一列 `tool_interrupted`），同一個 `tool_use_id`；時間軸上各自可選，標記逐列（讀程式得到，沒有量）。只標其中一列時，另一列怎麼辦？ (A) 一起扣下，配對含來源與工作階段。 (B) 維持逐列。 (C) 扣下整個 AI 工作階段 | **(A)**。`tool_use_id` 只在一個工作階段內唯一，所以鍵要含工作階段；(C) 把不同的操作綁在一起，一個標記拿掉整段工作 **已裁定（2026-12-03 晚，擁有者）**：**(A)**，不擴大到整個 AI 工作階段（R32；FR-008） |
| Q14（2026-12-04 新增，Phase 1） | 每一次「不納入交付」與每一次撤回，要不要各寫成一列永久上鏈、並隨 bundle 交付的 `system:delivery_mark`？FR-002 與 Edge Cases 已經這樣寫；這裡問的是確認：它在雜湊鏈裡加一種新的列，寫入之後不能拿掉，而今天的「不匯出」標記在側表（`do_not_export`），不上鏈、不交付。 (A) 上鏈並交付，照 FR-002。 (B) 留在側表，不上鏈 | **(A)**。交付出去的 bundle 自己說得出哪些列被操作者扣下、什麼時候撤回；註記不複製被扣下的內容，`withhold` 的註記不帶查詢字串（S14）。(B) 的代價：FR-027（回答在鏈上，下一次只問新的列）、`export_sealed` 可查的歷史都要另找地方放。擋住 T010、註記的讀取與 T005 **已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同。這一題問的是 `system:delivery_mark`；T010 同一行列的 `system:delivery_rule` 不在這一題裡，沒有隨這個裁定寫入（[DECISIONS §1](../../docs/records/2026-12-04/DECISIONS.md) 裁定 17） |
| Q15（2026-12-04 新增，S20） | `GET /api/scope` 的回應帶範圍外判定的主機與指令文字（S20 第 2 項）。它不經 `deliver()`，所以一列的交付狀態不影響它回傳什麼。 (A) 只回傳數量，不回傳主機與指令文字。 (B) 改經 `deliver()`，內容依交付狀態出現。 (C) 維持現狀 | **(A)**。讀處理函式得到的，沒有執行。`scope:getObservations`（IPC）與這一題一起看。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同。回應拿掉 `violations`，留 `targets` 與 `violationCount`；`targets` 留著與 IPC 不動是協調者的讀法（DECISIONS §3 裁定 19；修訂 S25） |
| Q16（2026-12-04 新增，T004 的量測） | 互動工作階段（`ssh host` 之後的整段輸出）的輸出列今天沒有目標（`target_via: none`），所以每一列都是待確認。FR-022 第 3 項要它們承接那條指令的目標，排在 Phase 5（T061）。要不要提前到 Phase 1？ (A) 提前。 (B) 照原順序 | **(A)**。不提前的話，Phase 1 到 Phase 5 之間，每一段 `ssh` 工作階段在匯出時都要回答一次。提前會改變新寫入的列存下的欄位值（`target_via`、`target_id`），既有的列不動。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同。裁定只說「提前」；涵蓋的是承接目標這一件事，跳板、樞紐與 `target_basis: session-command` 的標示仍在 T061，這是協調者的讀法（DECISIONS §4 裁定 20；修訂 S27） |
| Q17（2026-12-04 新增，切片 3c） | 範圍重算寫的摘要列 `system:scope_recomputed` 帶兩個欄位 `newly_flagged_targets`、`cleared_targets`（各至多 10 個主機名稱）：被觀察到、但沒有宣告在範圍裡的主機。這一列是 `system:*`，照 FR-021 一律交付。 (A) 停止寫入這兩個欄位，只留數量。 (B) 維持現狀。 (C) 交付時扣下這一列 | **(A)**。`src/`、`cli/` 沒有任何程式按名稱讀這兩個欄位（grep）；介面只讀數量。改動是 `scope-recompute-run.ts` 的兩行與一個測試 fixture；改變之後寫入的列，既有的列不動。「先記錄、後宣告範圍會讓主機被標出來」這一步是讀程式得到的，沒有執行。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同。裁定涵蓋摘要列的這兩個欄位；摘要列照舊一律交付。同一次重算寫的 `scope_violation`、`scope_cleared` 列各自寫出主機，沒有問，這是協調者的讀法（DECISIONS §5 裁定 21；修訂 S30）。**這一列的前提寫得太寬**：寫進去的不是每一個沒有宣告在範圍裡的主機，只有距離落在 alert floor 的（預設：宣告排除、鄰近網段、鄰近網域）；與範圍無關的主機不寫（`scope-recompute.ts` 的 `reportable`、`alert/policies.ts` 的 `DEFAULT_ALERT_FLOOR`）。問擁有者時用的是這個較窄的前提 |
| Q18（2026-12-04 新增，切片 3c） | 操作者把一列推導列（例如 `loot`）標成「不納入交付」，而它的來源指令照常交付。條文寫「推導列的狀態等於來源列的狀態」，照字面這個標記沒有作用。 (A) 那一列不交付，來源照常。 (B) 照字面，沒有作用 | **(A)**。操作者按了「不納入交付」而那一列照樣交出去，是最不該發生的結果。切片 3c 先照 (A) 實作（修訂 S22 第 5 項），裁定為 (B) 時改一處。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同，程式不用改。裁定涵蓋推導列自己被標成不交付、來源照常交付的情形；推導列自己的 `deliver` 註記與其餘順序仍是修訂 S22 第 5 項的做法，這是協調者的讀法（DECISIONS §6 裁定 22；修訂 S31） |
| Q19（2026-12-04 新增，切片 4a） | 預設專案（沒有設範圍）裡按「匯出」，在 Phase 1 把匯出接到 `deliver()`（T014–T017）之後、Phase 2 的回答畫面（T031、T032）合併之前，會交出幾列？今天：標了不匯出與個人網域以外的每一列（`classifyScope` 把沒設範圍當範圍內）。接上之後：0 列。每一列都是待確認（FR-112 第 1 項），待確認在 Phase 1 一律扣下（Q4；tasks Phase 1 的目標），而回答的畫面在 Phase 2。API 讀取（T016）相同。有設範圍的專案少掉每一條沒有目標的本機指令（Q3）。**這是推論，不是量到的**：狀態來自 `deliveryOf` 的單元測試（`test/delivery/state.test.ts`），順序來自 tasks；還沒有任何匯出接到 `deliver()`。 (A) 匯出與 API 讀取的切換（T014–T017）等回答畫面（T031、T032）一起合併；在那之前只合併沒有呼叫者的部分（`deliver`、列與註記的讀取、過渡遮蔽、`groups.ts`、交付紀錄）。 (B) 照 tasks 的順序；中間這一段，預設專案匯出 0 列，對話框寫「待確認 N」，沒有地方回答 | **(A)**。(B) 的中間狀態裡操作者按了匯出、拿到沒有列的檔案；`main` 在那一段不能出貨。(A) 的代價：Phase 1 的 Gate（T001 的出口清單降到 0）要到 Phase 2 的那一步才到得了，Phase 1 與 Phase 2 之間沒有可以單獨出貨的點 **已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同。切換的那一步（T014–T017）與回答畫面（T031、T032）一起合併；「0 列」仍是推論，那一步合併前先量（[DECISIONS §2](../../docs/records/2026-12-04/DECISIONS.md) 裁定 18）。**量到的（2026-12-05，`5dfa355f`）**：擷取的列一列都不交出（合成的 866 列中 850 列待確認，HAR 0 列，API 搜尋 0 列）；交出的 16 列是操作者的標記與錄製開始、結束的 `system` 列，照 FR-021 表的末列交付。所以「0 列」對擷取的列成立，對整個專案不是字面的 0（`verification.md`） |
| Q20（2026-12-04 新增，切片 4a） | 專案的範圍寫了 `!10.0.0.99`（客戶明確排除），操作者對它跑了一次掃描。匯出時勾「這次包含範圍外」，這一列交不交付？條文的字面：宣告的排除也是範圍外（FR-021 第 3 列），勾選把範圍外改成交付（FR-004），所以交付，計入 `includedOutOfScope`。這是 `deliver` 的單元測試量到的（`test/delivery/deliver.test.ts`「treats a declared exclusion as out of scope, so the flag includes it」）；匯出還沒有接上。擁有者在 2026-11-14 被問過的是這些列預設不交付，不是勾選時的情形。 (A) 照字面：勾選一併包含。 (B) 宣告排除的列不跟著勾選走；要交付只能逐列或逐組寫「交付」註記 | **(A)**。勾選是操作者每次匯出都看得見、不留到下一次的明確動作（plan D21）；碰到被排除的主機這件事，通常正是要交代給客戶的。(B) 的理由：一個勾選同時放行「不在清單上」與「客戶說不要碰」兩種列，操作者可能只想要前一種。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同，程式不用改。裁定涵蓋 FR-021 第 3 列後一半的列（掃描、HTTP 等）；同一台主機的 `dns` 列與樞紐建立指令照舊是 `ask`，勾選不影響，這是協調者的讀法（DECISIONS §7 裁定 23；修訂 S32） |
| Q21（2026-12-04 新增，裁定 21 之後） | 範圍重算撤回一筆範圍警示時，寫一列 `system:scope_cleared`，`target` 與 `description` 寫出主機，`targetId` 也是那台主機。它是 `system:*`，照 FR-021 末列一律交付。同一台主機在範圍外時，它的指令列扣下（`out-of-scope`），被撤回的 `scope_violation` 列是推導列、跟著來源指令扣下；只有撤回列把主機名稱交出去。三列的狀態由一個探針在改動前量過（`verification.md`）。 (A) 撤回列依它寫的主機判：範圍內交付，範圍外扣下。 (B) 照舊一律交付 | **(A)**。與裁定 21 拿掉摘要列主機名稱的理由相同：範圍外、被扣下的主機，名稱不經系統列交出去。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同（DECISIONS §8 裁定 24；修訂 S33） |
| Q22（2026-12-04 新增，T022） | json、ndjson、timeline、HAR 的匯出今天不在專案的鏈上留任何列，只在匯出檔旁寫 `<檔名>.manifest.json`；只有 bundle 寫 `system:export_sealed`（讀自程式碼）。FR-113 第 3 項要這四種格式在檔案寫完後也寫一列同種類的 seal（帶 `artifactSha256`）。這是鏈上的新內容；不變條件 4 只寫「保留政策版本與結果」，沒有寫在哪裡。 (A) 也寫一列 seal，照 FR-113。 (B) 只限 bundle；其他格式的紀錄留在旁邊的 manifest 檔 | **(A)**。每一次匯出交出了什麼，專案的鏈上都留一列紀錄，改過驗證查得出來；旁邊的 manifest 檔可能跟著匯出檔一起被刪。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同（DECISIONS §9 裁定 25；修訂 S35）。這一題問的是 app 的匯出寫不寫 seal 列；bundle 既有的 seal 加 `delivery` 欄，與 `/api/export/*`、CLI、Exporter 批次，不在這一題裡 |
| Q23（2026-12-04 新增，T022，裁定 25 之後） | bundle 的 seal 今天不記交付紀錄。FR-113 第 3 項要它「用既有的 seal 列」帶 `delivery` 欄。seal 有 `SEAL_DATA_KEYS` 以外的欄位時，兩個 verifier 都回「不支援」、不檢查 seal（讀自程式碼），所以兩個 verifier 要在同一個修改裡學會這個欄位；之後做的 bundle，用舊版 RedLog 驗是「不支援」，bundle 自帶的 `redlog-verify.py` 是新的。 (A) seal 也帶 `delivery`，照 FR-113。 (B) 交付紀錄放在 bundle 的 manifest（被 seal 的 `manifestSha256` 封住，但專案的鏈上只有那個雜湊） | **(A)**。每一種格式的交付紀錄都在專案自己的鏈上讀得到，讀法只有一種。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同（DECISIONS §10 裁定 26；修訂 S36）。`sealVersion` 要不要升，這一題沒有問 |
| Q24（2026-12-04 新增，T030 第一次量測之後） | SC-003 的第一次量測（合成樣本，組成在量測前定好）：第一次匯出 42 題（門檻 30；其中 17 組的每一列都是範圍外的 DNS 列，是 R23 接受的代價），第二次 6 題（門檻 10），分錯 50 列（門檻 20；`python3`、`cat`、`vim` 同時用在工作與雜事 48 列，工作的 AI 工作階段裡一則私人提問 2 列；照多數回答，22 列標「不納入」被交付，28 列標「交付」被扣下）。 (A) 第一次的門檻不計 DNS 組，分錯維持 20、測試標 `it.fails` 並加任務。 (B) 兩個都維持、標 `it.fails`，加任務同時降低 DNS 組數與分錯（R23 的分組要重新設計）。 (C) 改成量到的數字當護欄（42／10／50） | **(A)**。DNS 組是 R23 已接受的代價；分錯裡有被交付的「不納入」列，門檻要留著擋它。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同（DECISIONS §11 裁定 27；修訂 S40）。第二次匯出的門檻照舊算 DNS 組 |
| Q25（2026-12-04 新增，切換的切片） | 切換之後交付只讀 `system:delivery_mark`。時間軸檢查器的「不匯出」開關（`Timeline.tsx:3138`）寫的是 `do_not_export` 側表，切換後它對匯出沒有作用，側表裡既有的標記也不會搬過去。 (A) 開關改寫註記（開＝不交付，關＝撤回），側表、`db/do-not-export.ts` 與兩個 IPC 同一次合併刪除；T018 其餘部分之後做。 (B) 整個 T018 一起做完再合併。 (C) 照原樣合併，開關暫時失效 | **(A)**。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同（DECISIONS §12 裁定 28；修訂 S41）。既有的標記不搬 |
| Q26（2026-12-04 新增，切換的切片 D5） | 裁定 25、26 讓 app 的匯出在鏈上留交付紀錄，`/api/export/*`、CLI 匯出、Exporter 批次留待單獨問。`GET /api/export/har` 今天只把 HAR 放進回應本文，不寫任何列；`POST /api/export/bundle` 的 seal 不帶 `delivery`；CLI 的 `export bundle` 經後者。 (A) 照 FR-113 第 3 項上鏈：bundle 的 seal 帶 `delivery`，HAR 每次回應寫一列 `system:export_sealed`。 (B) 只放在回應裡，不上鏈 | **(A)**。**已裁定（2026-12-04，擁有者）**：**(A)**，與建議相同（DECISIONS §13 裁定 29；修訂 S42）。Exporter 批次（Phase 8）不在這一題 |
| Q27（2026-12-05 新增，切片 D6 之後） | 回答「交付」的列算在包含區段的哪一行？FR-031 的表沒有另一行給它們（今天：算進「範圍內」，`export-planning.ts:192`）；US2 的 Independent Test (c) 寫「『範圍內』或『已排除』不變而『交付』增」。 (A) 照 FR-031，算進「範圍內」。 (B) 照 US2 (c)，獨立一行「交付」 | 協調者沒有建議（兩處條文各有依據）。**已裁定（2026-12-05，擁有者）**：**(B)**，「交付」獨立一列，不併入「範圍內」，不當成範圍的分類，不重複加總（[DECISIONS 2026-12-05 §1](../../docs/records/2026-12-05/DECISIONS.md) 裁定 30；修訂 S43） |
| Q28（2026-12-05 新增，切片 D7b 之後） | 側表 `do_not_export` 自 v0.16.0（`6b683f33`，2026-09-19）起在正式版裡。裁定 28 說側表裡既有的標記不搬，所以舊專案升級後，標了「不匯出」而在範圍內的列會交付，沒有任何提示。擁有者 2026-12-05 貼來的審查把「舊專案的不交付狀態不因升級失效」列為合併條件。 (A) 搬：新版第一次開啟舊專案時，把側表的標記寫成一列鏈上的 `system:delivery_mark`（不交付，理由 `operator-excluded`，`ids` 列出側表的列，單位照 FR-008，所以至少涵蓋側表涵蓋的列），寫入成功後刪掉側表。 (B) 維持裁定 28，不搬；CHANGELOG 寫明升級後要重新標記 | **(A)**。(B) 讓操作者明確排除過的列在升級後交出去；(A) 的代價是每個有標記的舊專案在鏈上多一列（只有列 id，沒有內容）。**已裁定（2026-12-05，擁有者）**：**(A)**，與建議相同（[DECISIONS 2026-12-05 §3](../../docs/records/2026-12-05/DECISIONS.md) 裁定 31；修訂 S44） |
| Q29（2026-12-06 新增，修訂 S46） | 巢狀欄位在 Phase 4 之前遮不到（S46 第 9 點）。Phase 4 排在 Phase 2、Phase 3 之後，三個階段都還沒動工。要不要把遮蔽引擎提前？引擎本身（T050、T051）與沒有鏈的出口（json、ndjson、timeline、HAR 的 T052）不依賴 Phase 3；bundle 的 `system:redacted` 與 verifier（T053）要和 Phase 3 的第 5 版一起改，才不會改版兩次（072 Q6 的原則）。 | 提前 T050、T051 與沒有鏈的出口；bundle 的部分留在 Phase 3 之後。**已裁定（2026-12-06，擁有者）**：「提前」，與建議相同（[DECISIONS 2026-12-06 §8](../../docs/records/2026-12-06/DECISIONS.md) 裁定 43；修訂 S47） |
| Q30（2026-12-06 新增，讀 FR-050 時發現） | 寫入時的偵測認得高熵字串（`minLength: 20`、`entropyThreshold: 4.5`）；FR-050 的規則集沒有列高熵規則（形狀、結構、十六進位、denylist、loot、PII）。照字面，今天會被標出位置的高熵字串，Phase 4 之後交付時不替換，除非它也符合別的規則。這是有意的嗎？ | 寫題目時沒有建議；2026-12-06 問的時候建議不列入。**已裁定（2026-12-06，擁有者）**：不列入，與建議相同（[DECISIONS 2026-12-06 §9](../../docs/records/2026-12-06/DECISIONS.md) 裁定 44；修訂 S48）。寫入時的高熵偵測保留；交付不以它為依據 |
| Q31（2026-12-06 新增，寫切片 R1 時發現） | 操作者的放行清單（`redaction.allowlist`）在寫入時先於 denylist 與 loot 值檢查：命中的字串不標位置（`src/core/redaction.ts`）。F 段全文沒有提放行清單。交付時它還算不算？ (A) 不算：交付的規則集沒有放行清單。 (B) 算：命中放行清單的值不被任何規則替換 | 不算：放行清單主要用來壓掉高熵的誤判，裁定 44 之後交付沒有高熵規則；它在交付時生效會成為 plan D20 的例外。**已裁定（2026-12-06，擁有者）**：「不算」，與建議相同（[DECISIONS 2026-12-06 §10](../../docs/records/2026-12-06/DECISIONS.md) 裁定 45；修訂 S49） |
| Q32（2026-12-06 新增，裁定 44 的後果） | T055 刪除 `sanitize` 與 `sanitized_events`（R8、plan P9）。操作者先前用 `sanitize` 遮過的欄位，其中不符合任何明確規則的值（例如當時因高熵被標出的字串），刪除後會原樣交付。裁定 44 的文字寫「既有操作者明確指定的遮蔽決定也不受影響」。刪除時那些決定怎麼辦？ | **已裁定**：把既有遮蔽結果遷移到新交付機制，再移除舊功能。遷移完成前依 S48 第 4 點套用既有結果 |
| Q33（2026-12-07 新增，寫 R1b 的規則定義時發現） | FR-050 把「本專案 loot 偵測到的值」列進規則集。loot 列不存值，`preview` 只有那一行的前 200 個字元（修訂 S51 第 12 點），所以沒有現成的專案值清單。引擎對每個葉比 loot 的形狀，同一段文字裡的值換得掉；值在別的列以沒有形狀的樣子出現時（寫在標記的說明、接在工具不認得的旗標後面）換不掉。要不要做跨列的那一半，用哪一種做法：每次交付重掃整個專案、寫入時另存一份值、只掃這次交付的列，或不做並在說明裡寫明？ | 從來源列重算：沿 loot 列的 `_causes` 讀回來源列，重跑 loot 的形狀取值，不新增儲存。問的時候選項是三個：從來源列重算、寫入時另存、不做跨列。**已裁定（2026-12-07，擁有者）**：「從來源列重算」，與建議相同（[DECISIONS 2026-12-07 §2](../../docs/records/2026-12-07/DECISIONS.md) 裁定 46；修訂 S52）。問題裡寫明的三種漏失隨裁定接受；讀整個專案的 loot 列、分塊輸出的缺口等是協調者定的或還沒有定的（S52 第 3 到 5 點） |
| Q34（2026-12-07 新增，同上） | 插件可以登記 denylist 項目（`registerRedactionRules`），寫入時與操作者的項目合併使用。FR-050 的規則集只寫「操作者 denylist（073 機器層）」。插件登記的項目在交付時算不算？算的話，樣式寫法的項目要在有時間上限的 worker 裡執行，引擎今天是同步的純函式。 | 字面算，樣式不算：插件的字面項目加入交付的 denylist；樣式項目不在交付時執行。問的時候選項是三個：字面算樣式不算、都算、都不算。**已裁定（2026-12-07，擁有者）**：「字面算，樣式不算」，與建議相同（[DECISIONS 2026-12-07 §6](../../docs/records/2026-12-07/DECISIONS.md) 裁定 47；修訂 S55）。問題裡寫明的代價（只有插件樣式認得的值原樣送出）隨裁定接受 |
| Q35（2026-12-07 新增，寫 R2a 時發現） | 插件可以登記 loot 樣式（`registerLootPatterns`），寫入時與內建樣式一起掃。交付時的重算（修訂 S52、S56）在匯出的 worker 裡跑，那裡沒有插件的登記，重算只跑內建樣式。只有插件樣式認得的值因此不在 `lootValues` 裡，在四種匯出檔裡原樣出現（那一列本身，與其他列裡同一個值）。今天的匯出也沒有遮這些值。交付時要不要也跑插件的 loot 樣式？ | **已裁定**：只重跑內建規則，明確標示只有插件規則辨識的值可能未遮蔽。插件登記的字面 denylist 仍依裁定 47 處理 |

## Domain References

- `.specify/memory/constitution.md` I、II、III、VI、VIII、IX。
- `docs/domain/glossary.md`：本規格新增 Delivery State、Withheld、Stub、Delivery Mark、Personal Rule、Definite Target、Scope Relation、Name Mapping、Question Group、Redaction Policy、Content Cleared（tasks T090）。（修訂 S19：任務編號是 T095；Personal Rule 依 S4 改為 Exclusion Rule，術語表不收「Personal」一詞，另加 Delivery Record、Scope Version。）
- `docs/UIUX-STANDARD.md` §26（3、4、5）、§19。
- Spec 001、021、023、025、031–033、040、056、071–076。
