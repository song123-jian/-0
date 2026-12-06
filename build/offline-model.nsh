!macro offlineLoadScripts
  InitPluginsDir
  File /oname=$PLUGINSDIR\install-offline-model.ps1 "${BUILD_RESOURCES_DIR}\install-offline-model.ps1"
  File /oname=$PLUGINSDIR\offline-install-transaction.ps1 "${BUILD_RESOURCES_DIR}\offline-install-transaction.ps1"
!macroend

!macro offlineValidateSource
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-offline-model.ps1" -SourceRoot "$EXEDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "离线模型缺失或校验失败。请将完整的 models 文件夹放在此安装程序旁边。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro offlineTransaction PHASE RESULT
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\offline-install-transaction.ps1" -Phase "${PHASE}" -InstallRoot "$offlineTarget" -SourceRoot "$EXEDIR" -Version "${VERSION}" -AppGuid "${APP_GUID}" -UninstallKey "${UNINSTALL_APP_KEY}"'
  Pop ${RESULT}
!macroend
