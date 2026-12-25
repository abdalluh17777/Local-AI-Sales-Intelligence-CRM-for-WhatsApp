@echo off
rem AI Sales CRM - one-click full stop (double-click): the app window, the WhatsApp gateway and the API with
rem their crash-restart supervisors, and the AI model on the GPU. The CRM's own Ollama is stopped; if the Ollama
rem server belongs to another app, only the CRM's model is unloaded from it. Start again with START_CRM.bat. Details: scripts\stop.ps1 -Full.
cd /d "%~dp0"
setlocal
set "PSModulePath="
rem Full path on purpose: a stray powershell.bat in System32 (or anywhere earlier on PATH) must not hijack the stop.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop.ps1" -Full %*
echo.
rem 2>&1: run from another script (no console input) the pause is skipped instead of printing an error
"%SystemRoot%\System32\timeout.exe" /t 8 >nul 2>&1
exit /b 0
