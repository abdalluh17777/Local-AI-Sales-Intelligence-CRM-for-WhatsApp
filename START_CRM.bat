@echo off
rem AI Sales CRM - one-click start: Ollama (GPU), WhatsApp gateway and API under crash-restart supervisors,
rem then a status screen and the app window. Everything runs from this folder; see README.md.
rem Switches are passed on to scripts\start.ps1:  -NoBrowser  -NoGateway  -Fake (fake WhatsApp, for demos)
cd /d "%~dp0"
rem A PowerShell 7 window passes its own module path down; Windows PowerShell 5.1 then cannot load its modules
rem (Get-Acl, ...). Started without it, 5.1 uses its default module path.
setlocal
set "PSModulePath="
rem Full path on purpose: a stray powershell.bat in System32 (or anywhere earlier on PATH) must not hijack the start.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" %*
if errorlevel 1 (
    echo.
    echo START FAILED - see the messages above and the logs in data\logs
    pause
    exit /b 1
)
exit /b 0
