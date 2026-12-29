; Use tasklist/taskkill instead of electron-builder's PowerShell process checks, which stall on Windows ARM.
!include "getProcessInfo.nsh"
Var pid
Var /GLOBAL IsPowerShellAvailable

!macro customCheckAppRunning
  StrCpy $IsPowerShellAvailable 1
  !insertmacro _CHECK_APP_RUNNING
!macroend

!macro runPathScript ACTION
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\bin\path.ps1" ${ACTION}'
  Pop $0
!macroend

!macro customInstall
  !insertmacro runPathScript add
!macroend

!macro customUnInstall
  !insertmacro runPathScript remove
!macroend
