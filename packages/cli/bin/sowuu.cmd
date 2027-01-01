@echo off
setlocal DisableDelayedExpansion
set ELECTRON_RUN_AS_NODE=1
"%SOWUU_NODE%" "%SOWUU_CLI%" %*
