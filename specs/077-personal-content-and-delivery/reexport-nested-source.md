# 重新匯出：來源區段（B2d-4）

本檔是 MASTER-BACKLOG C3.2「重新匯出含來源遮蔽列的紀錄包」（B2d-4）與「verifier：重新匯出的紀錄包要顯示來源的遮蔽政策」的設計。程式在 `src/core/bundle-import/reexport.ts`、`src/core/bundle-verify.ts` 與 `tools/redlog-verify.py`。

**狀態：擁有者 2026-12-30 選了 A（見「格式版本」）。** 第一版經過一次對抗式審查，本版已依審查的發現修改（見文末）。

## 問題

B2d-1 的重新匯出丟掉來源在邊界之後的三列（transcript approval、redaction row、seal），改由重新匯出者的 seal 為整份包作保。來源的 seal 以來源的金鑰為三樣東西作保，丟掉 seal 後就沒有人能作保：

1. 來源的遮蔽列（redacted row）：它的 hash 與簽章涵蓋來源沒有交付的位元組。交付的內容只由來源 seal 的 `events.sha256`（邊界前所有位元組的 digest）作保。
2. 來源的 logged 列：只由來源 manifest 的 `tiers.loggedDigest` 與 `files` 作保，而 manifest 由 seal 的 `manifestSha256` 作保。
3. stub 與交付紀錄：stub 的 id 與各原因的筆數由 seal 的 `delivery`（`stubIdsSha256`、withheld 筆數）作保；每個 stub 是哪個原因，只由 `events.sha256` 作保（原因不在任何 hash 內）。

所以 B2d-1 拒絕含遮蔽列的來源（`source-redacted`），不帶 logged 列，並把 stub 與交付紀錄標成來源的聲明。

## 做法：來源區段

每一份重新匯出都把來源的匯出原樣帶著，當作一個來源區段：

```
events.jsonl
  第 1..N 行    來源的鏈位置（完整列與 stub），來源檔案的位元組
  第 N+1..K 行  來源邊界之後的列：approval（有才有）、redaction row（有才有）、seal
  第 K+1 行     重新匯出者的 provenance 列（system:bundle_reexported），prev_hash = 第 N 個位置的 hash（N = 0 時為 null）
  之後          重新匯出者的 redaction row（有才有）、seal
events_logged.jsonl   來源的檔案逐位元組複製，或空檔（見「logged 列」）
source/manifest.json  來源的 manifest.json，逐位元組；列在外層 manifest 的 files
manifest.json         bundleVersion 6，多一個欄位 source: { "manifest": "source/manifest.json", "lines": K }
```

`source` 宣告只有這兩個成員，`lines` 是正整數且小於外層 `tiers.chained`。其餘都由 verifier 從檔案推得，不由重新匯出者宣告。provenance 列的 `source.logged.carried` 等欄位是重新匯出者的說明，verifier 不讀。

寫出時，第 1..K 行是來源 `events.jsonl` 的原始位元組（模式 1 整段複製，寫完比對來源 manifest 的 `events.jsonl` digest，不符就以 `view-changed` 拒絕；模式 2 只有被遮蔽的列改寫）。

### 每把金鑰作保的範圍

| 內容 | 作保者 | verifier 檢查什麼 |
|---|---|---|
| 來源沒有遮蔽的列 | 該列 operator 的金鑰（來源的） | 該列的 hash 與簽章，與現在相同 |
| 來源的遮蔽列 | 來源 seal 的簽署者 | 模式 1 必有：來源 seal 的 `events.bytes`、`events.sha256` 對第 1..K-1 行的位元組；來源 redaction row 每一項對交付的值 |
| 來源的 redaction row、approval、seal | 各自 operator 的金鑰（來源的） | 各列的 hash 與簽章；不檢查與前一列的連結（與它們在來源包裡時相同） |
| stub 的 id 與各原因筆數 | 來源 seal 的簽署者 | 第 1..N 行的 stub 對來源 seal 的 `delivery.result.stubIdsSha256` 與 withheld 筆數，以及來源 manifest 的 `withheld.chained` |
| 每個 stub 的原因 | 模式 1：來源 seal；模式 2：重新匯出者 | 模式 1 由 `events.sha256` 涵蓋；模式 2 不涵蓋，verifier 印出這一點 |
| 來源的 logged 列 | 來源 seal 的簽署者 | `events_logged.jsonl` 的 sha256 與 bytes 等於來源 manifest `files` 中的那一項 |
| 來源 manifest | 來源 seal 的簽署者 | `sealedManifestDigest(source/manifest.json)` 等於來源 seal 的 `manifestSha256`；與外層 manifest 相同的重複鍵檢查 |
| 重新匯出者改過的列、provenance 列、外層 manifest、外層 seal | 重新匯出者的金鑰 | 與一般包相同 |

外層 seal 的 `delivery` 也記下 stub id 與筆數（外層的規則照舊檢查），但它們之所以可信，是因為來源 seal 為它們作保。外層的 redaction row 只宣告重新匯出者自己的改動，外層 manifest 不寫 `tiers.loggedDigest`。本機金鑰不成為來源遮蔽列、logged 列、stub 原因或來源交付紀錄的唯一作保者。

### 遮罩與「原樣帶出」的衝突

來源 seal 的 `events.sha256` 是邊界前所有位元組的單一 digest，logged 檔也只有一個 digest。只要改了其中一個位元組，來源的金鑰就不再為那一段的任何一列作保。共用的交付遮罩（`deliveryRedactionPolicy`＋`storedBodyDeliveryMask`，SECURITY.md：不另做遮罩）仍套用到每一列，兩層都一樣。一列引用的文字 body（B2d-3）若會被遮罩改到，算作這一列被改到。結果分三種：

1. **模式 1：來源有 redaction row。** 所有列原樣帶出。遮罩改到任何一列（鏈上或 logged）時拒絕，代碼 `source-sealed-masked`。這種列只有來源 seal 能作保；改了就只剩本機金鑰，正是 B2d-1 要防的情況。審查者指出：檢視自己的列裡若有來源沒遮到的 loot，也會觸發這個拒絕。這是刻意的：否則那個 loot 會原樣交出去。
2. **模式 2：來源沒有 redaction row，遮罩改到鏈上的列。** 照 B2d-1／B2d-3 遮蔽，外層 redaction row 宣告。來源 seal 的 `events.sha256`、`events.bytes` 不再相符，verifier 不檢查這兩項；`events.count`、`events.headHash`、`manifestSha256`、`delivery` 照常檢查。完整列各有自己的 hash 與簽章。stub 的原因在這個模式下沒有來源作保，verifier 印出一行說明（筆數仍由來源作保）。
3. **遮罩改到 logged 列，且來源沒有 redaction row**：logged 列整批不帶，與 B2d-1 相同（見「logged 列」）。與模式 1、模式 2 都可並存。

verifier 依外層 redaction row 判斷模式，不讀重新匯出者的宣告：

- 外層 redaction row 只能指向第 1..N 行的完整列。指向 stub、來源邊界後的列或 logged 列都失敗。
- 外層 redaction row 指向第 1..N 行的任何一列 → 模式 2；這時來源不得有 redaction row，有就失敗。
- 否則是模式 1 或沒有遮蔽的模式 1：第 1..K-1 行必須是來源 seal 封存的位元組。

### logged 列

- `events_logged.jsonl` 有列：必須是來源檔案逐位元組的複本（sha256 與 bytes 等於來源 manifest 的那一項），列數等於來源 manifest 的 `tiers.logged`。外層 `tiers.logged` 等於列數，外層 `withheld.logged` 等於來源的。
- 空檔：外層 `withheld.logged` 等於來源的 `withheld.logged`，`operatorExcluded` 再加上來源 manifest 的 `tiers.logged`。來源有 redaction row 時不會出現這種情況（模式 1 拒絕）。
- 只由 logged 列引用的附件，logged 列帶出時隨著帶出（「被引用才帶」規則不變）；logged 列不帶時計入 `uncarriedFiles`，與 B2d-1 相同。
- 來源 redaction row 指向 logged 列時，該項對帶出的 logged 列檢查。

### 附件的「bound」由哪個 seal 決定

verifier 把附件分成 bound（引用它的列已驗證）與只對未驗證列相符兩類。現在的規則是「列自己驗證過，或 seal 通過」，seal 指外層。來源區段改成：

- 引用者是有自己 hash 與簽章、驗證通過的列：bound（不變）。
- 引用者是來源的遮蔽列或帶出的 logged 列：來源區段的檢查全部通過時才算 verified，不看外層 seal。
- 引用者是外層 redaction row 指向的列：外層 seal 通過時算 verified（不變）。

來源區段的檢查若失敗，整份包已是 failed；這條規則決定的是兩個 verifier 都要依同一來源判斷，不能讓外層 seal 單獨把來源的列變成 bound。

### 偽造的來源列如何被抓到

情境：來源寫一列冒稱本機 operator（`operator_id` 等於重新匯出者），自己把它遮蔽，再交給本機。

- 這一列的 hash 與簽章不被檢查（它是遮蔽列）。它交付的內容由來源 seal 作保，來源 seal 由來源的金鑰簽署。
- verifier 把它算進「來源遮蔽的列」，在來源那一行印出來源 seal 的 operator 與金鑰指紋。外層的 Redacted 行與重新匯出者的簽章都不涵蓋它。
- 來源若把自己的 seal 寫成本機 operator：seal 的簽章以 operators.json 中本機 operator 的金鑰檢查，失敗。來源的 operators.json 若以另一把金鑰列出本機 operator，重新匯出以 `signer-conflict` 拒絕（B2d-1 的規則，不變）。
- 來源的 redaction row 指向一列 key change：失敗，與外層 redaction row 的規則相同（key change 必須原樣交付）。
- 匯入後才竄改：改來源的遮蔽列，來源 seal 的 `events.sha256` 不符；改來源 redaction row，它自己的 hash 與簽章不符；改 logged 列，sha256 不等於來源 manifest 的那一項；換 `source/manifest.json`，`manifestSha256` 不符。即使竄改者用本機金鑰重新封存外層，這幾項仍然失敗。

### 重新匯出者能不能藏起自己改過的東西

- 改第 1..N 行的列而不宣告：有簽章的列，hash 不符；來源的遮蔽列，`events.sha256` 不符。
- 宣告改了來源的遮蔽列：來源有 redaction row 時，外層 redaction row 不得指向第 1..N 行。
- 在模式 2 對調兩個 stub 的原因：筆數不變，來源 seal 抓不到。verifier 在模式 2 印出「stub 的原因由重新匯出者帶出，只有筆數由來源作保」，不把原因說成來源封存的。
- 拿掉 `source`，假裝沒有來源區段：外層 manifest 由外層 seal 作保；拿掉之後來源邊界後的列就是一般的列，連結斷掉；來源的遮蔽列就是未宣告的改動，hash 不符。
- 少帶 logged 列卻說帶了：sha256 不符。少帶並宣告 withheld：這是重新匯出者具名的宣告，verifier 印成「withheld by the re-exporter」。
- 換成同一條鏈另一次匯出的 seal 與 manifest：`events.count`、`headHash`、`stubIdsSha256` 與 `manifestSha256` 都要對上；模式 1 另有 `events.sha256`。對上的那一份，就是來源真的封存過的內容。
- 惡意的重新匯出者永遠可以用自己的金鑰做一份全新的包。它做不到的是讓某列讀起來由來源的金鑰作保。verifier 印出每把金鑰的指紋，收件者要與 operator 另外核對，與現在相同。

### 兩個 verifier 的檢查順序與 exit code

exit 2（`malformed`，UNSUPPORTED，「nothing was verified」）只有下列情況，兩個 verifier 都在讀到時立即回傳（Python 走 `no_manifest_verdict`），不再繼續檢查：

- 外層 `source` 不是 `{ manifest: "source/manifest.json", lines: <正整數> }`，或 v6 包沒有 `source`；
- `source/manifest.json` 讀不到、不是 JSON 物件、`bundleVersion` 不是 5、含 v5 以外的欄位（含 `source`：只支援一層）；
- 來源 seal 的 `sealVersion`、欄位或 `delivery.v` 不是 verifier 認得的；
- 來源 redaction row 含不認得的欄位。

其餘來源區段的問題都是 exit 1（`failed`），訊息以 `SOURCE ` 開頭，不是 exit 5（seal mismatch）：它們是帶出的證據本身與來源封存的不同。順序：

1. 讀外層 `source`。evidence 必須是 `complete-chain`。
2. 讀 `source/manifest.json`（不經連結），做重複鍵檢查。來源 manifest 的 `files` 中，除了 `events_logged.jsonl`，其他項目不在磁碟上找（外層 manifest 的 `files` 才描述這份包的檔案）。
3. 第 K 行是 `system:export_sealed`，`exportId` 等於來源 manifest 的 seal。第 K-1 行若是同一 export 的 redaction row，依 `readRedactionRecord` 讀；再前一行若是同一 export 的 approval，記下。N = K 減去這幾列。
4. 走鏈時，這幾列不檢查連結、不當 stub、不更新前一列的 hash；檢查 hash 與簽章。來源 redaction row 指向的列不檢查 hash 與簽章。第 K+1 行的 `prev_hash` 必須等於第 N 個位置的 hash。
5. 來源 seal：`bundleVersion` 為 5；`manifestSha256`；`events.count` 等於 N；`events.headHash` 等於第 N 個位置的 hash；模式 1 的 `events.bytes` 等於第 K 行的位元組位置、`events.sha256` 等於其前所有位元組的 digest；`delivery` 的 `exportId` 與 `format`；`delivery.result` 的 withheld 與 `stubIdsSha256` 對第 1..N 行的 stub。
6. 來源 manifest：`tiers.chained` 等於 K；`chainHead` 等於 `sha256(第 N 個位置的 hash + N)`、`eventCount` 等於 N；`redacted.rows` 等於來源 redaction row 指向的列數；`withheld.chained` 等於 stub 筆數。
7. 來源 redaction row 的每一項對交付的列（第 1..N 行或 logged 列）以 `redactionEntryProblem` 檢查。
8. logged 列與外層 withheld 依「logged 列」一節。外層 manifest 不得有 `tiers.loggedDigest`。

外層的計數：外層 seal 的 `events.count` 與外層 `chainHead.eventCount` 都是 K+1（外層 seal 的位元組承諾涵蓋前 K+1 行，與現在的規則相同）。印出的 filtered 行中的「chain positions」是 N+1（不含來源邊界後的列）。

外層 seal 的 `delivery.basis.policyVersion` 寫重新匯出者的政策版本，不沿用來源的；`scopeVersion` 仍是來源的（重新匯出不重新判定範圍）。

### verifier 印出的內容

在既有的 Withheld／Redacted 行之後，兩個 verifier 印出相同文字（Python 每行前綴 `Source           : `；TS 放在 `verdict.source.lines`）：

```
sealed by <operator> sha256:<指紋>, export <exportId>; checked with the source's key
  （來源 seal 沒有簽章時：sealed unsigned, export <exportId>; the operator id <operator> is the source's own claim）
<N> chain positions, <S> withheld placeholders; <R> rows redacted by policy <policyVersion>（或 no row redacted）
<L> logged rows carried as the source sealed them（或 <L> logged rows withheld by the re-exporter）
（只在模式 2）the re-export changed <M> of the source's rows: the source's seal is not checked against the bytes before it, and which reason each withheld placeholder gives is the re-exporter's copy
```

外層的 Redacted 行只算重新匯出者的 redaction row，與來源的分開。Withheld 行仍是外層的合計（含重新匯出者扣下的 logged 列）。

## 格式版本（擁有者 2026-12-30 選了 A）

**決定（2026-12-30，owner chose A）**：含來源區段的重新匯出寫 `bundleVersion` 6；一般匯出仍寫 5；舊 verifier 讀到 v6 以「版本太新」exit 2 停下；v1–v5 照舊驗證；匯入檢視接受 5 與 6。`test/bundle-reexport.test.ts` 以 e6f26b72（v6 之前最後一個 main）的兩個 verifier 驗一份 v6 包，要求兩者都 exit 2。

以下是決定前列出的選項，保留作紀錄。

第一版設計說「維持 v5，舊 verifier 遇到不認得的 manifest 欄位會以 exit 2 拒絕」。審查者實測後證明這對 Python 不成立：`tools/redlog-verify.py` 遇到不認得的 manifest 欄位只記為 unavailable，繼續走鏈；來源 seal 在鏈的中段，provenance 列連到第 N 個位置，於是舊 verifier 回報 `CHAIN BROKEN`、exit 1，把合法的包說成竄改過。TS 的舊 verifier 會以 exit 2 拒絕。

選項：

- **A（建議，已選）：含來源區段的重新匯出寫成 `bundleVersion` 6。** 一般匯出仍寫 5。舊的兩個 verifier 在讀版本時就停下（TS：`bundle version 6 is newer than this verifier understands … nothing was verified`；Python：`unsupported bundle version 6 (supports up to 5)`），都是 exit 2，不檢查任何東西，不會說成竄改。新 verifier 讀 v1–v5 的規則不變；v6 = v5 加上來源區段，`source` 必填。匯入檢視改為接受 5 與 6。代價：
  - 拿舊版 RedLog 或舊包裡附的 `redlog-verify.py` 驗新的重新匯出包，只會得到「版本太新」。每份包都附寫出它的 app 的 verifier，收件者用那一份即可。
  - `BUNDLE_VERSION`（「兩個 verifier 都懂的最新版本」）變成 6，一般匯出改用另一個常數寫 5；Spec 077 與 `docs/audit-trail.md` 要加一節 v6。
- **B：維持 v5。** 舊的 Python verifier 會把每一份新的重新匯出包判成 exit 1（竄改）。不建議。
- **C：不做來源區段。** 維持 B2d-1：含遮蔽列的來源拒絕，logged 列不帶，stub 與交付紀錄是來源的聲明。B2d-4 不做。

產品尚未發行（Spec 077 R8），已存在的 v1–v5 包全部照舊驗證，所以 A 不破壞任何既有的包；它只讓舊 verifier 拒絕一種今天還做不出來的包。

## 限制與重新評估

- **只支援一層**：來源本身是含來源區段的重新匯出包時，拒絕重新匯出（`source-nested`；匯出前的預檢就看得到）。B2d-1 寫出的重新匯出包沒有來源區段，仍可重新匯出。要支援多層，verifier 要對每一層做上述檢查，留待需要時再做。
- **`source-inexact` 重新評估**：來源區段的列一律以來源的位元組寫出，不重新序列化，所以含超過 2^53 的整數或孤立 surrogate、而遮罩沒有改到的列，本來就照樣帶出。只有遮罩要改、必須重新序列化的列會遇到 JS 無法精確保存的值；這與來源區段無關，拒絕（`source-inexact`）維持不變。
- **邊界後的列與來源 manifest 不經遮罩**：它們是匯出的中繼資料（id、筆數、digest、政策版本、檔案路徑、主機名稱），與一般匯出自己的 seal、redaction row 與 manifest 相同，不經遮罩；列的欄位（`hostname`、`engagement_id`）在一般匯出也不經遮罩。它們必須逐位元組保留，來源的金鑰才能作保。
- AI 的原始 transcript 仍不帶出（B2d-1）。來源的 approval 列留在鏈中，作為來源 seal 涵蓋的位元組；外層 manifest 不列 `rawAgentTranscripts`。
- 匯入檢視時，來源邊界後的列與現在一般包自己的 seal、redaction row 一樣存成列；`VerifiedLine.kind` 新增 `source` 標示它們。
- `REEXPORT_VERSION` 改為 3。

## 介面與文件

- 重新匯出對話框（en、zh-TW）：logged 列的說明改為「遮罩沒有改到時原樣帶出，改到時整批不帶」；遮罩說明中「stub 與交付紀錄是來源的聲明」改為「由來源的 seal 作保，兩個 verifier 以來源的金鑰檢查」。拒絕訊息：刪除 `source-redacted`，新增 `source-sealed-masked` 與 `source-nested`。預檢（`blocked`）改為只回報 `source-nested`。
- 紀錄包內的 README.md 與 provenance 列的說明（`REEXPORT_NOTE`）改寫成上述做法。
- 紀錄包檢視的 banner 不變：它顯示匯入時的 verdict、簽署者、stub 筆數與 logged 扣留筆數，這些在新格式下意思不變。
- `docs/RELEASE-v0.20.0-rc.4.md` 是歷史，不改；改以 `changelog.d/` 片段記錄。

## 第一次審查改了什麼

1. 舊 Python verifier 會以 exit 1 判成竄改：改為「待決定」一節，建議 v6。
2. 模式 2 的 stub 原因沒有來源作保：寫明，並由 verifier 印出。
3. 附件的 bound 曾由外層 seal 決定：改由來源區段的檢查決定。
4. filtered 行曾顯示來源的政策：外層 `basis.policyVersion` 改寫重新匯出者的。
5. exit code 不明確：列出所有 exit 2 的情況，其餘一律 exit 1，Python 也立即回傳。
6. 文字 body 的遮罩只套在鏈上的列：改為兩層都套，body 被改到算作該列被改到。
7. 計數、`VerifiedLine.kind`、key change、來源 manifest 的其他檔案：各自寫明。
8. 「逐位元組」與實際檢查不符：`source/manifest.json` 列在外層 files、做重複鍵檢查；第 1..K 行以原始位元組寫出並比對。
9. 小項：外層 seal 的 delivery 也記 stub；provenance 的說明不被檢查；`lines` 小於 `tiers.chained`；N = 0；未簽章的來源 seal 的 operator 是來源的聲明。

## 實作後第二次審查改了什麼

第二次審查只看最終的 diff，並以實際竄改後重新封存外層的方式測試。

1. `source/manifest.json` 遺失、被截短或不是 UTF-8 時，TS 回 exit 2、Python 回 exit 1：兩個 verifier 現在都先對外層 `files` 比對它的 digest，再以嚴格的 UTF-8 讀取；這些情況都是 exit 1（`SOURCE MISMATCH` 或 `SOURCE MANIFEST MALFORMED`）。
2. 來源的 approval 與 redaction row 只以 subtype 與 exportId 辨認，任何金鑰簽的都接受：現在它們必須與來源 seal 同一個 operator、同樣有或沒有簽章，approval 還必須是來源 manifest 的 `rawAgentTranscripts.approvalId` 指名的那一列。把來源的 redaction row 換成 approval、把宣告搬到外層 redaction row 的做法（攻擊 A）有了測試；拿掉 `redacted.rows` 的比對後它仍被擋下。
3. 模式 2 中被改的列，verifier 只核對宣告的欄位，其餘欄位也可能被改：這是 v5 redacted 列本來的界線（plan D9），但在重新匯出時改列的是另一方。verifier 的那一行改為說「那些列的內容與每個 stub 的原因是重新匯出者的聲明」，對話框的說明同步。
4. 「以來源的金鑰檢查」所用的金鑰來自重新匯出者重寫的 `operators.json`：現在 `source/operators.json` 是來源的 operators.json 逐位元組，兩個 verifier 對照來源 manifest 列的 digest，並要求外層 `operators.json` 原樣列出來源的每個 operator。
5. Python 的 provenance 計數漏了來源遮蔽的列；Python 接受布林的 `sealVersion`：都已修正。
