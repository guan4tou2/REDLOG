# 重新匯出：來源區段（B2d-4）

本檔是 MASTER-BACKLOG C3.2「重新匯出含來源遮蔽列的紀錄包」（B2d-4）與「verifier：重新匯出的紀錄包要顯示來源的遮蔽政策」的設計。程式在 `src/core/bundle-import/reexport.ts`、`src/core/bundle-verify.ts` 與 `tools/redlog-verify.py`。

## 問題

B2d-1 的重新匯出丟掉來源在邊界之後的三列（transcript approval、redaction row、seal），改由重新匯出者的 seal 為整份包作保。來源的 seal 以來源的金鑰為三樣東西作保，丟掉 seal 後就沒有人能作保：

1. 來源的遮蔽列（redacted row）：它的 hash 與簽章涵蓋來源沒有交付的位元組。交付的內容只由來源 seal 的 `events.sha256`（邊界前所有位元組的 digest）作保。
2. 來源的 logged 列：只由來源 manifest 的 `tiers.loggedDigest` 作保，而 manifest 由 seal 的 `manifestSha256` 作保。
3. stub 與交付紀錄：由 seal 的 `delivery`（`stubIdsSha256`、withheld 筆數）作保。

所以 B2d-1 拒絕含遮蔽列的來源（`source-redacted`），不帶 logged 列，並把 stub 與交付紀錄標成來源的聲明。

## 做法：來源區段

每一份重新匯出都把來源的匯出原樣帶著，當作一個來源區段：

```
events.jsonl
  第 1..N 行    來源的鏈位置（完整列與 stub），來源寫的位元組
  第 N+1..K 行  來源邊界之後的列：approval（有才有）、redaction row（有才有）、seal
  第 K+1 行     重新匯出者的 provenance 列（system:bundle_reexported），prev_hash = 第 N 個位置的 hash
  之後          重新匯出者的 redaction row（有才有）、seal
events_logged.jsonl   來源的檔案逐位元組複製，或空檔（見「logged 列」）
source/manifest.json  來源的 manifest.json，逐位元組
manifest.json         多一個欄位 source: { "manifest": "source/manifest.json", "lines": K }
```

`source` 宣告只有這兩個成員。其餘都由 verifier 從檔案推得，不由重新匯出者宣告。

### 每把金鑰作保的範圍

| 內容 | 作保的金鑰 | verifier 檢查什麼 |
|---|---|---|
| 來源沒有遮蔽的列 | 該列 operator 的金鑰（來源的） | 該列的 hash 與簽章，與現在相同 |
| 來源的遮蔽列 | 來源 seal 的簽署者 | 來源 seal 的 `events.bytes` 與 `events.sha256` 對第 1..K-1 行的位元組；來源 redaction row 的每一項對交付的值 |
| 來源的 redaction row、approval、seal | 各自 operator 的金鑰（來源的） | 各列的 hash 與簽章；不檢查與前一列的連結（與它們在來源包裡時相同） |
| stub、withheld 筆數 | 來源 seal 的簽署者 | 第 1..N 行的 stub 對來源 seal 的 `delivery.result.stubIdsSha256` 與 withheld 筆數，以及來源 manifest 的 `withheld` |
| 來源的 logged 列 | 來源 seal 的簽署者 | `events_logged.jsonl` 的 sha256 與 bytes 等於來源 manifest `files` 中的那一項；來源 manifest 由來源 seal 的 `manifestSha256` 作保 |
| 來源 manifest | 來源 seal 的簽署者 | `sealedManifestDigest(source/manifest.json)` 等於來源 seal 的 `manifestSha256` |
| 重新匯出者改過的列、provenance 列、外層 manifest、外層 seal | 重新匯出者的金鑰 | 與一般 v5 包相同 |

本機金鑰從不為來源的遮蔽列、logged 列、stub 或交付紀錄作保：外層的 redaction row 只宣告重新匯出者自己的改動，外層 manifest 不寫 `tiers.loggedDigest`。

### 遮罩與「原樣帶出」的衝突

來源 seal 的 `events.sha256` 是邊界前所有位元組的單一 digest，`loggedDigest` 也是單一 digest。只要改了其中一個位元組，來源的金鑰就不再為其中任何一列作保。共用的交付遮罩（`deliveryRedactionPolicy`＋`storedBodyDeliveryMask`，SECURITY.md：不另做遮罩）仍套用到每一列。結果分三種：

1. **來源有 redaction row**：所有列必須原樣帶出。遮罩改到任何一列（鏈上或 logged）時拒絕，代碼 `source-sealed-masked`。這種列只有來源 seal 能作保；改了就只剩本機金鑰，正是 B2d-1 要防的情況。
2. **來源沒有 redaction row，遮罩改到鏈上的列**：照 B2d-1／B2d-3 遮蔽，外層 redaction row 宣告。來源 seal 的 `events.sha256` 與 `events.bytes` 因此不再相符，verifier 不檢查這兩項，並印出一行說明；`events.count`、`events.headHash`、`manifestSha256`、`delivery` 照常檢查。這種來源的每一列都有自己的 hash 與簽章，沒有一列只靠 prefix digest。
3. **遮罩改到 logged 列**（且來源沒有 redaction row）：logged 列整批不帶，與 B2d-1 相同。`events_logged.jsonl` 為空檔，外層 manifest 的 `withheld.logged.operatorExcluded` 加上來源的 logged 筆數。

verifier 依外層 redaction row 判斷模式，不讀重新匯出者的宣告：

- 外層 redaction row 只能指向第 1..N 行的完整列。指向 stub、來源邊界後的列或 logged 列都算失敗。
- 外層 redaction row 指向第 1..N 行的任何一列時，來源不得有 redaction row；有就失敗。
- 否則第 1..K-1 行必須是來源 seal 封存的位元組。

### logged 列

- `events_logged.jsonl` 有列：必須是來源檔案逐位元組的複本（sha256 與 bytes 等於來源 manifest 的那一項）。外層 manifest 的 `tiers.logged` 等於列數，`withheld.logged` 等於來源的。
- 空檔：外層 `withheld.logged` 等於來源的 `withheld.logged`，`operatorExcluded` 再加上來源 manifest 的 `tiers.logged`。
- 只由 logged 列引用的附件，logged 列帶出時隨著帶出（B2d-1 的「被引用才帶」規則不變）；logged 列不帶時計入 `uncarriedFiles`，與 B2d-1 相同。
- 來源 redaction row 指向 logged 列時，該項對帶出的 logged 列檢查。依上一節第 1 點，這時 logged 列一定原樣帶出。

### 偽造的來源列如何被抓到

情境：來源寫一列冒稱本機 operator（`operator_id` 等於重新匯出者），自己把它遮蔽，再交給本機。

- 這一列的 hash 與簽章不被檢查（它是遮蔽列）。它交付的內容由來源 seal 作保，來源 seal 由來源的金鑰簽署。
- verifier 把它算進「來源遮蔽的列」，在來源那一行印出來源 seal 的 operator 與金鑰指紋。外層的「Redacted」行與重新匯出者的簽章都不涵蓋它。
- 來源若把自己的 seal 寫成本機 operator：seal 的簽章以 operators.json 中本機 operator 的金鑰檢查，失敗。來源的 operators.json 若以另一把金鑰列出本機 operator，重新匯出以 `signer-conflict` 拒絕（B2d-1 的規則，不變）。
- 匯入後才竄改：改來源的遮蔽列，來源 seal 的 `events.sha256` 不符；改來源 redaction row，它自己的 hash 與簽章不符；改 logged 列，sha256 不等於來源 manifest 的那一項；換 `source/manifest.json`，`manifestSha256` 不符。即使竄改者用本機金鑰重新封存外層，這幾項仍然失敗。

### 重新匯出者能不能藏起自己改過的東西

- 改第 1..N 行的列而不宣告：有簽章的列，hash 不符；來源的遮蔽列，`events.sha256` 不符。
- 宣告改了來源的遮蔽列：來源有 redaction row 時，外層 redaction row 不得指向第 1..N 行。
- 移走來源邊界後的列，假裝沒有來源區段：外層 manifest 的 `source` 由外層 seal 作保；拿掉 `source`，來源的遮蔽列就是未宣告的改動，hash 不符。
- 少帶 logged 列卻說帶了：sha256 不符。少帶並宣告 withheld：這是重新匯出者具名的宣告，verifier 印成「withheld by the re-exporter」。
- 惡意的重新匯出者永遠可以用自己的金鑰做一份全新的包。它做不到的是讓某列讀起來由來源的金鑰作保。verifier 印出每把金鑰的指紋，收件者要與 operator 另外核對，與現在相同。

### 兩個 verifier 的檢查順序

兩個 verifier 都依同一順序，失敗都是 exit 1（`failed`），只有來源 manifest 含 verifier 不認得的欄位時是 exit 2（`malformed`，UNSUPPORTED）：

1. 讀外層 manifest 的 `source`：只有 `manifest`（固定為 `source/manifest.json`）與 `lines`（正整數，不超過 `tiers.chained`）。evidence 必須是 `complete-chain`，不是 projection。
2. 讀 `source/manifest.json`（不經連結）：物件、`bundleVersion` 為 5、只含 v5 欄位（不含 `source`：只支援一層）、`seal.exportId` 為字串。
3. 第 K 行是 `system:export_sealed`，`exportId` 等於來源 manifest 的 seal。第 K-1 行若是同一 export 的 redaction row，依 `readRedactionRecord` 讀；再前一行若是同一 export 的 approval，記下。N = K 減去這幾列。
4. 走鏈時，這幾列不檢查連結、不當 stub、不更新前一列的 hash；檢查 hash 與簽章。來源 redaction row 指向的列與外層 redaction row 指向的列一樣不檢查 hash 與簽章。第 K+1 行的 `prev_hash` 必須等於第 N 個位置的 hash。
5. 走完後檢查來源 seal：seal 欄位與 delivery 版本規則與外層相同；`bundleVersion`；`manifestSha256`；`events.count` 等於 N；`events.headHash` 等於第 N 個位置的 hash；`events.bytes`、`events.sha256`（模式 1 必查；模式 2 不查並印出一行）；`delivery.result` 的 withheld 與 `stubIdsSha256` 對第 1..N 行的 stub。
6. 來源 manifest：`tiers.chained` 等於 K；`chainHead` 等於 `sha256(第 N 個位置的 hash + N)`、`eventCount` 等於 N；`redacted.rows` 等於來源 redaction row 指向的列數；`withheld.chained` 等於 stub 筆數。
7. 來源 redaction row 的每一項對交付的列（第 1..N 行或 logged 列）以 `redactionEntryProblem` 檢查。
8. logged 列與外層 withheld 依「logged 列」一節。外層 manifest 不得有 `tiers.loggedDigest`。

### verifier 印出的內容

在既有的 Withheld／Redacted 行之後，兩個 verifier 印出相同文字（Python 每行前綴 `Source           : `；TS 放在 `verdict.source.lines`）：

```
sealed by <operator> sha256:<指紋>（或 unsigned）, export <exportId>; checked with the source's key
<N> chain positions, <S> withheld placeholders; <R> rows redacted by policy <policyVersion>（或 no row redacted）
<L> logged rows carried as the source sealed them（或 <L> logged rows withheld by the re-exporter）
the re-export changed <M> of the source's rows, so the source's seal is not checked against the bytes before it（只在模式 2）
```

外層的 `Redacted` 行只算重新匯出者的 redaction row，與來源的分開。`withheld` 行仍是外層的合計（含重新匯出者扣下的 logged 列）。

## 格式版本與相容

- `bundleVersion` 維持 5；不升版。新增的只有外層 manifest 的 `source` 欄位、`source/manifest.json` 檔與鏈中段的來源邊界列。
- **舊 verifier 讀新的重新匯出包**：v5 verifier 遇到不認得的 manifest 欄位會拒絕（`UNSUPPORTED: manifest field(s) this verifier does not understand: source; nothing was verified`，exit 2）。不會把合法的包誤判為竄改（exit 1）。包內附的 `redlog-verify.py` 一律是寫出它的 app 的版本。
- **新 verifier 讀舊的包**：沒有 `source` 欄位的包走原本的路徑，每一項檢查不變。B2d-1 寫出的重新匯出包沒有 `source`，照舊驗證。
- 新版 app 匯入舊版 app 做的重新匯出包，照舊；舊版 app 匯入新的重新匯出包，以上述 UNSUPPORTED 拒絕。

## 限制與重新評估

- **只支援一層**：來源本身是含來源區段的重新匯出包時，拒絕重新匯出（`source-nested`；匯出前的預檢就看得到）。B2d-1 寫出的重新匯出包沒有來源區段，仍可重新匯出。要支援多層，verifier 要對每一層做上述檢查，留待需要時再做。
- **`source-inexact` 重新評估**：來源區段的列一律以來源的文字原樣寫出，不重新序列化，所以含超過 2^53 的整數或孤立 surrogate、而遮罩沒有改到的列，本來就照樣帶出。只有遮罩要改、必須重新序列化的列會遇到 JS 無法精確保存的值；這與來源區段無關，拒絕（`source-inexact`）維持不變。
- **邊界後的列與來源 manifest 不經遮罩**：它們是匯出的中繼資料（id、筆數、digest、政策版本、檔案路徑、主機名稱），與一般匯出自己的 seal、redaction row 與 manifest 相同，不經遮罩；列的欄位（`hostname`、`engagement_id`）在一般匯出也不經遮罩。它們必須逐位元組保留，來源的金鑰才能作保。
- AI 的原始 transcript 仍不帶出（B2d-1）。來源的 approval 列留在鏈中，作為來源 seal 涵蓋的位元組；外層 manifest 不列 `rawAgentTranscripts`。
- `REEXPORT_VERSION` 改為 3。provenance 列的 `source.logged.carried` 依實際結果寫 true 或 false。

## 介面與文件

- 重新匯出對話框（en、zh-TW）：logged 列的說明改為「遮罩沒有改到時原樣帶出，改到時整批不帶」；遮罩說明中「stub 與交付紀錄是來源的聲明」改為「由來源的 seal 作保，兩個 verifier 以來源的金鑰檢查」。拒絕訊息：刪除 `source-redacted`，新增 `source-sealed-masked` 與 `source-nested`。預檢（`blocked`）改為只回報 `source-nested`。
- 紀錄包內的 README.md 與 provenance 列的說明（`REEXPORT_NOTE`）改寫成上述做法。
- 紀錄包檢視的 banner 不變：它顯示的是匯入時的 verdict、簽署者、stub 筆數與 logged 扣留筆數，這些在新格式下意思不變。
- `docs/RELEASE-v0.20.0-rc.4.md` 是歷史，不改；改以 `changelog.d/` 片段記錄。
