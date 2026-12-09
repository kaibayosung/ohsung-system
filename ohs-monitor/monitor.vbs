' Run OHS monitoring server hidden at logon (Startup folder)
CreateObject("WScript.Shell").Run """C:\ohs-monitor\start_monitor.bat""", 0, False
