; Check only processes running from $INSTDIR via .NET WMI directly, avoiding electron-builder's
; Get-CimInstance/Get-ExecutionPolicy calls (which stall on Windows ARM) and global taskkill.
!macro customCheckAppRunning
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    System::Call 'Kernel32::SetEnvironmentVariable(t "SOWUU_INSTDIR", t "$INSTDIR")'
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -Command "$$dir = [Environment]::GetEnvironmentVariable('SOWUU_INSTDIR').TrimEnd('\') + '\'; foreach ($$p in ([wmisearcher]'SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name = ''${APP_EXECUTABLE_FILENAME}''').Get()) { if ($$p.ExecutablePath -and $$p.ExecutablePath.StartsWith($$dir, [StringComparison]::OrdinalIgnoreCase)) { exit 0 } }; exit 1"`
    Pop $R0
    ${if} $R0 == 0
      ${if} ${isUpdated}
        Sleep 1000
      ${else}
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK doStopProcess
        Quit
      ${endIf}
      doStopProcess:
      DetailPrint "$(appClosing)"
      nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -Command "$$dir = [Environment]::GetEnvironmentVariable('SOWUU_INSTDIR').TrimEnd('\') + '\'; foreach ($$p in ([wmisearcher]'SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name = ''${APP_EXECUTABLE_FILENAME}''').Get()) { if ($$p.ExecutablePath -and $$p.ExecutablePath.StartsWith($$dir, [StringComparison]::OrdinalIgnoreCase)) { [void]$$p.InvokeMethod('Terminate', $$null) } }"`
      Pop $0
      Sleep 500
    ${endIf}
  ${endIf}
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
