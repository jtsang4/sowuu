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
