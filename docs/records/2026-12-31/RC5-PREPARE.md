# `v0.20.0-rc.5` 的準備與安裝包證據（2026-12-31）

這份記錄 rc.5 照[發行檢查表](../../RELEASE_CHECKLIST.md)「Prepare」與「Installed candidates」做到哪裡。擁有者在 2026-12-31 同意準備並發行 rc.5。

| 項目 | 值 |
|---|---|
| 對照的上一版 | `v0.20.0-rc.4`（tag `1b5f6595`） |
| 切出的 `main` | `1a74ea7c`（合併 #487），加上狀態文件 #488 與 changelog 收合 #489 |
| 版本與說明 | 本頁所在的 PR：`package.json` 與 `package-lock.json` 為 `0.20.0-rc.5`；[發布說明](../../RELEASE-v0.20.0-rc.5.md) |

## Prepare

| 檢查項 | 狀態 | 說明 |
|---|---|---|
| changelog 收合到 Unreleased，單獨一個 PR | 完成 | #489，6 個片段。#410、#477、#478 沒有寫片段，在本頁所在的 PR 補進 Unreleased；同一個 PR 改掉 Unreleased 裡已被後來的變更取代的句子 |
| package.json、package-lock.json、README、CHANGELOG、發布說明一致 | 完成 | 候選版的項目留在 Unreleased。README 的下載連結指向正式版 v0.19.0，不改 |
| README 截圖是這一版、只有 app、用示範資料 | **沒有做** | 截圖仍是 UI v2 之前的畫面。這台 Mac 依擁有者規則不跑 GUI |
| Wiki 與 `docs/` 一致 | **沒有做** | 上次核對連結是 2026-12-27 |
| repository gates 與 Electron 流程 | CI | 完整的 gates、`npm test` 與 e2e 由 GitHub CI 跑；e2e 只在 Ubuntu、未打包的 build 上跑 |

## Installed candidates：CI 的證據

| 平台 | workflow | 結果 |
|---|---|---|
| Windows x64 NSIS | `windows-install-smoke.yml` | 在本頁所在的 PR 上跑，run 連結列在該 PR |
| Linux x64 DEB | `linux-install-smoke.yml` | 在本頁所在的 PR 上跑，run 連結列在該 PR |
| macOS arm64 | 沒有對應的 workflow | **NOT TESTED** |

Windows 的 run [52942920244](https://github.com/guan4tou2/REDLOG/actions/runs/52942920244) 失敗過一次：「Silent uninstall」等了 90 秒，`RedLog.exe` 還在；登錄項與捷徑已移除。檔案內容相同的前一個 commit 通過了（[52940811282](https://github.com/guan4tou2/REDLOG/actions/runs/52940811282)）。這條 workflow 在這個 repository 有 532 次成功、29 次失敗，這是 29 次裡唯一一次停在解除安裝。

解除安裝程式先跑 `RedLog.exe --remove-hooks`，再刪除安裝資料夾一次，刪不掉的檔案不報錯也不重試。極可能是刪除當下檔案仍被占用；占用它的程序沒有查到。修正在 rc.5 之後合併，不在 rc.5 裡。

兩條 install smoke 都用 GitHub 的乾淨 runner、smoke 變體的安裝包與靜默安裝。它們不是發行用的 release 變體，也不是人在桌面上的操作。

## 還沒有做、必須人工記錄的項目

[rc.5 驗收清單](RC5-SMOKE.md)的每一項都沒有結果。它們不擋候選版本身，但不能標成通過。從下載到記下第一道指令的完整計時也沒有做。
