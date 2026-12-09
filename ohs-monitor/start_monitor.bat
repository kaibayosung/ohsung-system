@echo off
rem OHS leveler monitoring server (port 8100) - restarts 5s after exit
cd /d C:\ohs-monitor
:loop
python -m uvicorn monitor_app:app --host 0.0.0.0 --port 8100 >> C:\ohs-monitor\monitor.log 2>&1
timeout /t 5 /nobreak >nul
goto loop
