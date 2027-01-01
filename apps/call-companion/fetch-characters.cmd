@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0fetch.ps1" -Characters
pause
