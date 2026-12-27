# RedLog v0.20.0-rc.4（候選版）

這是給三平台實機驗收用的第四個候選版，不是正式版。它取代 `v0.20.0-rc.3`。rc.3 之後 `main` 合併了兩週的工作，其中最大的是新的介面（UI v2）與唯讀檢視別人的證據包。GitHub 上標成 pre-release：README 的下載連結仍指向 v0.19.0。

驗收步驟見 [安裝包人工驗收](RELEASE-SMOKE-TEST.md)，這一版要逐項操作的清單在 [rc.4 驗收清單](records/2026-12-26/RC4-SMOKE.md)。驗收發現的問題修在 `main`，再出下一個候選版。

## 安裝

- Windows x64：`RedLog.Setup.0.20.0-rc.4.exe`。
- Kali／Debian／Ubuntu x64：`redlog_0.20.0-rc.4_amd64.deb`，以 `sudo apt install ./redlog_0.20.0-rc.4_amd64.deb` 安裝。
- macOS Apple Silicon：`RedLog-0.20.0-rc.4-arm64.dmg`，拖入 Applications。
- 每份安裝包都列在 `SHA256SUMS.txt`。安裝前請先核對。

**安裝包沒有簽章，也沒有公證，第一次開啟要手動放行：**

- macOS：Gatekeeper 會擋下。到「系統設定 ▸ 隱私權與安全性」按「仍要打開」。
- Windows：SmartScreen 會顯示不明的發行者。按「其他資訊」，再按「仍要執行」。
- Linux：不需要。

**裝了 rc.3 的機器應該會被提示這一版**（[裁定 98](records/2026-12-11/DECISIONS.md)），但這個提示從來沒有在安裝版上出現過，rc.4 是第一次。沒有出現就手動下載。**裝了 v0.19.0、rc.1 或 rc.2 的機器一定要手動下載**：v0.19.0 不提示候選版，rc.1 與 rc.2 只讀最新的正式版。

## rc.3 之後的變更

完整列表在 CHANGELOG 的 Unreleased 段落。這裡只列操作者看得到的部分。

### 介面（UI v2）

- **沒有側欄了。** 頂端一列放專案選單、三個主視圖（Feed、Targets、Timeline）、搜尋（⌘K）、對外 IP 狀態與錄製狀態；IP 狀態一直看得到。右側的 Inspector 共用，預設收起。數字鍵維持原意：⌘2 Feed、⌘3 Timeline、⌘5 Targets，⌘7 開關終端機。
- **Feed。** 來源 chip（全部、指令、瀏覽器、AI、標記、其他）篩選列表。空專案的 Feed 先顯示指令、瀏覽器、AI 三張接入卡片，每張標出六種狀態之一。`m` 開標記表單，也可以寫成事後清理待辦。右鍵選單可複製 Markdown、指令、原始請求或 curl，可釘選，也可設為不交付。可多選列，批次釘選、不交付或複製。
- **Targets 是一個左右分欄的視圖。** 左欄是全部目標、範圍外觀測與目標清單；右欄跟著選擇。一個目標的 HTTP、戰利品、截圖與檔案數只讀那個目標。
- **設定改成蓋在目前視圖上的一張表單**，分五區。關掉後回到原來的畫面。
- **終端機與 session 回放共用底部面板的兩個分頁。** Escape 一次只關一層，順序固定。
- **圖示全部換成 Phosphor。**
- Timeline 的工具列移到共用的情境列；載入中、讀取失敗、沒有事件時工具列都留在原位，畫面不再跳動。

### 證據包

- **唯讀開啟別人的證據包。** 專案選擇畫面的「Import a bundle (read-only)」複製一份證據包、驗證後在 Timeline 與 Activity 裡開啟。開著時停止錄製。橫幅寫出匯入時的驗證結果與日期；有簽章的包列出金鑰指紋。檢視裡什麼都不能改。匯入過的包列在專案選擇畫面上，可刪除 RedLog 的複本，原資料夾不動。
- **檢視可以重新匯出成新的證據包。** 列保留原本的簽章，用你選的專案的遮蔽字詞再遮一次，並加一列有簽章的來源紀錄。限制見下方。

### 截圖

- **選配的定期截圖，預設關閉。** 設定裡可選 30 秒、1 分鐘或 5 分鐘，畫面沒變的不存。暫停錄製、螢幕鎖定或電腦睡眠時不截。設定頁一行寫出目前狀態。未挑選的定期截圖有自己的空間上限（預設 1 GB），磁碟剩不到 1 GB 時自動停止。定期截圖不進匯出，除非手動挑選。
- 貼上的截圖五秒內可以復原；存不進去時會說。

### shell hook

- **沒錄過的終端機不再提 RedLog。** RedLog 沒開或沒有專案時開的終端機，不再印「RedLog is not reachable」或「no project is open」。只有正在錄的終端機失去 RedLog 時才提示。`redlog status` 仍說實際狀態。
- **hook 只在互動式 shell 載入。** `bash -c`、`zsh -c`、讀 `.bashrc` 的腳本，以及帶 `-Command`、`-File`、`-NonInteractive` 的 PowerShell 不再載入錄製。需要時設 `REDLOG_HOOK_NONINTERACTIVE=1`。
- 提示字元不再等 RedLog：zsh、bash 與 PowerShell 的事件先寫進 outbox，再由同一個 shell 的 sender 送出。bash 每道指令少起幾個程序。

### 其他

- 設定可輪換本機 API 的 token、改 API 的連接埠、編輯遮蔽字詞（附測試框）、設 HTTP body 的保留上限、改 operator ID 並看簽章金鑰的指紋。
- 已關閉的專案可封存（唯讀開啟）、備份與還原；每次開啟先檢查資料庫，損壞時可復原到複本。
- 可以選擇 RedLog 啟動哪個瀏覽器（含 Firefox），也可以讓自己的瀏覽器走 RedLog 的代理並信任擷取 CA。
- AI 對話分回合與 session 閱讀，標出每道指令是 Operator、Verified 還是 Reported only；單一 session 可匯出成 Markdown。
- Burp Suite 與 Caido 的範圍可先預覽再匯入，也可以檢查串接；`redlog-cli` 新增唯讀查詢；tmux pane、容器內的 shell、Nmap／ffuf／nuclei 輸出檔、AD 與 SSH 憑證素材都能記到。
- 大型專案的 Timeline 首批列與證據包預覽、寫入都快了很多（數字見 CHANGELOG）。

v0.19.0 到 rc.3 的變更見 [rc.1](RELEASE-v0.20.0-rc.1.md)、[rc.2](RELEASE-v0.20.0-rc.2.md) 與 [rc.3](RELEASE-v0.20.0-rc.3.md) 的說明。

## 升級注意

- **hook 要重新載入。** 這一版的 bash、zsh、PowerShell hook 都改了。升級後在設定裡重新安裝 hook，或開新的終端機。
- **WSL 的 hook 只送到 127.0.0.1。** 不再試 Windows 的預設閘道。WSL 要用 mirrored networking，或自己轉送到 127.0.0.1。
- **擷取瀏覽器的設定檔會丟一次 cookie 與儲存的登入。** 它改用固定的金鑰保存，不再找 login keychain。你自己的瀏覽器設定檔不受影響。
- **`scope.scopeFile` 指向 Burp 檔案時，只採用完全對應的規則**，生效範圍可能比以前小。設定 ▸ 範圍逐條列出沒有生效的規則。
- **`redlog-cli loot <文字>` 不再掃描**，改用 `redlog-cli loot scan <文字>`。
- **這一版存過的專案檔，舊版 RedLog 打開時四個選用來源都顯示為關閉。**
- 用先前的開發版或候選版備份或還原過的專案，請在「設定 ▸ 關於 ▸ Local API and command-line tool」按 Rotate token 換一個 token。
- 從這一版回到 rc.3 或 v0.19.0 沒有測過。驗收請用測試專案，或先備份專案目錄。

## 驗證與限制

- 出這一版的 `main` commit 要在 Windows、macOS、Ubuntu 三個平台的 unit 與 e2e 全數通過，才會開始建置。e2e 只在 Ubuntu 跑，而且跑的是未打包的 build。
- 準備這一版的 PR 在 GitHub 的 runner 上跑了 Windows NSIS 與 Ubuntu DEB 的安裝 smoke：靜默安裝、記錄一條流程、匯出、解除安裝。macOS 沒有對應的自動安裝測試。
- **這一版還沒有做已安裝套件的實機驗收**，這正是它的用途。[rc.4 驗收清單](records/2026-12-26/RC4-SMOKE.md)的每一項都還沒有結果，包括：
  - macOS DMG 的下載、Gatekeeper 放行與完整流程；
  - Windows 11 的 GUI 安裝、內建終端機 PowerShell 與 WSL 分頁的輸出、外部 PowerShell 5.1 與 7；
  - WSL 的整條路徑；
  - Kali 的 apt 安裝、Wayland 與 X11 的截圖與 HUD；
  - 從 rc.3 升級，以及 rc.3 上的更新提示；
  - 第一次安裝到記下第一道指令的完整計時。
- **macOS 的安裝包只有 ad-hoc 封裝**，沒有 Developer ID 簽章，也沒有公證。從網路下載後帶隔離屬性的開啟流程、Dock 的行為都沒有驗收過。
- **重新匯出證據包檢視的限制：**
  - 含有遮蔽列的證據包目前不能重新匯出，要等後續的工作（B2d-4）。
  - 來源的鏈外（logged）列不會帶進新的包。
  - 附件（HTTP body、截圖、終端機錄影、附加檔）照匯入時的樣子複製，不會用新選的遮蔽字詞再遮一次。對話框會先寫明這一點。
- **定期截圖不遮蔽，而且會拍到 RedLog 自己的視窗。** Linux 只偵測睡眠，不偵測螢幕鎖定。
- **只在部分平台跑過的項目：**
  - PowerShell 的 outbox sender 只在 macOS 的 pwsh 7.7 上驗證過，Windows PowerShell 5.1 與 Windows 本身還沒有。
  - 貼上截圖只在 macOS 上確認過。
  - Caido 的範圍匯入與串接檢查是照文件寫的，沒有對真的 Caido 跑過。
  - 系統信任區的安裝與移除、RedLog 自己的 Firefox、擷取瀏覽器不叫出 keychain，人工驗證清單已寫好，還沒有結果。
- rc.1 到 rc.3 的說明裡列的限制仍然適用，包括 Windows 上候選版的應用程式內下載從來沒有實際跑過。
