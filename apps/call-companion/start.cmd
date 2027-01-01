@echo off
powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0host\host.ps1" %*
