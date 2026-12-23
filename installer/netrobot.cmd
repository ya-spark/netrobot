@echo off
rem Starts NetroBot with the Node.js beside it. With no command, it also opens the browser.
if "%~1"=="" (
  "%~dp0runtime\node.exe" "%~dp0launch.mjs" start --open
) else (
  "%~dp0runtime\node.exe" "%~dp0launch.mjs" %*
)
