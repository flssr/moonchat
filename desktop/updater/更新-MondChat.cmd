@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-mondchat.ps1" %*
if errorlevel 1 (
  echo.
  echo 更新没有完成，请把上面的报错发给维护者。
  pause
)
