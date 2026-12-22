# Windows 與 WSL：安裝與開始記錄

> **狀態**：current  
> **範圍**：Windows 與 WSL 安裝包使用者的安裝與開始紀錄  
> **最後核對**：本次整理未重新核對（not re-verified in this pass）

這份文件以目前 main 內測候選為準，適用安裝包使用者。不需要 Node.js、Visual Studio 或編譯工具；從原始碼開發請看 [Windows 開發指南](windows-development.md)。

## 1. 安裝 App

1. 從 [GitHub Releases](https://github.com/guan4tou2/REDLOG/releases/latest) 取得 Windows x64 的 `RedLog.Setup.<版本>.exe`。參與內測時使用邀請提供的指定安裝包，公開版本不一定包含最新修正。
2. 執行安裝包，選擇安裝位置，完成後從開始功能表開啟 RedLog。
3. 未簽署的候選可能被 SmartScreen 擋下。先核對來源及下載頁的 SHA-256，再依 Windows 的安裝提示處理；組織管理的電腦可能需要管理者核准。

回報問題時，複製「設定 → 關於」的完整版本與 build。`+local` 表示建置時含未提交修改；同一版本號不代表相同內容。

## 2. 建立專案並接入終端

1. 在 RedLog 建立專案，保持專案開啟。
2. 從首次畫面「記我的 PowerShell 終端」，或「設定 → 指令與終端」接入。
3. 開一個**新的終端分頁**，執行 App 顯示的測試指令。原本已開啟的分頁不會自動重載設定。
4. Windows 目前未提供可驗證的 Terminal App 限定；接入 PowerShell 不代表能限定只記 Windows Terminal 或 Warp。以你實際接入並驗證的 Shell 環境為準。
5. 確認 App 收到指令；需要保存 PowerShell 輸出時，在「指令與終端」啟用對應的 Windows 輸出來源，核對實際輸出後再開始工作。

Windows PowerShell 5.1 與 PowerShell 7 是不同環境，profile 可能不同。你實際使用的那個環境必須收到測試紀錄，不能借用另一個 shell 的驗證結果。若執行原則阻擋 profile，依 App 顯示的原因處理；組織原則可能需管理者核准。

「已安裝」「已收到指令」「已保存輸出」是不同結果。無法確認輸出時，可用內建終端作為備用，先驗證有保存再使用。

## 3. 使用 WSL

RedLog 放在 Windows 主機，WSL 透過自己的 Bash／Zsh adapter 接入。

1. 開啟「設定 → 指令與終端」頁底的「WSL 發行版」，選擇實際使用的 Linux 發行版與 shell。
2. 在 App 接入後，開新的 WSL 分頁並執行該項目提供的測試。
3. 分別確認 WSL 的指令與輸出。Windows 主機收到事件不代表 WSL 已接通。

連不上時先看 App 的發行版／網路診斷；NAT、mirrored 與轉送的可用方式依環境而異，不要求所有使用者先修改 `.wslconfig`。若需要重新啟動 WSL，先儲存其中工作。

若要讓 AI 對話擷取來源以 WSL 內的路徑為工作目錄，Windows 的原生資料夾挑選器開不了 `\\wsl.localhost\...` (9P 掛載)。在工作目錄的「Add working directory」旁直接貼上路徑加入，例如 `\\wsl.localhost\Ubuntu\home\你的名稱\project`;「Source settings」的對話資料夾路徑也可手動輸入。輸入的路徑在 Windows 端以 UNC 絕對路徑處理，不需先掛載。

## 4. 接入網頁流量

從「設定 → 瀏覽器與 HTTP 擷取」準備依賴並啟動代理。選自己的瀏覽器時，依序設定代理、信任這張擷取 CA，再按「開啟驗證網址」。也可選 RedLog 擷取瀏覽器。

驗證結果屬於實際送出請求的客戶端。瀏覽器成功不代表 WSL 裡的 curl 或其他工具也已設定；HTTP(S) 代理不會擷取原始 TCP、SMB、RDP 或 nmap SYN 封包。

## 5. 工作前做一次小驗收

- 用實際工作的終端執行一條有輸出與退出碼的指令，確認保存結果。
- 要記網頁流量時，確認 HTTPS 測試與一個實際請求都有到。
- 匯出一份小證據包，打開並核對內容，再重開 App 確認原始紀錄仍在。

關閉視窗會留在背景；「停止並結束」才退出。退出會停止受管代理，仍指向它的工具可能失去代理服務。使用完整更新／退出矩陣前，仍需完成對應平台內測。

## 常見卡點

| 現象 | 先檢查 |
| --- | --- |
| 安裝好了但沒指令 | 專案是否開啟、是否開了新分頁、是否使用剛接入的 PowerShell edition |
| 指令有到但沒輸出 | 對應輸出來源是否啟用，並核對實際事件內容 |
| WSL 沒紀錄 | 發行版／shell 是否選對，以及客體的網路與身分診斷 |
| HTTPS 沒紀錄 | 該客戶端是否走代理、信任 CA；不要用關閉驗證的結果當成信任成功 |
| 安裝或來源失敗 | 保留錯誤文字與「關於」的版本／build；不要先刪除專案 |
