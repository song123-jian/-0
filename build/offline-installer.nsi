; Keep the electron-builder identity, package extraction and uninstall registration.
; Publish the staged files before replacing shortcuts or uninstall metadata.
Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var oldShortcutName
Var oldMenuDirectory
Var appExe
Var offlineTarget
Var keepShortcuts

!include "common.nsh"
!include "MUI2.nsh"
!define ONE_CLICK
!include "multiUser.nsh"
!undef ONE_CLICK
!define BUILD_UNINSTALLER
!include "allowOnlyOneInstallerInstance.nsh"
!undef BUILD_UNINSTALLER
!include "installer.nsh"

RequestExecutionLevel user

!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro addLangs

!macro initMultiUser
  !insertmacro setInstallModePerUser
!macroend

Function .onInit
  !insertmacro check64BitAndSetRegView
  !insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE
  ReadRegStr $perMachineInstallationFolder HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $perMachineInstallationFolder != ""
    MessageBox MB_OK|MB_ICONSTOP "检测到为所有用户安装的 Scodex。此安装包用于当前用户安装。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  !insertmacro initMultiUser
  !insertmacro offlineLoadScripts
  !insertmacro offlineValidateSource
FunctionEnd

Section "install" INSTALL_SECTION_ID
  GetFullPathName $offlineTarget "$INSTDIR"
  StrCpy $1 $offlineTarget 1 -1
  ${If} $1 == "\"
    StrCpy $offlineTarget $offlineTarget -1
  ${EndIf}
  !insertmacro offlineTransaction Prepare $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "无法准备安装。请关闭 Scodex，检查安装位置和可用空间后重试。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}

  StrCpy $INSTDIR "$offlineTarget.scodex-stage"
  SetOutPath $INSTDIR
  !insertmacro extractEmbeddedAppPackage
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif
  WriteUninstaller "$INSTDIR\${UNINSTALL_FILENAME}"
  DetailPrint "正在校验程序文件和离线模型…"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-offline-model.ps1" -SourceRoot "$EXEDIR" -InstallRoot "$INSTDIR"'
  Pop $0
  SetOutPath $PLUGINSDIR
  StrCpy $INSTDIR $offlineTarget
  ${If} $0 == 0
    !insertmacro offlineTransaction Publish $0
  ${EndIf}
  ${If} $0 != 0
    !insertmacro offlineTransaction Recover $1
    MessageBox MB_OK|MB_ICONSTOP "离线安装未完成。请检查发行包、安装目录和可用空间，然后重新运行安装程序。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}

  SetOutPath "$INSTDIR"
  StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  StrCpy $keepShortcuts "false"
  !insertmacro setLinkVars
  !insertmacro registryAddInstallInfo
  !insertmacro addStartMenuLink $keepShortcuts
  !insertmacro addDesktopLink $keepShortcuts
  !insertmacro offlineTransaction Complete $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "程序文件已处理，但安装登记或收尾未完成。请重新运行安装程序以恢复或完成安装。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $oldShortcutName == "Scodex-Offline"
    WinShell::UninstShortcut "$oldDesktopLink"
    Delete "$oldDesktopLink"
    WinShell::UninstShortcut "$oldStartMenuLink"
    Delete "$oldStartMenuLink"
  ${EndIf}
  SetErrorLevel 0
SectionEnd

!define BUILD_UNINSTALLER
!include "uninstaller.nsh"
