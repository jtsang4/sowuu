@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\Sowuu.exe" "%~dp0..\core\main.mjs" %*
