@echo off
rem Double-click: pull latest ohs-monitor from GitHub, check, deploy, restart (auto rollback on failure)
powershell -NoProfile -ExecutionPolicy Bypass -File C:\ohs-monitor\update.ps1 %*
pause
