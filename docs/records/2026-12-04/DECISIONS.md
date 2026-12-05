# 2026-12-04 的決定

這一份記擁有者當天的裁定，以及協調者在執行時自己定的事。兩者分開寫：裁定只有擁有者說過的那一句與它回答的那一題；其餘是協調者的讀法與選擇，擁有者可以推翻。

接續 [2026-12-03 的決定](../2026-12-03/DECISIONS.md)，裁定編號延續（上一份到 16）。

## 1. 裁定 17：規格 077 的 Q14，交付註記上鏈並交付

### 背景

規格 077 的 Phase 1 在 2026-12-03 深夜開始（上一份的 §13）。到 2026-12-04 清晨，純函式的部分已經合併：`deliveryOf`、`resolveMarks`、`deliver`、過渡的遮蔽步驟，以及量測用的幾個 ratchet。它們都沒有呼叫者。下一步要從專案讀出註記，而註記存在哪裡是 Q14。

Q14 寫在 [spec 的 Open Questions](../../../specs/077-personal-content-and-delivery/spec.md)。問的是確認：FR-002 與 Edge Cases 已經寫了註記上鏈，但這會在雜湊鏈裡加一種新的列，寫入之後不能拿掉；今天的「不匯出」標記在側表 `do_not_export`，不上鏈、不交付。

### 擁有者的回覆

協調者在回合結尾問的原文：

> Q14：每一次「不納入交付」與撤回，要各寫成一列上鏈並隨 bundle 交付嗎？選「上鏈並交付」或「留在側表」。

擁有者回覆（約 08:55）：「上鏈並交付」。

| # | 裁定 | 來源 |
|---|---|---|
| 17 | 規格 077 Q14 選 (A)：每一次「不納入交付」與每一次撤回，各寫成一列永久上鏈、隨 bundle 交付的 `system:delivery_mark`（FR-002） | 擁有者，對 Q14 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- `system:delivery_mark` 這一種列進雜湊鏈。
- 它隨 bundle 交付（spec Edge Cases：一律交付，不複製被扣下的內容）。

不涵蓋，沒有隨這個裁定動手：

- **`system:delivery_rule`。** tasks 的 T010 把它和 `delivery_mark` 列在同一行，Q14 沒有問它。它也是一種會上鏈的新列，等它自己的問題。
- **匯出什麼時候改讀註記**：Q19，還沒有回答。
- **寫註記的介面**（T018）與**刪除側表**（T020）。今天的「不匯出」開關照舊寫側表，匯出照舊讀側表。
- Q15–Q18、Q20 與 `fast-check` 的下載：都還沒有回答。

### 協調者自己定的（不是裁定；擁有者可以推翻）

同一個 PR 的實作範圍與其中的選擇，記在 tasks T010 的註記，這裡只列會留下痕跡的三項：

1. **只做寫入與讀取，沒有呼叫者。** 寫入函式與讀取函式放在 `src/core/delivery/marks.ts`，app 裡沒有任何地方呼叫它們。理由：寫註記的介面要等匯出會讀註記，否則操作者按了之後匯出不理它。
2. **一筆 `ids` 註記超過 5000 個 id 時拒絕寫入。** FR-003 寫的是分成多列並以 `batch` 相連；分列留給第一個會產生這麼多 id 的呼叫者（T018 的「目前篩選的全部列」）。在那之前，上限由寫入函式擋住。
3. **寫入函式不收 `note`。** FR-002 的形狀有 `note?`，Phase 1、2 沒有任何介面寫它。讀取仍然讀得懂別的版本寫的 `note`。等有介面要寫的時候，再決定它要不要先經過遮蔽。

時間軸上這種列的標題用字（「已標為不納入交付」「已標為交付」「已撤回交付標記」）也是協調者定的。

### 今天的 app 沒有變

沒有任何程式寫入 `system:delivery_mark`，所以沒有專案會出現這種列。「不匯出」開關、每一種匯出、API 讀取都與合併前相同。

### 做在哪裡

與這份紀錄同一個 PR：`src/core/delivery/marks.ts`、`test/delivery/marks.test.ts`、種類盤點用的範例與 golden、`eventTitle.ts` 的一個分支與兩個語系各三個字串；spec 的 Q14 列標為已裁定，tasks 的 T010 加註記（不打勾：`delivery_rule` 與 072 的登記表都還沒有）。

同一個 PR 也補上 spec Edge Cases 已經寫的一條：`system:delivery_mark` 一律交付。`src/core/delivery/state.ts` 不再拿任何註記問一列註記；在這之前，一筆 `ids` 註記扣得下另一筆註記（tasks T013 在切片 3c 的註記記過這個洞）。這不是新的決定，是既有條文第一次有列可以套用。同一句條文列的另外兩種列（`system:delivery_rule`、`system:name_resolved`）今天沒有寫入者，沒有動。

## 2. 裁定 18：規格 077 的 Q19，匯出的切換等回答畫面一起合併

### 背景

Q19 寫在 [spec 的 Open Questions](../../../specs/077-personal-content-and-delivery/spec.md)，切片 4a 時新增。它問的是合併的順序。

tasks 的順序是：Phase 1 把匯出與 API 讀取接到 `deliver()`（T014–T017），Phase 2 才有回答待確認列的畫面（T031、T032）。沒有設範圍的專案裡，每一列都是待確認（FR-112 第 1 項），待確認在 Phase 1 一律扣下。所以照 tasks 的順序，兩步之間的 `main` 上，預設專案按「匯出」會拿到 0 列，而且沒有地方回答。

**這是推論，不是量到的。** 狀態來自 `deliveryOf` 的單元測試，順序來自 tasks；到今天還沒有任何匯出接到 `deliver()`。

### 擁有者的回覆

協調者在回合結尾問的原文：

> Q19：匯出改接 `deliver()` 的那一步，要等回答畫面一起合併嗎？選「一起合併」或「照原順序」。

擁有者回覆（約 09:56）：「一起合併」。

| # | 裁定 | 來源 |
|---|---|---|
| 18 | 規格 077 Q19 選 (A)：匯出與 API 讀取改接 `deliver()` 的那一步（T014–T017）等回答畫面（T031、T032）一起合併 | 擁有者，對 Q19 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- **合併的順序。** T014–T017 不單獨合併進 `main`；它們與 T031、T032 在同一步進去。
- **在那之前照常合併沒有呼叫者的部分。** 這是 Q19 選項 (A) 的後半句，列的是：`deliver`、列與註記的讀取、過渡遮蔽、`groups.ts`、交付紀錄。

不涵蓋：

- **回答畫面的設計**（T031、T032）。這個裁定只說它與切換一起合併，沒有說它長什麼樣子。
- **「0 列」這個推論對不對。** 它還沒有量。切換的那一步要先量，再合併。
- Q15–Q18、Q20 與 `fast-check` 的下載：都還沒有回答。

### 這個裁定的代價

Q19 那一列已經寫明的兩項：

- Phase 1 的 Gate 有一項「T001 的出口清單降到 0」。它要到與 Phase 2 那一步一起才到得了。
- Phase 1 與 Phase 2 之間沒有可以單獨出貨的點。

協調者的補充：切換之前，`main` 的匯出與今天相同（讀側表 `do_not_export`，不讀註記），所以 `main` 在這段期間仍然可以出貨；出不了貨的是「只做完 Phase 1」這個中間版本，它不會存在。

### 接下來的順序（協調者定的，不是裁定）

1. 讀取層：從資料庫讀列與註記，組出 `deliver` 的 request（tasks T013 註記的 (a)）。沒有呼叫者。
2. 交付紀錄（T022）：它的 gate 要「對截到某個鏈位置的資料重跑」，那需要讀取層，所以排在後面。
3. `groups.ts` 與回答畫面（T031、T032），然後是切換（T014–T017），一起合併。

## 3. 裁定 19：規格 077 的 Q15，`GET /api/scope` 只回傳數量

### 背景

Q15 寫在 [spec 的 Open Questions](../../../specs/077-personal-content-and-delivery/spec.md)，修訂 S20 時新增。寫 FR-113 的出口表時讀了 `GET /api/scope` 的處理函式：回應帶 `violations`，每一筆不在範圍內的範圍判定一項 `{ target, command, timestamp, distance }`，`command` 是那個動作的前 200 個字，最多 500 項。那是交付預設扣下的列的主機與文字，而這條路由不經 `deliver()`。

**這是讀程式得到的，沒有執行。** 問的時候也這樣寫了。

### 擁有者的回覆

協調者在回合結尾問的原文：

> **Q15**：`GET /api/scope` 的回應帶範圍外判定的主機與指令文字，而且不經 `deliver()`。這是讀 handler 的程式得到的，沒有執行。選「只回傳數量」（建議）、「經 deliver()」或「維持現狀」。

擁有者回覆（約 10:44）：「只回傳數量」。

| # | 裁定 | 來源 |
|---|---|---|
| 19 | 規格 077 Q15 選 (A)：`GET /api/scope` 只回傳數量，不回傳主機與指令文字 | 擁有者，對 Q15 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- `GET /api/scope` 的回應不再帶 `violations`（每一項的主機、指令文字、時間、距離）。`violationCount` 留著。

不涵蓋：

- **`targets`**。回應裡還有宣告的範圍（設定檔的目標清單）。問題問的是「範圍外判定的主機與指令文字」；`targets` 是宣告的範圍，不是觀察到的東西，所以留著。擁有者要連它一起拿掉時另外說。
- **IPC 的 `scope:getObservations`**。Q15 那一列寫「與這一題一起看」。看過了：它是 app 內操作者自己的畫面，讀資料庫（`queryScopeObservationRows`），不是出口。沒有動。
- `GET /api/status` 的 `scopeViolations`：本來就只是數量。沒有動。
- Q16–Q18、Q20 與 `fast-check` 的下載：都還沒有回答。

### 跟著做的事（協調者定的，不是裁定）

- `ObservationLog`（`src/core/alert/surface.ts`）是記憶體裡最多 500 筆的清單，唯一的讀者就是這條路由。清單拿掉，類別只留計數。沒有讀者的主機與指令文字不留在記憶體裡。
- 出口表（`test/delivery/single-exit.test.ts`）把這條路由從 `deliver` 改回 `no-event-content`，並從「還沒經 `deliver()`」的名單拿掉。
- `docs/api-reference.md` 的回應形狀；`CHANGELOG.md` 一則。

### 沒有改的現況

- 計數到 500 就停。修改之前就是這樣：清單超過 500 筆時丟掉最舊的一筆，計數是清單的長度。這一次照原樣留著，`/api/status` 與 `/api/scope` 回報的數字不變。
- 這個計數不是範圍畫面顯示的數字。它在 app 啟動與切換專案時歸零，撤回一筆觀察也不會讓它變小；畫面的數字來自資料庫裡仍然成立的觀察（`scope:getObservationCount` → `activeObservationCount()`）。兩個數字可以不同。這是審查時讀程式看到的，沒有執行；原本一則註解寫「狀態列顯示這個計數」，不成立，已改掉，API 文件也寫明了。兩個數字要不要一致，沒有人問過，這一次沒有決定。

### 怎麼驗證的

- 路由的兩個案例走真的 HTTP server（`test/api-server.test.ts`）：回應的鍵恰好是三個；交給 server 的 runtime 多帶一個會回傳主機與指令的方法，路由沒有呼叫它，回應文字裡也沒有那兩個字串。
- 協調者的 12 個突變各自讓至少一個案例失敗：路由回傳清單、留一個空的 `violations`、拿掉計數、拿掉 `targets`；計數把範圍內的判定算進去、把別種判定算進去、沒有上限、上限差一、`reset()` 不歸零、類別又長出 `list()`；出口表標回 `deliver`、留在「尚未經 `deliver()`」的清單。
- 四個 gate 通過。掃樹測試加 `test/delivery/`、`test/kinds/`、`test/alert/` 與兩個 API 測試檔（本機，一次執行）：154 個檔，149 個通過、5 個略過；2327 個測試通過。


## 4. 裁定 20：規格 077 的 Q16，互動工作階段的輸出列提前承接目標

### 背景

Q16 寫在 [spec 的 Open Questions](../../../specs/077-personal-content-and-delivery/spec.md)，T004 量測時新增。`hooks/redlog-session.py` 把一段互動工作階段（`ssh host` 之後的整段輸出）記成三種列：`session_start` 帶指令文字，目標擷取得到主機；`session_output`（每一段輸出一列）與 `session_end` 不帶指令，存下來是 `target_via: none`、沒有目標。沒有目標的列在交付時是待確認，所以每一段 `ssh` 工作階段都要問一次。

FR-022 第 3 項要這些列承接那條指令的目標，tasks 把它排在 Phase 5（T061）。

**今天的行為是量到的**：`test/delivery/session-target.test.ts`（T004）經真的 `ingest()` 寫入，斷言這三種列存下的值。

### 擁有者的回覆

協調者在回合結尾問的原文：

> **Q16**：你 `ssh host` 進去之後，那一整段輸出列今天沒有目標，所以匯出時每一段 ssh 工作階段都要你回答一次（這是 T004 測試量到的）。規格要它們承接那條 `ssh` 指令的目標，排在 Phase 5。提前到 Phase 1 的話，新寫入的輸出列存下的 `target_via`、`target_id` 會與今天不同，既有的列不動。選「提前」（建議）或「照原順序」。

擁有者回覆（約 10:51）：「提前」。

| # | 裁定 | 來源 |
|---|---|---|
| 20 | 規格 077 Q16 選 (A)：互動工作階段的輸出列承接目標這一件事，從 Phase 5 提前到 Phase 1 | 擁有者，對 Q16 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- `session_output` 與 `session_end` 列承接目標。之後寫入的列存下的 `target_id`、`target_via` 與今天不同；既有的列不動，不回填。

不涵蓋，仍在 T061：

- **跳板**。`ssh -J`、`-o ProxyJump`、`ProxyCommand` 指名的主機是跳轉、不是目標（FR-022 第 3 項的後半）。今天的擷取規則怎麼讀這些指令，這一次沒有動；T004 的那個案例仍然標為預期失敗。
- **樞紐**（pivot）的改動。
- **`target_basis: session-command` 的標示**。這一次存下的是既有的 `target_via: command`；交付時讀到的依據是 `command`。要區分時，可以從 `target_via: command` 加上列的 `subtype` 在讀取時推出來，不需要改已存的列。
- Q17、Q18、Q20 與 `fast-check` 的下載：都還沒有回答。

### 怎麼做的（協調者定的，不是裁定；擁有者可以推翻）

1. **承接的來源是同一個工作階段的 `session_start` 列，不是 `command_id` 指到的那一列 `command_start`。** FR-022 寫「承接該指令擷取的目標」。兩種列都帶那條指令，但文字不同：操作者打 `ssh admin@$IP` 時，`command_start` 存的是沒有展開的文字，擷取不到主機；`session_start` 存的是 helper 收到的 argv（展開後）。手動啟動的工作階段（`redlog-session ssh host`）也沒有 `command_id`。這兩點是讀 `hooks/redlog-session.py` 與 `hooks/shell-zsh-hook.zsh` 得到的。
2. **`target_via` 沿用既有的值 `command`，不加新值。** 它是已存的契約：Spec 071 FR-010 寫明「`_ingest.target_via` 只有這五個值」；`command` 原本的意思是「承接它所屬指令的目標」。Spec 071 FR-010 第 3 項補了一句。寫手第一版存的是新值 `session-command`，審查時退回。
3. **每一列都讀已存的 `session_start` 列，不在記憶體裡記。** Spec 071 FR-010 要目標的決定「不論是否重啟、經哪個入口、何時送達，結果相同」；只有一條路就不會不一致。另一個理由是 `scripts/module-state.mjs` 的 ratchet：`ingest.ts` 新增一個模組層的 `Map` 會讓 `project-legacy` 的數量上升，那個數字只能降。
4. **加一個部分索引** `idx_events_shell_session_start`，讓那次讀取是一次索引查找。它只含 shell 的 `session_start` 列。既有專案在下一次開啟時建立它。
5. **工作階段的 `session_start` 沒有目標時，輸出列照舊沒有目標。** 內建終端機的 `session_start` 不帶目標，所以它不受影響；它的 `session_end` 會多做一次索引查找（查到的那一列沒有目標）。這一次查找的成本沒有量。
6. **只有 shell 的列會問。** 別種列也有叫 `session_end` 的（`tailer-host.ts` 寫的 `agent` 列），所以規則同時看種類與 subtype。
7. **`test/kinds/kind-literal-ratchet.test.ts` 的兩個基準上升**：種類 280→283、subtype 311→315。規則、讀取、部分索引三處各自要寫出種類名稱（SQLite 要查詢寫出索引的條件才會用它）。那個檔的規矩是上升要寫理由；Spec 071 SC-003 的讀取當時也是這樣升的。

### 會看得到的改變

- 之後錄下的 `ssh` 工作階段，輸出列存下的 `target_id` 是那台主機。凡是依 `target_id` 分組或篩選的地方會多出這些列。**後半句是從欄位推出來的，沒有逐一在畫面上執行。**
- 匯出時，目標在範圍內的工作階段不再逐段待確認。**這一點要等匯出改讀 `deliver()` 之後才看得到**（裁定 18：那一步與回答畫面一起合併）；今天的匯出不讀這個欄位。
- 從工作階段輸出裡找到的 loot 列，目標跟著來源列走（`ingest.ts` 把衍生列的目標交給它的來源列存下的值；背景輸出的 loot 今天就是這樣）。**這一點是讀程式得到的，沒有測試案例。**
- 範圍的判定與計數沒有變：`scopeSignalFor` 只看種類與列的內容，不看 `target_id`；範圍重算依判定時的運算式分組，也不讀 `target_id`（讀 `ingest.ts`、`scope-recompute-run.ts` 得到的）。測試斷言了這三種列不觸發範圍判定、不多出別的列。

### 沒有動的

- 既有的列。沒有回填。
- 擷取規則本身（哪些指令讀得出主機）。

### 怎麼驗證的

- 規則的案例都經真的 `ingest()` 寫入：`test/target-via.test.ts` 新增 11 案（基本情形、指令沒有主機、來源是 `session_start` 而不是 `command_start`、沒有 `command_id`、兩個工作階段交錯、列自己有目標、重啟之後與結束之後才到的一段、別的專案、只有兩個欄位改變、讀取丟錯、別種列不會問）；`test/delivery/session-target.test.ts` 把原本斷言 `none` 的案例改成新的值、把預期失敗的那一案翻正、加一案內建終端機。讀取與索引在 `test/stored-links.test.ts`：查詢計畫是在新索引上的一次查找，另外 7 案。
- 協調者的 15 個突變（最後的程式，一次套一個、跑完還原）：14 個各自讓至少一個案例失敗——規則拿掉、套到每一種 shell 列、套到每一個種類、只套一種 subtype、蓋掉列自己的目標、`target_via` 換成別的值、改用 `command_id` 找工作階段、取最舊的 `session_start`、讀取不限 `session_start`、讀取不限 shell、讀取一律回答沒有、沒有索引、沒有 guard。1 個是等價的：沒有目標時仍記 `command`，結果不變，因為 `targetViaOf` 對沒有目標的列一律記 `none`。
- 寫手第一版退回的五件事：存了新值 `session-command`（brief 寫的是沿用 `command`）；guard 包了兩層；兩個條件是死碼（`!input.derived`、一個 `json_type` 子句）；種類的檢查沒有案例，報告卻寫有；內建終端機的案例用了一列產品不會寫的 `session_output`。
- 四個 gate 通過（併入 `main` `48ce0998` 之後的樹：499 個原始檔，11 項 allowlist；模組狀態 334 個宣告、134 個 project-legacy）。掃樹測試加 `test/delivery/`、`test/kinds/` 與六個相關測試檔（本機，一次執行）：157 個檔，152 個通過、5 個略過；2185 個測試通過、145 個預期失敗、28 個略過。預期失敗比上一片少 1：翻正的那一案。
- 沒有執行：e2e（CI 跑）。沒有在執行中的 app 上錄一段真的 `ssh` 工作階段；案例送的是 `hooks/redlog-session.py` 會送的列的形狀。

## 5. 裁定 21：規格 077 的 Q17，範圍重算的摘要列只留數量

### 背景

Q17 寫在 [spec 的 Open Questions](../../../specs/077-personal-content-and-delivery/spec.md)，切片 3c 新增。範圍改變之後，RedLog 重新判斷已記錄的列，並寫一列摘要 `system:scope_recomputed`。這一列有兩個欄位 `newly_flagged_targets`、`cleared_targets`，各至多 10 個主機名稱。這一列是 `system:*`，照 FR-021 一律交付。

**哪些主機會被寫進去，是讀程式並用探針量到的**：距離落在 alert floor 的主機。預設的 alert floor 是宣告排除、鄰近網段（同一個 /24）、鄰近網域（同一個可註冊網域）（`alert/policies.ts` 的 `DEFAULT_ALERT_FLOOR`）；與範圍無關的主機不寫。spec 的 Q17 列寫成「被觀察到、但沒有宣告在範圍裡的主機」，比這個寬。

### 擁有者的回覆

協調者在回合結尾問的原文（12:41 那一次）：

> **Q17**：範圍重算的摘要列要停止寫入主機名稱、只留數量嗎？前提（量過）：只有相鄰子網、相鄰網域與宣告排除的主機會被寫入名稱，各最多 10 個；repo 裡沒有依名稱讀取它的程式。請選「停止寫入名稱」（建議）、「維持現狀」或「交付時扣下這一列」。

擁有者回覆（約 13:05）：「停止寫入名稱」。

| # | 裁定 | 來源 |
|---|---|---|
| 21 | 規格 077 Q17 選 (A)：範圍重算的摘要列停止寫入 `newly_flagged_targets`、`cleared_targets`，只留數量 | 擁有者，對 Q17 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- 摘要列 `system:scope_recomputed` 的這兩個欄位。之後寫入的摘要列不帶它們；數量（`newly_flagged`、`newly_flagged_written`、`cleared`、`cleared_written`）照舊。
- 摘要列照舊一律交付。選 (A) 就是沒有選 (C)「交付時扣下這一列」。

不涵蓋，沒有問過：

- **同一次重算寫的另外兩種列**。`scope_violation` 每一筆標出的列一列，`target` 是主機；`scope_cleared` 每一筆撤回一列，`target` 與 `description` 都寫出主機。兩者照舊寫入。`scope_cleared` 列照 FR-021 一律交付（`test/delivery/state.test.ts` 釘住現況，標「today:」）。這和 Q17 是同一類的問題，但 Q17 問的是摘要列；要不要處理，需要另外問。
- **摘要列的 `targets`、`excludes`**（範圍項目超過 200 個時是 `targets_sample`、`excludes_sample`）。它們是宣告的範圍，不是觀察到的主機，照舊。
- **既有的列**。鏈上的列不能改，不回填。

### 怎麼做的

1. `scope-recompute-run.ts` 拿掉寫這兩個欄位的兩行。
2. `test/scope-recompute-run.test.ts` 新增一案：`10.0.0.9` 從未宣告，加入 `10.0.0.5` 之後被標為鄰近網段，拿掉 `10.0.0.5` 之後被撤回；兩列摘要的數量正確，整列序列化之後都不含 `10.0.0.9`；違規列與撤回列照舊寫出它。
3. `test/in-process-door-equivalence.test.ts` 的 fixture 是寫入點的資料字面值，跟著拿掉這兩個欄位。
4. `test/delivery/state.test.ts` 兩個案例改名與改註解：摘要列的那一案不再標「today:」；`scope_cleared` 的那一案仍標「today:」，註解改成「裁定 21 只回答了摘要列」。

改動由 Sonnet worker 依精確的替換文字套用；設計與審查是協調者的。驗證紀錄在 spec 077 的 `verification.md`。

### 會看得到的改變

- 時間軸上摘要列的標題讀的是 `description`（`eventTitle.ts`），`description` 本來就只有數量，標題不變。**這一句是讀程式得到的，沒有在畫面上執行。**
- 範圍頁的橫幅讀最新的摘要列；`src/renderer` 沒有讀這兩個欄位的程式（grep）。

## 6. 裁定 22：規格 077 的 Q18，推導列自己被標「不納入交付」時只扣下那一列

### 背景

Q18 寫在 [spec 的 Open Questions](../../../specs/077-personal-content-and-delivery/spec.md)，切片 3c 新增。推導列（`loot`、`credential_use`、`pivot`、`scope_violation`）由一條指令或一筆往返推導出來，`_causes` 指向它的來源列。Edge Cases 寫「推導列的狀態等於它第一個 `_causes` 來源列的狀態」。照字面讀，操作者對推導列本身按「不納入交付」，只要來源照常交付，那一列也照常交付，標記沒有作用。

切片 3c 先照 (A) 實作（修訂 S22 第 5 項）：推導列自己被註記扣下時，只有它不交付，來源照常。**今天的行為是量到的**：`test/delivery/state.test.ts` 的「a `withhold` mark on the derived row only withholds the derived row」斷言推導列是 `withhold`／`operator-excluded`、來源指令是 `deliver`／`in-scope`；這一案在 2026-12-04 這一輪跑過，通過。

### 擁有者的回覆

協調者在回合結尾問的原文（約 13:13）：

> **Q18**：你把推導列（例如 `loot`）標成「不納入交付」，而它的來源指令照常交付時，今天的程式只扣下那一列。這是 `state.test.ts` 的單元測試量到的；spec 條文照字面讀的話，這個標記不會生效。要「只扣下那一列」（建議）還是「照字面不生效」？

擁有者回覆（約 13:23）：「只扣下那一列」。

| # | 裁定 | 來源 |
|---|---|---|
| 22 | 規格 077 Q18 選 (A)：推導列自己被標成不納入交付時，那一列不交付，來源照常 | 擁有者，對 Q18 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- 推導列自己被 `withhold` 註記涵蓋、來源照常交付的情形。修訂 S22 第 5 項「先照它做」的那一句從暫定變成裁定。

不涵蓋，照舊是修訂 S22 第 5 項的做法（協調者定的，沒有問過）：

- **推導列自己的 `deliver` 註記**。來源待確認時，推導列自己的 `deliver` 讓它交付；來源被扣下時不成立（US3 情境 3）。
- **反方向**：來源被扣下時，推導列跟著扣下。這是 Edge Cases 的原文，Q18 沒有問。
- **推導列沒有 `_causes`** 時依自己的目標，是 Edge Cases 的原文。

### 怎麼做的

沒有改程式：今天的程式已經是 (A)。spec 的 Edge Cases 那一句加一個註記，Q18 的列記上裁定，修訂表加 S31。

## 7. 裁定 23：規格 077 的 Q20，勾「這次包含範圍外」時宣告排除的主機一起交付

### 背景

Q20 寫在 [spec 的 Open Questions](../../../specs/077-personal-content-and-delivery/spec.md)，切片 4a 新增。專案的範圍可以宣告排除一台主機（`!10.0.0.99`，客戶明確說不要碰）。對它跑的掃描、HTTP 等列，判為範圍外，預設不交付（FR-021 第 3 列；「掃描範圍外的主機：排除」是 DECISIONS 2026-11-13 §12 的表，「含宣告的排除」由擁有者在 2026-11-14 單獨確認，FR-021 第 3 列記了出處）。匯出時操作者可以勾「這次包含範圍外」，它把範圍外的列改成交付（FR-004）。條文的字面是宣告的排除也是範圍外，所以勾選時這些列一起交付。擁有者沒有被問過勾選時的情形。

**今天的行為是量到的**：`test/delivery/deliver.test.ts` 的「treats a declared exclusion as out of scope, so the flag includes it」斷言：不勾時那一列是 stub、理由 `out-of-scope`；勾了之後交付、理由 `included-this-export`。這一案在 2026-12-04 這一輪跑過，通過。匯出還沒有接到 `deliver()`（裁定 18），所以今天的匯出畫面還看不到這件事。

### 擁有者的回覆

協調者在回合結尾問的原文（約 13:25）：

> **Q20**：專案範圍寫了 `!10.0.0.99`（客戶明確排除），你又對它跑過掃描。匯出時勾「這次包含範圍外」，依現在的條文，這一列會跟著交付。這是 `deliver.test.ts` 的單元測試量到的，匯出還沒接上這段邏輯。客戶明確排除的主機，要「一起交付」（建議），還是「排除的不跟著勾」（只能逐列或逐組另外標「交付」）？

擁有者回覆（約 13:40）：「一起交付」。

| # | 裁定 | 來源 |
|---|---|---|
| 23 | 規格 077 Q20 選 (A)：勾「這次包含範圍外」時，對宣告排除的主機所做的掃描、HTTP 等列一起交付，理由 `included-this-export` | 擁有者，對 Q20 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- FR-021 第 3 列的後一半：宣告排除的主機上，`dns` 與樞紐建立指令以外的列（掃描、HTTP 等）。勾選時交付，計入 `includedOutOfScope`。修訂 S23 第 6 項「釘住的現況」從暫定變成裁定。

不涵蓋，照舊：

- **宣告排除的主機上的 `dns` 列與樞紐建立指令**。它們是 `ask`（FR-021 第 3 列的前一半），勾選只改 `out-of-scope`，不改 `ask`；照 FR-004 原文。
- **不勾時**：照舊不交付（2026-11-13 §12）。
- **勾選的畫面怎麼寫、要不要把「客戶明確排除」的列數分開顯示**：沒有問。今天的條文（FR-031 的 S19 修訂）是「範圍外」一行一個數字。

### 怎麼做的

沒有改程式：`deliver` 從切片 4a 起就是 (A)。spec 的 FR-004 那一句加一個註記，Q20 的列記上裁定，修訂表加 S32。

## 8. 裁定 24：規格 077 的 Q21，範圍重算的撤回列跟它寫的主機一起判

### 背景

範圍改動之後，範圍重算（`src/core/scope-recompute-run.ts`）會撤回先前標出、現在不再落在警示距離的範圍警示，每撤回一筆寫一列 `system:scope_cleared`。這一列在 `target` 與 `description`（「Scope cleared: 10.0.0.9 (adjacent_subnet → unrelated)」）寫出主機，`targetId` 也是那台主機。裁定 21（§5）只回答了同一次重算的摘要列；修訂 S30 第 3 項記下撤回列「照 FR-021 一律交付」，沒有問過擁有者。

**今天的行為，量到的部分**：

- 撤回列寫出主機：`test/scope-recompute-run.test.ts` 的「names no host it observed in the summary, only counts (ruling 21, spec 077 Q17)」斷言撤回列是 `{ target: '10.0.0.9', distance_after: 'unrelated' }`。
- 撤回列一律交付：`test/delivery/state.test.ts` 的「today: a `system:scope_cleared` row is delivered」，主機在範圍外時仍是 `deliver`／`in-scope`。
- 範圍警示列（`scope_violation`）跟著它的來源指令：同一檔的「a scope verdict row written by a recompute takes the source row's state」等三案。範圍外的指令列扣下，是 FR-021 的表，也有案例。

兩條都在 2026-12-04 這一輪跑過。「同一台範圍外主機的範圍警示列也扣下」是把這兩條合起來的推論；協調者問的時候寫成「量到的」，比實際寬。裁定之後補了一個探針量它（見 `verification.md` 的這一節）。

### 擁有者的回覆

協調者在回合結尾問的原文（#1020 在 13:55 合併之後、14:08 之前）：

> **Q21**：範圍改動後，原本被標成「鄰近子網」的 10.0.0.9 變成「無關」。這時範圍重算會寫一列「撤回」紀錄（`scope_cleared`），裡面寫著 `10.0.0.9`。依現在的程式，這一列一律交付；可是 10.0.0.9 自己的指令列，和它被撤回的那列範圍警示，都因為在範圍外而扣下。這是 `state.test.ts` 和 `scope-recompute-run.test.ts` 的單元測試量到的，今天都跑過；匯出還沒接上這段邏輯，所以畫面上看不到。
>
> 範圍外主機的撤回紀錄，要「跟主機一起扣下」（建議：主機在範圍內照常交付，範圍外就不交付），還是「照舊一律交付」？

擁有者回覆（14:08 之前）：「跟主機一起扣下」。

| # | 裁定 | 來源 |
|---|---|---|
| 24 | 規格 077 Q21 選 (A)：`system:scope_cleared` 列依它寫的主機判，範圍內交付，範圍外扣下 | 擁有者，對 Q21 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- 範圍重算寫的 `system:scope_cleared` 列。它不再走 FR-021 末列「`system:*` 一律交付」，改依自己的確定目標（寫入時 `targetId` 是主機，`target_via` 是 `explicit`）走 FR-021 的其他列：範圍內 `deliver`／`in-scope`；範圍外與宣告的排除 `withhold`／`out-of-scope`；勾「這次包含範圍外」時 `deliver`／`included-this-export`（與裁定 23 一致）；專案沒有設範圍時 `ask`。

不涵蓋，照舊：

- **別的 `system:*` 列**：摘要列 `scope_recomputed`（裁定 21 已拿掉主機名稱）與其他系統列仍一律交付。
- **外部工具寄來、帶 `scope_cleared` 子類型的 `marker` 列**：仍是標記，照 FR-021 末列交付。裁定問的是範圍重算自己寫的列。
- **既有的列**：判斷在交付時做，不改寫任何已寫入的列。

### 怎麼做的

`src/core/delivery/state.ts` 的 `deliveryOf`：不是推導列的列，若是 `system:scope_cleared`，就不給「系統列一律交付」的通行。判斷 `scope_cleared` 的比較從 `scope-observation-standing.ts` 原有的一處抽成 `isScopeClearedRecord`，判斷 `system` 的比較從 `selectors.ts` 原有的一處抽成 `isSystemRow`，所以種類字面值的計數沒有增加（`agentType` 的比較少一個）。spec 的 FR-021 表下加註記，新增 Q21 的列並記上裁定，修訂表加 S33。

## 9. 裁定 25：規格 077 的 Q22，非 bundle 的匯出也在鏈上寫一列 seal

### 背景

規格 077 FR-113 第 3 項寫：產生檔案的每一次交付，把交付紀錄（`DeliveryRecord`，依據 `basis` 與結果 `result`）寫進一列上鏈的 `system:export_sealed`。bundle 用它既有的 seal 列；其他格式在檔案寫完後寫一列同種類的 seal（帶 `artifactSha256`，不在檔案內）。tasks T022 的 S19 註記第 5 點要求：這是鏈上的新內容，實作前逐項對出裁定依據，對不出來的先問擁有者。2026-12-03 DECISIONS §13 也把它列為「開始 Phase 1」**不**涵蓋的第 3 項。

協調者找到的依據只有一條：2026-11-13 DECISIONS §12（擁有者的架構決策）的不變條件 4，「交付政策集中執行……並保留政策版本與結果」。它沒有寫保留在哪裡，所以「非 bundle 格式在鏈上寫一列」對不出裁定。

**今天的行為，讀自程式碼、沒有執行**：

- 只有 bundle 在專案的鏈上寫列。`writeExportSeal`（`src/core/bundle-export.ts`）只由 bundle 的路徑呼叫（`src/core/export-task.ts`、`src/main/services/export-runner.ts`）；`export-task.ts` 的註解寫「A bundle's seal is the one chained write an export makes」。
- json、ndjson、timeline、HAR 在匯出檔旁寫 `<檔名>.manifest.json`（`src/main/ipc/data-export.ts:199-211`）：計畫的 id、指紋、請求、快照、範圍快照，數量與完成時間。這個檔不在鏈上。

### 擁有者的回覆

協調者在回合結尾問的原文（#1021、#1022 開了之後，14:26 前後）：

> **下一題 Q22**：今天只有 bundle 會在專案的鏈上寫一列 seal。json、ndjson、timeline、HAR 只在匯出檔旁邊寫一個 `.manifest.json`，內容是計畫、範圍快照與數量。這是我讀程式碼得到的，沒有實際執行。2026-11-13 的不變條件 4 要求「保留政策版本與結果」，但沒有說要保留在哪裡。
>
> 我建議「也寫 seal」：這樣每一次匯出交出了什麼，專案的鏈上都留一列無法事後竄改的紀錄。如果選「只限 bundle」，旁邊那個 manifest 檔可能跟著匯出檔一起被刪掉。
>
> json、ndjson、timeline、HAR 匯出，要「也寫 seal」還是「只限 bundle」？

下一步方塊的問題是「json、ndjson、timeline、HAR 匯出，也要在專案的鏈上寫一列 seal 嗎？」，兩個按鈕是「也寫 seal」與「只限 bundle」。

擁有者回覆（14:49 之前）：「也寫 seal」。

建議裡的「無法事後竄改」寫得比實際強：鏈上的列被改過，驗證查得出來，不是改不了。

| # | 裁定 | 來源 |
|---|---|---|
| 25 | 規格 077 Q22 選 (A)：json、ndjson、timeline、HAR 的匯出也在專案的鏈上寫一列 `system:export_sealed`，照 FR-113 第 3 項 | 擁有者，對 Q22 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- app 的匯出（匯出計畫的執行）產生 json、ndjson、timeline、HAR 檔時，每一次在鏈上寫一列 `system:export_sealed`。它照 FR-113 第 3 項帶交付紀錄與 `artifactSha256`，寫入順序照 FR-113 的 S19 註記 (a)：檔案寫到暫存位置並算出雜湊 → seal 上鏈 → 檔案移到目的地。seal 寫不進去時，匯出失敗，檔案不移過去。

不涵蓋，之後單獨問：

- **bundle 既有的 seal 加 `delivery` 欄。** 這也是鏈上的新內容（「seal 多一個欄位」），而且兩個 verifier 的白名單（`bundle-verify.ts` 與 `tools/redlog-verify.py` 的 `SEAL_DATA_KEYS`）要一起改。Q22 沒有問到它。
- **`/api/export/*`、CLI 匯出、Exporter 批次。** FR-113 把它們和 app 的匯出列在同一句，但 Q22 問的是 app 的匯出；接上它們時再問。

### 怎麼做的

這一次只改紀錄：spec 新增 Q22 的列並記上裁定，FR-113 的 S19 註記下加一則註記，修訂表加 S35，tasks 的 T022 加一則註記。

還沒有實作。seal 的內容是交付紀錄，交付紀錄要 `deliver()` 的摘要，而匯出還沒有接上 `deliver()`（裁定 18：那一步與回答畫面一起合併）。所以非 bundle 的 seal 跟 T014 一起做；這是協調者排的順序，不是裁定。

## 10. 裁定 26：規格 077 的 Q23，bundle 的 seal 也帶交付紀錄

### 背景

裁定 25（§9）只回答了非 bundle 格式要不要寫 seal 列。FR-113 第 3 項同時要 bundle「用它既有的 seal 列」帶交付紀錄（`delivery` 欄）。這也是鏈上的新內容（tasks T022 的 S19 註記第 5 點：「seal 多一個欄位」），§9 把它列為之後單獨問。

**今天的行為，讀自程式碼、沒有執行**：

- bundle 的 seal 記 `exportId`、`bundleVersion`、`manifestSha256`、`events`（列數、位元組數、雜湊、最後一列的雜湊）與 `description`（`src/core/bundle-export.ts:950-958`），不記交付紀錄。
- seal 的資料有不在 `SEAL_DATA_KEYS` 裡的欄位時，兩個 verifier 都回「不支援」、不檢查 seal（`src/core/bundle-verify.ts:66`、`:319-323`；`tools/redlog-verify.py:493`、`:1097-1101`）。向量測試（`test/evidence-vectors.test.ts`）釘了「未知的 seal 版本」與「manifest 的未知欄位」，沒有釘「seal 的未知欄位」。
- 每個 bundle 都複製一份 `redlog-verify.py`（`bundle-export.ts:717-720`），打包時也帶著它（`electron-builder.yml:38-39`）。

### 擁有者的回覆

協調者在回合結尾問的原文（#1023 開了之後，14:53 之後）：

> **下一題 Q23**：bundle 的 seal 今天只記事件數與 manifest 的雜湊，不記交付紀錄。以下是我讀程式碼得到的，沒有實際執行：
> - seal 出現兩個 verifier 不認得的欄位時，兩個都會回「不支援」，不檢查 seal。
> - 所以 seal 加 `delivery` 欄，兩個 verifier 必須在同一個修改裡一起更新。
> - 加了之後做的 bundle，拿舊版 RedLog 驗會得到「不支援」。bundle 自帶的驗證腳本是新的，不受影響。
>
> 另一個做法是把交付紀錄放進 bundle 的 manifest。manifest 有被 seal 的雜湊封住，但專案的鏈上就只剩那個雜湊，看不到紀錄內容。
>
> 我建議「seal 也帶」：這樣每一種格式的交付紀錄，都能直接在專案自己的鏈上讀到，讀法也只有一種。
>
> bundle 的交付紀錄要「seal 也帶」，還是「放在 manifest」？

下一步方塊的問題是「bundle 既有的 seal 也要多帶 delivery 欄嗎？」，兩個按鈕是「seal 也帶」與「放在 manifest」。

擁有者回覆（15:40 之前）：「seal 也帶」。

問題的第一句「只記事件數與 manifest 的雜湊」是簡化：seal 還記事件的位元組數、雜湊與最後一列的雜湊（見上）。「bundle 自帶的驗證腳本」這一點，協調者在問之後、記錄之前回頭查過打包設定（上面第三點）。

| # | 裁定 | 來源 |
|---|---|---|
| 26 | 規格 077 Q23 選 (A)：bundle 既有的 seal 列也帶交付紀錄（`delivery` 欄），照 FR-113 第 3 項 | 擁有者，對 Q23 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- bundle 的 seal 多一個 `delivery` 欄，內容與非 bundle 的 seal 相同（FR-113 第 3 項的 `DeliveryRecord`）。兩個 verifier 的 `SEAL_DATA_KEYS` 在同一個修改裡加入它，並有一個測試用新的 seal 跑兩個 verifier（T022 的 S19 註記第 1 點）。
- 加了之後做的 bundle，用不認得這個欄位的舊版 RedLog 驗，結果是「不支援」。擁有者在問題裡看到這一點後選了 (A)。

不涵蓋，照舊：

- **manifest 的計數**：T022 的 S19 註記第 2 點，Phase 1 的 bundle 把計數放在 manifest 既有的 `exportPlan.counts`，給對話框數字對 bundle 的比對讀。這一點不變。
- **`sealVersion` 要不要升**：問題沒有問。實作時照 FR-113 與 plan 的寫法決定，寫進那次修改的紀錄。
- **`/api/export/*`、CLI 匯出、Exporter 批次**：§9 列為之後單獨問，這一題也沒有問。

### 怎麼做的

這一次只改紀錄，加進 #1023：spec 新增 Q23 的列並記上裁定，FR-113 的註記下再加一則，修訂表加 S36，tasks 的 T022 加一則註記。

還沒有實作，理由與 §9 相同：交付紀錄要 `deliver()` 的摘要，匯出跟 T014 一起接上 `deliver()`。

## 11. 裁定 27：規格 077 的 Q24，SC-003 的門檻照第一次量測調整

### 背景

plan D15 的「量測」（修訂 S9）寫「門檻是否需要調整由 T030 的第一次量測決定並記在本節」。R23（Q6 (B)）寫範圍外的 DNS 列改為待確認、依主機分組詢問，「代價（匯出時要回答的組變多）由擁有者接受」。R23 沒有說第一次匯出的門檻 30 要不要算這些組。

T030 的樣本是合成的：`test/fixtures/delivery/generate-engagement-a.mjs` 產生第一天 2,000 列、第二天 500 列。組成（每種模板的數量、哪些程式同時用在工作與雜事、瀏覽哪些網站）由協調者在量測之前寫進給寫入者的任務說明，並且告訴寫入者不可以為了門檻改組成。每一列都經過真正的 `ingest()` 與 `questionGroups`，操作者用 D15 的方式模擬：每組依多數標註回答，「以後一律」用組的鍵模擬（規則是 T033，還不存在）。

第一次量測（寫入者量的；協調者用腳本自己重跑一次，數字相同，腳本的退出碼是 1）：

| 數字 | 量到 | SC-003 |
|---|---|---|
| 第一次匯出的問題數 | 42：`cmd:` 20 組、`host:` 17 組（都只含範圍外的 DNS 列）、`ai:` 3 組、`kind:` 2 組 | ≤ 30 |
| 第二次匯出的新問題數 | 6：`ai:s-work-3`、`cmd:responder`、四個新網域的 `host:` 組 | ≤ 10 |
| 分錯的列 | 50：`cmd:python3` 20、`cmd:cat` 14、`cmd:vim` 14、`ai:s-work-1` 2。照多數回答，22 列標「不納入」被交付，28 列標「交付」被扣下 | ≤ 20 |

### 擁有者的回覆

協調者用問題框問的原文（18:00 前後）：

> T030 第一次量測（我在量測前定好的合成樣本，2,000＋500 列）：第一次匯出 42 個問題（SC-003 門檻 30；其中 17 組是範圍外 DNS 的 host: 組，就是 R23 你接受的「組變多」，不算它們是 25）；第二次 6（門檻 10，通過）；分錯 50 列（門檻 20；48 列來自 python3、cat、vim 同時用在工作與雜事，2 列是 AI 工作階段裡的一則私人提問；50 列裡 22 列標「不納入」卻被交付，28 列標「交付」卻被扣下）。SC-003 的門檻怎麼處理？

三個選項：

- 「DNS 組不計，分錯標紅（建議）」：第一次的門檻不計只含範圍外 DNS 列的 `host:` 組（R23 已接受的代價），量到 25，綠；DNS 組數另外印出來。分錯維持 ≤ 20，測試標 `it.fails`，tasks.md 加一個降低分錯的任務。情境：開了 DNS 擷取的操作者照樣看到 42 題，但 CI 只在「非 DNS 的分組」變差時擋。
- 「兩個都維持，標紅」：第一次 ≤ 30、分錯 ≤ 20 都不動，測試標 `it.fails`，加任務同時降低 DNS 組數與分錯。情境：R23 的「每個網域一組」要重新設計，才能讓開 DNS 擷取的專案第一次 ≤ 30 題。
- 「改成量到的數字」：SC-003 改成護欄：第一次 ≤ 42、第二次 ≤ 10、分錯 ≤ 50，測試綠，CI 只擋變差。情境：今天每次匯出會有 22 列私人內容因為多數決被交付，這個數字被接受為基準。

擁有者回覆：「DNS 組不計，分錯標紅」。

問題裡的「不算它們是 25」是協調者在問之前算的（42 − 17）。改好的測試自己數「每一列都是 `dns` 列的組」，量到的數字記在 `verification.md` 的切片 14。

| # | 裁定 | 來源 |
|---|---|---|
| 27 | 規格 077 Q24 選第一項：SC-003 第一次匯出的門檻 30 不計每一列都是 `dns` 列的組，那些組的數目另外印出；第二次匯出的門檻不變；分錯的門檻 20 不變，案例標 `it.fails`，等新任務 T104 | 擁有者，對 Q24 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- 第一次匯出的數字：只在算門檻時不計 DNS 組。腳本印出不計的組數與含它們的總數，紀錄照實寫 42。
- 分錯：門檻仍是 20 列，測試用 `it.fails('T104: …')` 寫下今天的 50 列。T104 做到之後，那一案會從「預期失敗」變成失敗，強迫改回一般案例。

不涵蓋，照舊：

- **第二次匯出**：選項只說第一次。第二次的 6 個新問題裡有 4 個是 DNS 組，照舊算進去；門檻 10 仍然通過。
- **T104 怎麼做**：沒有問。任務只寫目標（同一個樣本上分錯 ≤ 20）與量到的成因；分組怎麼改要另外設計，改動會讓 FR-025 的鍵不同，屆時再問。
- **R23 的分組方式**：選第二項才會動它，擁有者沒有選。

### 怎麼做的

測試 `test/delivery/question-measure.test.ts` 一次量測、兩個案例：第一次（不計 DNS 組）與第二次的門檻是一般案例；分錯是 `it.fails`，標 T104。腳本 `scripts/measure-delivery-questions.mjs` 印出三個數字與不計的 DNS 組數。spec 加 Q24、SC-003 下加註記、修訂 S40；plan D15 記下第一次量測；tasks 的 T030 打勾、新增 T104、Phase 2 的 Gate 加註記。

## 12. 裁定 28：規格 077 的 Q25，切換時檢查器的「不匯出」開關改寫交付註記

### 背景

裁定 18 讓匯出與 API 讀取改接 `deliver()` 的那一步（T014–T017）與回答畫面（T031、T032）一起合併。切換之後，交付只讀鏈上的 `system:delivery_mark`（裁定 17）。

協調者在切片時讀程式（沒有執行）看到：時間軸檢查器的「不匯出」開關（`src/renderer/src/components/Timeline.tsx:3138`，`TimelineEventInspector` 的 `onToggleDoNotExport`）經 IPC `events:toggleDoNotExport` 寫的是 `do_not_export` 側表，讀的是 `events:isDoNotExport`；`writeDeliveryMark` 在 `src/` 裡沒有任何呼叫者。所以照 tasks 的範圍切換，這個開關會留著，但對匯出不再有作用。T018（活動紀錄的鍵、右鍵選單、列上符號）與 T020（刪除側表）都不在裁定 18 的「一起合併」裡。

### 擁有者的回覆

協調者用問題框問的原文（18:49 前後）：

> 切換之後，匯出只讀鏈上的 delivery_mark。時間軸檢查器的「不匯出」開關今天寫的是 do_not_export 側表（我讀 Timeline.tsx:3138 得知，沒有執行），所以切換後它不再影響匯出，側表裡既有的標記也不會搬過去。整合分支要怎麼處理這個開關？

三個選項：

- 「改寫註記，側表刪掉（建議）」：開關改成寫 delivery_mark（開＝不交付，關＝撤回），同一次合併刪掉側表與它的兩個 IPC（T020 的交付側）。T018 的快捷鍵、右鍵選單、列上符號之後再做。
- 「整個 T018 一起做」：快捷鍵、右鍵選單、列上的「不交付」符號、閱讀器第一行都做完，再合併。合併時間會往後延。
- 「照原樣合併」：開關暫時失效，等 T018 再接上。合併後到 T018 之前，標「不匯出」對匯出沒有作用。

擁有者回覆：「改寫註記，側表刪掉」。

| # | 裁定 | 來源 |
|---|---|---|
| 28 | 規格 077 Q25 選第一項：切換的那一次合併裡，檢查器的「不匯出」開關改成寫 `system:delivery_mark`（開＝不交付，關＝撤回），`do_not_export` 側表、`db/do-not-export.ts` 與 IPC `events:toggleDoNotExport`、`events:isDoNotExport` 在同一次合併刪除；側表裡既有的標記不搬 | 擁有者，對 Q25 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- **檢查器的那一個開關**：留在原位，改寫註記。單位照 FR-008（一筆操作）；開關顯示的狀態由交付狀態決定，不再讀側表。
- **側表與它的兩個 IPC**：與切換同一次合併刪除。交付這一側的其他讀者（`export-planning.ts`、`bundle-export.ts`、`data-export.ts`、`api-server.ts` 的 `getDoNotExportIds`）本來就由 T014–T016 改掉。
- **既有的標記**：不搬。選項的問題裡寫了「不會搬過去」，擁有者選了這一項。

不涵蓋，照舊：

- **T018 的其餘部分**：活動紀錄的鍵、右鍵選單的選取延伸、列上的符號、閱讀器第一行、目標頁的符號。照 tasks 之後做。
- **T020 的其餘部分**：`scope.personalDomains` 設定鍵與規格 021 的檢視篩選（T020 的 S19 註記：問過擁有者之前不刪），以及開關之外的 i18n 鍵。
- **開關的文字**：這一題沒有問改不改字。

### 怎麼做的

整合分支 `feat/077-delivery-switch` 的切片 D7（PLAN §90）。spec 加 Q25 與修訂 S41；tasks 的 T018、T020 各加一則註記。

## 13. 裁定 29：規格 077 的 Q26，經 API 的匯出也在鏈上寫交付紀錄

### 背景

裁定 25（§9）與 26（§10）讓 app 的匯出在鏈上留交付紀錄：json、ndjson、timeline、HAR 各寫一列 `system:export_sealed`，bundle 的 seal 帶 `delivery` 欄。兩個裁定都把 `/api/export/*`、CLI 匯出、Exporter 批次列為之後單獨問。切換分支的切片 D4（`fdd7f550`）照這個範圍做：經 API 的兩個匯出沒有動。

**今天的行為，讀自程式碼、沒有執行**（`feat/077-delivery-switch@fdd7f550`）：

- `GET /api/export/har`（`src/core/api-server.ts:539`）在記憶體裡組出整份 HAR，放進回應本文，不寫檔、不寫任何列。
- `POST /api/export/bundle`（`:823`）在專案目錄寫一份 bundle，它的 seal 不帶 `delivery`（D4 只給計畫匯出的 bundle 加上）。
- CLI 唯一的匯出子指令 `export bundle` 呼叫 `POST /api/export/bundle`（`cli/redlog-cli.js:434`）。CLI 的請求只帶 `Authorization` 與 `Content-Type`（`:60-68`），伺服器分不出它與其他 API 呼叫者。
- Exporter 批次是 Phase 8 的東西，今天不存在。

### 擁有者的回覆

協調者在回合結尾問的原文（推送 `fdd7f550` 之後，22:08 前後）。下一步方塊的問題是：

> 經 API 的匯出（/api/export/bundle、/api/export/har，CLI 也走這裡）也要在鏈上寫交付紀錄嗎？

兩個按鈕是「照 FR-113 上鏈」與「只放在回應裡」。回合最後一段的同一題：

> 經 API 的匯出（`/api/export/bundle`、`/api/export/har`，CLI 的匯出也走這裡）也要在鏈上寫交付紀錄嗎？可以照 FR-113 上鏈（我建議這個），或只把紀錄放在 API 的回應裡、不上鏈。

同一段前面寫了 Exporter 批次還沒做（Phase 8），這次先不談。

擁有者回覆（23:31 之前）：「照 FR-113 上鏈」。

| # | 裁定 | 來源 |
|---|---|---|
| 29 | 規格 077 Q26 選 (A)：`/api/export/bundle` 與 `/api/export/har` 照 FR-113 第 3 項在鏈上寫交付紀錄；CLI 的 `export bundle` 經前者，一併涵蓋 | 擁有者，對 Q26 的回覆 |

### 這個裁定涵蓋什麼（協調者的讀法）

涵蓋：

- **`POST /api/export/bundle`**：它的 seal 帶 `delivery` 欄，與計畫匯出的 bundle 相同（裁定 26）。
- **`GET /api/export/har`**：每次回應寫一列 `system:export_sealed`，帶 `delivery`。FR-113 的 S19 註記 (a) 的順序套到回應上：HAR 組好、算出雜湊 → seal 上鏈 → 回應送出。seal 寫不進去，回應是錯誤，HAR 不送出；送出失敗時 seal 留著。`artifactSha256` 是回應本文的雜湊。
- **CLI 的 `export bundle`**：經 `POST /api/export/bundle`，同一列 seal。

協調者自己定的，不是裁定：

- **`destination` 一律是 `'api'`**。伺服器分不出 CLI 與其他呼叫者（見上）；要分就得讓 CLI 自報身分，那是新的介面，這一題沒有問。D4 在型別裡留的 `'cli'` 沒有任何程式會產生，在 D5 刪掉。
- **`GET /api/export/har` 是一個會寫鏈的 GET**。plan D24 說讀取不上鏈，是因為讀取可以每秒數次；這條路由在 FR-113 的「產生檔案的交付」那一句裡，照 FR-113 上鏈。腳本若反覆呼叫它，每次都多一列。

不涵蓋，照舊：

- **串流式的讀取**：`GET /api/events`、`/api/events/search`、`/api/http-body/:sha`、`POST /api/terminal/replay`。FR-113 第 3 項與 plan D24 已寫明：回應帶 `delivery` 的 `basis` 與 `result`，不逐次上鏈。這一題沒有問它們。
- **Exporter 批次**：Phase 8，今天不存在。到時候照 FR-113 再對一次裁定依據。

### 怎麼做的

這一次只改紀錄：spec 新增 Q26 的列並記上裁定，FR-113 的註記下再加一則，修訂表加 S42，tasks 的 T016、T022 各加一則註記。實作在整合分支的切片 D5（T016）。
