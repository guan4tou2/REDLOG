# `v0.20.0-rc.4` 的準備與安裝包證據（2026-12-27）

這份記錄 rc.4 照[發行檢查表](../../RELEASE_CHECKLIST.md)「Prepare」與「Installed candidates」做到哪裡。它不打 tag，也不代表 rc.4 已建置或發行。打 tag 是之後的另一步，要擁有者確認。

| 項目 | 值 |
|---|---|
| 對照的上一版 | `v0.20.0-rc.3`（tag `69ed4e59`，2026-12-11） |
| 切出的 `main` | `c8ee66ac`（合併 #474） |
| changelog 收合 | PR #475：`npm run changelog:fold` 把 95 個片段收進 Unreleased |
| 版本與說明 | 本頁所在的 PR：`package.json` 與 `package-lock.json` 為 `0.20.0-rc.4`；[`docs/RELEASE-v0.20.0-rc.4.md`](../../RELEASE-v0.20.0-rc.4.md) |

## Prepare

| 檢查項 | 狀態 | 說明 |
|---|---|---|
| changelog 收合到 Unreleased，單獨一個 PR | 完成 | #475 |
| package.json、package-lock.json、README、CHANGELOG、發布說明一致 | 完成 | 候選版沿用 rc.1 到 rc.3 的做法：CHANGELOG 不另開候選版的標題，項目留在 Unreleased，到正式版 `0.20.0` 才收成一節；README 的下載連結指向最新的正式版 v0.19.0，不改。沒有 PR 寫片段的五組介面變更（Phosphor 圖示、設定表單、Targets、Feed）在這個 PR 補進 Unreleased |
| README 截圖是這一版、只有 app、用示範資料 | **沒有做** | README 的 `docs/screenshots/activity.png` 與 `timeline.png` 是 UI v2 之前的畫面（還有側欄）。這台 Mac 依擁有者規則不跑 GUI，所以沒有重拍。要在另一台機器用隔離的 HOME 與示範資料重拍，或從元件與示範 fixture 產生 |
| Wiki 與 `docs/` 一致 | 連結已核對 | 2026-12-27 讀了 wiki 的 16 頁（git 複本）。各頁只指向 `docs/` 的檔案，指向的 22 個路徑在這個分支上都存在；FAQ 引用的 USER-GUIDE 第二、七節存在。沒有逐句比對 wiki 的說明與 `docs/` 有無矛盾，也沒有檢查錨點 |
| 依序跑 repository gates | CI | 本機只跑 typecheck 與 `verify:specs`；完整的 gates 與 `npm test` 由 GitHub CI 跑，結果見下 |
| 建置並跑受影響的 Electron 流程 | CI | e2e 只在 Ubuntu、未打包的 build 上跑 |

## Installed candidates：CI 的證據

| 平台 | workflow | 跑的 commit | run | 結果 |
|---|---|---|---|---|
| Windows x64 NSIS | `windows-install-smoke.yml` | `e537151c` | [52128566208](https://github.com/guan4tou2/REDLOG/actions/runs/52128566208) | success |
| Linux x64 DEB | `linux-install-smoke.yml` | `e537151c` | [52128566165](https://github.com/guan4tou2/REDLOG/actions/runs/52128566165) | success |
| macOS arm64 | 沒有對應的 workflow | — | — | **NOT TESTED** |

`e537151c` 是這個 PR 改版本號的 commit；之後的 commit 只改這份紀錄。PR 每次 push 都會因 `package.json` 在差異裡而重跑這兩條，最新一次的 run 列在 PR 裡。

兩條 install smoke 都是 GitHub 的乾淨 runner、smoke 變體的安裝包（[建置變體](../../releasing.md#build-variants)），用靜默安裝。它們不是發行用的 release 變體，也不是人在桌面上的操作。

## 還沒有做、必須人工記錄的項目

以下都**沒有結果**，不能從原始碼、容器或 CI 的結果標成通過。結果寫進 [rc.4 驗收清單](../2026-12-26/RC4-SMOKE.md)的結果欄，或另開有日期的紀錄。

- **macOS arm64**：嚴格的資源封裝檢查、隔離 HOME 的安裝版流程、真的缺工具安裝、HTTP／HTTPS。安裝包只有 ad-hoc 封裝，不是 Developer ID 簽章，沒有公證；從網路下載帶隔離屬性的開啟與 Dock 行為沒有驗收。
- **Windows 11 實機**：GUI 安裝與 SmartScreen、內建終端機 PowerShell 與 WSL 分頁的輸出（rc.2 在這裡錄到 0 B）、外部 PowerShell 5.1 與 7、HTTP／HTTPS、匯出與內附驗證器、解除安裝。安裝檔名與 Windows 更新中繼資料一致，要在發行時由 `verify-release-assets` 確認。
- **WSL**：明確的 WSL Bash 入口、NAT 與 mirrored networking 兩種模式。
- **Kali／Debian／Ubuntu 桌面**：apt 安裝、指令的 stdout／stderr／結束碼、`nc` 的工作控制、PTY helper、pane rotation、HTTP／HTTPS、匯出、驗證器、重開、解除安裝；Wayland 與 X11。
- **第一次安裝的完整計時**：從下載到記下第一道指令。
- **從 rc.3 升級**，以及 rc.3 上提示 rc.4 的更新檢查。
- [系統信任區、獨立 Firefox 與 keychain](../2026-12-26/PATH-B-HAND-CHECK.md) 的人工清單。

## 擋住 tag 的事

- 這頁所在的 PR 與 #475 都還沒有合併。tag 要打在合併後、push CI 全綠的 `main` commit 上（`release.yml` 的 gate 會檢查）。
- 擁有者還沒有確認打 tag。
- 上面的人工項目不擋候選版本身（候選版就是為了做這些驗收），但不能在發布說明或任何紀錄裡標成通過。
