; Match the Windows button label in electron-builder's zh_TW prompt (#102).
!macro customHeader
  !pragma warning push
  !pragma warning disable 6030 ; Intentional LangString override.
  LangString appRunning ${LANG_TRADCHINESE} "${PRODUCT_NAME} 正在執行。$\r$\n按一下「確定」關閉程式。$\r$\n若無法關閉，請手動關閉程式。"
  !pragma warning pop
!macroend

; Uninstall takes RedLog's shell enrolments back out before the files go.
;
; Install leaves lines in places the uninstaller does not own: the PowerShell
; profiles dot-source ~/.redlog\shell-hook.ps1, and a WSL distro's rc sources
; the hook inside this install directory. The uninstaller keeps ~/.redlog, so
; without this every new PowerShell window loaded a hook for an app that was
; gone, and every WSL shell tried to source a file that no longer existed.
;
; The removal is the app's own (hooks-manager / wsl-manager), run once with
; --remove-hooks. Skipped when the uninstall is part of an upgrade: the new
; version installs into the same place and the enrolments stay valid.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Removing RedLog shell hooks"
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-hooks'

    ; The template removes the install directory once, and skips a file that is
    ; in use without saying so. A RedLog process still closing, or a scanner,
    ; can hold the executable at that moment, and it stayed behind with its
    ; registry entry gone. Take it out here first, trying for up to 20 s.
    Push $R0
    StrCpy $R0 0
    ${Do}
      Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ${ExitDo}
      ${EndIf}
      IntOp $R0 $R0 + 1
      Sleep 500
    ${LoopUntil} $R0 >= 40
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      DetailPrint "Still in use, not removed: $INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${EndIf}
    ClearErrors
    Pop $R0
  ${endIf}
!macroend
