# 系統信任區、獨立 Firefox 與 keychain 的人工驗證清單（2026-12-26）

這份是要在真的 macOS 與 Windows 11 上手動操作的清單，目前還沒有結果。它涵蓋三個已合併的變更。這三個變更的自動化測試都只用 mock，沒有在真的 OS 上執行過：

- #385 path B：把 RedLog 的擷取 CA 安裝到系統信任區，以及取消、未確認與移除。
- #383：RedLog 自己的 Firefox（`user.js`、只在該設定檔裡的 CA、`-no-remote`）。
- #275：獨立設定檔的 Chromium 不會叫出 keychain 提示。

結果寫成另一份有日期的紀錄，並填入本頁的「結果」欄。判讀規則沿用 [rc.4 安裝版人工驗收清單](RC4-SMOKE.md) 的「怎麼記」：每項填 PASS、FAIL 或 NOT TESTED，FAIL 要留下原始畫面或輸出。

| 項目 | 值 |
|---|---|
| 對象 | 包含 #383、#385 與 #275 的安裝版，或從 `main` 建置的版本。把 commit 填在這裡 |
| 平台 | macOS（Apple Silicon）；Windows 11 |
| 用的憑證 | 只用 RedLog 自己的 mitmproxy CA：`~/.mitmproxy/mitmproxy-ca-cert.pem`（Windows 是 `%USERPROFILE%\.mitmproxy\mitmproxy-ca-cert.pem`）。不用其他憑證 |
| 自動化測試涵蓋了什麼 | `test/system-ca-installer.test.ts` 把 `run()` 換成 mock；`test/ci/firefox-isolation.ci.ts` 在 Ubuntu CI 跑真的 Firefox。這兩者都沒有在 macOS 或 Windows 跑過真的 `security`、`osascript`、PowerShell 或信任區 |

## 怎麼做

- 每一步都寫「動作」、「預期」與「復原」。做完一步就照「復原」還原，再做下一步；「復原」寫「留著」的，表示下一步會用到。
- 整份只用一個專門建的測試專案，名稱用 `path-b-check`。最後刪掉這個專案，它的瀏覽器設定檔也會一起刪掉。
- 文件裡的指令都只讀取，不寫入。寫入一律從 RedLog 的畫面操作，因為要驗的就是畫面走的路徑。
- RedLog 的資料夾，本頁寫成 `<userData>`：
  - macOS 通常是 `~/Library/Application Support/RedLog`。
  - Windows 通常是 `%APPDATA%\RedLog`。
  - 不確定時，找 `host-changes/ca-installs.json` 這個檔案所在的位置。
- 安裝紀錄（ledger）是 `<userData>/host-changes/ca-installs.json`。
- 專案資料夾本頁寫成 `~/.redlog/projects/<專案 id>`，Windows 上是 `%USERPROFILE%\.redlog\projects\<專案 id>`。

## 0. 開始前（兩個 OS 都要做）

| # | 動作 | 預期 | 復原 | mac | Win |
|---|---|---|---|---|---|
| 0.1 | 在 RedLog 建立專案 `path-b-check`，並在「設定 ▸ 瀏覽器與 HTTP 擷取」啟動 HTTP 擷取一次 | `~/.mitmproxy/mitmproxy-ca-cert.pem` 存在 | 留著 | | |
| 0.2 | 記下 CA 的 SHA-1。macOS 用 `openssl x509 -in ~/.mitmproxy/mitmproxy-ca-cert.pem -noout -fingerprint -sha1`；Windows 用 PowerShell 跑 `(New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 "$env:USERPROFILE\.mitmproxy\mitmproxy-ca-cert.pem").Thumbprint` | 得到 40 個十六進位字元，後面各步都用這個值比對，本頁寫成 `<SHA1>` | 無 | | |
| 0.3 | 記下基準。macOS 用 `security find-certificate -a -c mitmproxy -Z /Library/Keychains/System.keychain`；Windows 用 `Get-ChildItem Cert:\CurrentUser\Root, Cert:\LocalMachine\Root \| Where-Object Subject -match mitmproxy \| Format-List Subject, Thumbprint, PSParentPath` | 應該沒有任何 mitmproxy 憑證。如果有，把每一張的 SHA-1 記下來：它們不是這次測試造成的，第 9 節會跟這份基準比對 | 無 | | |
| 0.4 | 打開「設定 ▸ 指令與終端 ▸ 這台機器上的變更」 | 沒有系統 CA 的紀錄。如果 `ca-installs.json` 存在，它的 `entries` 是 `[]` | 無 | | |

## 1. macOS：安裝到系統鑰匙圈（#385）

| # | 動作 | 預期 | 復原 | 結果 |
|---|---|---|---|---|
| 1.1 | 「設定 ▸ 瀏覽器與 HTTP 擷取 ▸ 使用你自己的瀏覽器」，按「安裝到系統信任區…」 | 頁面上出現確認區塊，內容有：位置是系統鑰匙圈且只信任 SSL、SHA-1 等於 `<SHA1>`、「接著 macOS 會要求輸入管理員密碼」。這時還沒有出現任何系統對話框 | 按「取消」，或繼續 1.2 | |
| 1.2 | 按「安裝」，在 macOS 的對話框按「取消」 | macOS 的對話框內容是「RedLog wants to trust its capture certificate (SHA-1 `<SHA1>`) for SSL in the System keychain」。按取消後，toast 顯示「系統提示已關閉。沒有任何變更。」；ledger 沒有新增項目；0.3 的指令輸出和基準相同 | 無 | |
| 1.3 | 再按一次「安裝到系統信任區…」，接著按「安裝」，這次輸入管理員密碼 | toast 顯示「CA 已在信任區。」；頁面顯示「已於 … 安裝到信任區」；ledger 有一筆 `store: "macos-system"`、`sha1` 等於 `<SHA1>`、沒有 `unconfirmed` 的項目；檔案權限是 `-rw-------` | 留著，第 3 節會移除 | |
| 1.4 | 查看信任區：用 0.3 的指令，加上 `security dump-trust-settings -d` | 系統鑰匙圈裡有一張 SHA-1 為 `<SHA1>` 的 mitmproxy 憑證；它的信任設定只有 SSL 一種用途，也就是 `-p ssl`。在「鑰匙圈存取」裡，「Secure Sockets Layer (SSL)」是「永遠信任」，其他用途是「未指定值」。登入鑰匙圈裡沒有它 | 留著 | |
| 1.5 | 用 macOS 上的 Chrome 或 Safari，在你自己的設定檔裡把 proxy 指向 RedLog 的 listener，開一個 HTTPS 網站 | 沒有憑證警告，RedLog 有記錄這筆 HTTP 流量 | 把 proxy 設定改回原值 | |

## 2. macOS：未確認的安裝與偽造的項目（#385）

真的 OS 無法照指令讓讀回失敗，所以這一節改用手動編輯 ledger 來測畫面與移除流程。讀回失敗時不會誤刪 ledger 項目，這件事只有單元測試涵蓋。

| # | 動作 | 預期 | 復原 | 結果 |
|---|---|---|---|---|
| 2.1 | 結束 RedLog。先備份 `ca-installs.json`，再在 1.3 那筆項目加上 `"unconfirmed": true`。重新開啟 RedLog | 「使用你自己的瀏覽器」與「這台機器上的變更」都用警告色顯示「安裝步驟回報成功，但 RedLog 無法讀取信任區來確認……」 | 結束 RedLog，還原備份 | |
| 2.2 | 結束 RedLog。在 `entries` 多加一筆：複製 1.3 那筆，只把 `sha1` 改成 40 個 `0`。重新開啟，在「這台機器上的變更」對這筆按「從信任區移除」，再按「移除」 | 確認區塊顯示的 SHA-1 是 40 個 0；**沒有出現管理員密碼對話框**；這一列消失；1.3 那一列還在；0.3 的指令仍列出 `<SHA1>` | 無（這筆已經被刪掉）。確認 ledger 只剩 1.3 那筆 | |

## 3. macOS：移除（#385）

| # | 動作 | 預期 | 復原 | 結果 |
|---|---|---|---|---|
| 3.1 | 「這台機器上的變更」，在 1.3 那一列按「從信任區移除」，接著按「移除」，在 macOS 的對話框按「取消」 | 對話框內容是「RedLog wants to remove its capture certificate (SHA-1 `<SHA1>`) from the System keychain」。按取消後，toast 顯示「系統提示已關閉。沒有任何變更。」，或顯示「CA 沒有移除」並附上原因；那一列還在；信任區仍有這張憑證 | 無 | |
| 3.2 | 再做一次 3.1，這次輸入密碼 | toast 顯示「CA 已從信任區移除。」；那一列消失；ledger 的 `entries` 是 `[]`；0.3 的指令輸出和基準相同；`security dump-trust-settings -d` 不再列出它 | 無 | |

## 4. Windows：安裝到使用者的根憑證存放區（#385）

這一節要確認的是 #385 PR 裡列為尚未驗證的三件事：

- PowerShell 用 `-NonInteractive` 與 `windowsHide` 執行時，Windows 自己的確認框會不會出現。
- 按「否」之後，RedLog 是否判斷成取消。
- 多行的 `-Command` 是否被當成同一個 script 執行。

| # | 動作 | 預期 | 復原 | 結果 |
|---|---|---|---|---|
| 4.1 | 「設定 ▸ 瀏覽器與 HTTP 擷取 ▸ 使用你自己的瀏覽器」，按「安裝到系統信任區…」 | 確認區塊的內容有：位置是「你這個使用者的受信任的根憑證授權單位」、SHA-1 等於 `<SHA1>`、「接著 Windows 會要求你確認憑證指紋」 | 按「取消」，或繼續 4.2 | |
| 4.2 | 按「安裝」，在 Windows 的「安全性警告」對話框按「否」 | 出現 Windows 的安全性警告，指紋等於 `<SHA1>`。**如果完全沒有出現對話框，就直接失敗**：把 toast 的完整文字記下來，這表示 `-NonInteractive` 或 `windowsHide` 把對話框擋掉了。按「否」之後，預期 toast 是「系統提示已關閉。沒有任何變更。」；如果顯示的是「CA 沒有安裝：…」，把冒號後面的文字原樣記下來，這表示 `wasCancelled` 沒有認出這個錯誤。ledger 都沒有新增項目 | 無 | |
| 4.3 | 再做一次，這次按「是」 | toast 顯示「CA 已在信任區。」；ledger 有一筆 `store: "windows-currentuser-root"` 且沒有 `unconfirmed` 的項目。能做到這一步，就表示多行的 `-Command` 有被當成一個 script 執行 | 留著，第 6 節會移除 | |
| 4.4 | 用 0.3 的指令查看，或打開 `certmgr.msc ▸ 受信任的根憑證授權單位 ▸ 憑證` | `Cert:\CurrentUser\Root` 裡有一張 Thumbprint 為 `<SHA1>` 的憑證；`Cert:\LocalMachine\Root` 裡沒有；整個過程沒有出現 UAC 提示 | 留著 | |
| 4.5 | 用 Edge 或 Chrome，在你自己的設定檔裡把 proxy 指向 RedLog 的 listener，開一個 HTTPS 網站 | 沒有憑證警告，RedLog 有記錄這筆流量 | 把 proxy 設定改回原值 | |

## 5. Windows：未確認的安裝與偽造的項目（#385）

步驟和第 2 節相同，路徑換成 `%APPDATA%\RedLog\host-changes\ca-installs.json`。

| # | 動作 | 預期 | 復原 | 結果 |
|---|---|---|---|---|
| 5.1 | 同 2.1 | 兩個地方都顯示未確認的警告 | 還原備份 | |
| 5.2 | 同 2.2 | 沒有出現 Windows 的對話框；這一列消失；4.3 那一列還在；`Cert:\CurrentUser\Root\<SHA1>` 還在 | 確認 ledger 只剩 4.3 那筆 | |

## 6. Windows：移除（#385）

| # | 動作 | 預期 | 復原 | 結果 |
|---|---|---|---|---|
| 6.1 | 「這台機器上的變更」，在 4.3 那一列按「從信任區移除」，再按「移除」 | Windows 可能會要求確認刪除根憑證，也可能不會，兩種情況都記下來。如果出現確認框而你按「否」：預期那一列還在，toast 顯示「系統提示已關閉。沒有任何變更。」或「CA 沒有移除」並附原因，把文字記下來 | 無 | |
| 6.2 | 再做一次移除，如果出現確認框就按「是」 | toast 顯示「CA 已從信任區移除。」；那一列消失；ledger 的 `entries` 是 `[]`；`Cert:\CurrentUser\Root` 裡沒有 `<SHA1>` | 無 | |

## 7. RedLog 自己的 Firefox（#383）

兩個 OS 都要做。macOS 上先裝好 NSS certutil（`brew install nss`），7.4 才能測。Windows 上沒有 NSS certutil，RedLog 也不會去用 Windows 內建的 `certutil.exe`，所以 Windows 預期會走 7.5 的結果。

| # | 動作 | 預期 | 復原 | mac | Win |
|---|---|---|---|---|---|
| 7.1 | 「設定 ▸ 瀏覽器與 HTTP 擷取 ▸ 擷取瀏覽器」，在「瀏覽器」選 Firefox，然後關掉「使用專案獨立設定檔」 | 選單下方立刻用紅字提示：RedLog 只用專案自己的設定檔啟動 Firefox。按「啟動擷取瀏覽器」後，toast 顯示同一個原因，而且沒有啟動任何 Firefox | 把「使用專案獨立設定檔」打開 | | |
| 7.2 | 先用一般方式開啟你自己的 Firefox，然後在 RedLog 按「啟動擷取瀏覽器」 | 另外開出一個 Firefox 視窗，這是 `-no-remote`：沒有「Firefox 已在執行」的對話框，你自己的 Firefox 也沒有多出分頁。在 RedLog 開的視窗裡打開 `about:profiles`，目前使用的設定檔路徑是 `~/.redlog/projects/<專案 id>/browser-profile-firefox` | 留著 | | |
| 7.3 | 打開 `browser-profile-firefox/user.js` | 裡面有 `network.proxy.type` 為 1、`network.proxy.http` 與 `network.proxy.ssl` 指向 RedLog 的 listener、`security.enterprise_roots.enabled` 為 false，以及關閉遙測與更新的設定 | 無 | | |
| 7.4 | macOS（有 certutil）：在 RedLog 開的 Firefox 打開 `about:preferences#privacy ▸ 檢視憑證 ▸ 憑證機構`，再開一個 HTTPS 網站 | 列表裡有「RedLog capture CA」；HTTPS 沒有警告；toast 是「Firefox 已透過 proxy 啟動。RedLog 只記錄它的 HTTP 流量。」 | 無 | | — |
| 7.5 | Windows，或沒有 certutil 的 macOS：同 7.4 | toast 顯示「Firefox 已啟動，但不信任 RedLog 的憑證：沒有安裝 NSS certutil。」；HTTPS 頁面出現 Firefox 的憑證警告；憑證機構列表裡沒有「RedLog capture CA」 | 無 | | |
| 7.6 | 在你自己的 Firefox 打開同一個憑證機構列表 | 沒有「RedLog capture CA」；你自己 Firefox 的 proxy 設定沒有改變 | 無 | | |
| 7.7 | 關掉 RedLog 開的 Firefox | 你自己的 Firefox 仍然開著，沒有受到影響 | `browser-profile-firefox` 留到第 9 節，連同專案一起刪 | | |

## 8. 獨立設定檔的 Chromium 不叫出 keychain 提示（#275）

| # | 動作 | 預期 | 復原 | mac | Win |
|---|---|---|---|---|---|
| 8.1 | 「瀏覽器」選 Chrome，打開「使用專案獨立設定檔」，按「啟動擷取瀏覽器」，開一個 HTTPS 網站，再登入任一測試網站讓它存 cookie | macOS 沒有出現「Chrome 想使用鑰匙圈中的 Chrome Safe Storage」或解鎖鑰匙圈的對話框；第一頁沒有卡住好幾秒 | 留著 | | |
| 8.2 | 在這個 Chrome 打開 `chrome://version`，看「指令列」 | macOS 有 `--use-mock-keychain`；Windows 沒有這個參數，因為 Windows 用 DPAPI；兩邊都有 `--user-data-dir=` 指向 `~/.redlog/projects/<專案 id>/browser-profile` | 無 | | |
| 8.3 | 關掉 Chrome，再從 RedLog 啟動一次 | 仍然沒有出現 keychain 對話框，cookie 還在 | 關掉 Chrome；`browser-profile` 留到第 9 節 | | |

## 9. 全部還原了嗎（兩個 OS 都要做）

| # | 動作 | 預期 | mac | Win |
|---|---|---|---|---|
| 9.1 | 再跑一次 0.3 的指令 | 輸出和 0.3 的基準相同：沒有 `<SHA1>`，也沒有其他 mitmproxy 憑證；只有 0.3 已經記下的那幾張可以存在 | | |
| 9.2 | macOS：`security dump-trust-settings -d` | 沒有 mitmproxy 的信任設定，或者和 0.3 之前一樣 | | — |
| 9.3 | 「設定 ▸ 指令與終端 ▸ 這台機器上的變更」 | 沒有系統 CA 的紀錄；`ca-installs.json` 的 `entries` 是 `[]`，或檔案不存在 | | |
| 9.4 | 關掉 RedLog 開的所有瀏覽器，再刪除專案 `path-b-check` | `~/.redlog/projects/<專案 id>` 不存在，所以 `browser-profile` 與 `browser-profile-firefox` 也不存在 | | |
| 9.5 | 檢查你自己的 Firefox 與 Chrome | 憑證機構、proxy 設定與擴充套件都和開始前一樣 | | |
| 9.6 | 第 1、4 節改過的 proxy 設定 | 已經改回原值 | | |

## 自動化測試沒有涵蓋、本頁也測不到的

- 讀回信任區失敗時，ledger 項目不會被刪除，這只有單元測試涵蓋（`test/system-ca-installer.test.ts`）。真的 OS 上沒辦法照指令讓讀取失敗。
- 確認信任區裡的憑證確實是當初安裝的那張（比對 DER 與 subject）：要測得換一張不同的 mitmproxy 憑證，這違反本頁「只用 RedLog 自己的 CA」的限制，所以只有單元測試涵蓋。
- subject 檢查只是比對名稱，見 [SECURITY.md](../../SECURITY.md#system-trust-store-path-b)。
- Linux 沒有系統信任區的安裝功能，本頁不涵蓋。
