# Development mode. Prints the three dev commands; with -Run, makes sure Ollama is up and opens each dev server
# in its own visible PowerShell window (env.ps1 loaded, title "SalesAI dev - <name>"):
#   API      api\      uv run uvicorn app.main:app --reload --port 8820       (127.0.0.1, auto-reload)
#   gateway  gateway\  npm run dev    (tsx watch, port 8821) with FAKE_WA=1: the fake WhatsApp driver
#   web      web\      npm run dev    (Vite on http://127.0.0.1:5173, proxying the API)
#   -Real    run the gateway with the real WhatsApp driver (Baileys) instead of FAKE_WA=1
# Stop the servers with scripts\stop.ps1 (the windows stay open) or by closing the windows.
# Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param([switch]$Run, [switch]$Real)

. "$PSScriptRoot\env.ps1"

$fakeCmd = if ($Real) { "Remove-Item Env:FAKE_WA -ErrorAction SilentlyContinue; npm run dev" } else { "`$env:FAKE_WA = '1'; npm run dev" }
$servers = @(
    [pscustomobject]@{ Name = "API";     Dir = "$Root\api";     Cmd = "uv run uvicorn app.main:app --reload --port $env:SALESAI_API_PORT" },
    [pscustomobject]@{ Name = "gateway"; Dir = "$Root\gateway"; Cmd = $fakeCmd },
    [pscustomobject]@{ Name = "web";     Dir = "$Root\web";     Cmd = "npm run dev" }
)

Write-Host "Dev commands (each in its own window, after: . $Root\scripts\env.ps1):"
foreach ($s in $servers) {
    $note = if (Test-Path -LiteralPath $s.Dir) { "" } else { "   (not present)" }
    Write-Host ("  {0,-8} cd {1}; {2}{3}" -f $s.Name, $s.Dir, $s.Cmd, $note)
}
if (-not $Run) {
    Write-Host "Pass -Run to start them in three windows (-Real for the real WhatsApp driver)."
    exit 0
}

$global:LASTEXITCODE = 0
& "$PSScriptRoot\start-ollama.ps1"
if ($LASTEXITCODE) { Write-Host "Warning: Ollama is not ready; AI features will fail until it is." -ForegroundColor Yellow }

$shell = (Get-Process -Id $PID).Path            # same PowerShell edition as the caller (powershell.exe or pwsh.exe)
foreach ($s in $servers) {
    if (-not (Test-Path -LiteralPath $s.Dir)) { Write-Host "skip $($s.Name): $($s.Dir) does not exist"; continue }
    $title   = "SalesAI dev - $($s.Name)"     # scripts\stop.ps1 finds the dev servers by this title
    $command = ". '$PSScriptRoot\env.ps1'; `$Host.UI.RawUI.WindowTitle = '$title'; Set-Location -LiteralPath '$($s.Dir)'; $($s.Cmd)"
    Start-Process -FilePath $shell -WorkingDirectory $s.Dir `
        -ArgumentList "-NoExit -NoProfile -ExecutionPolicy Bypass -Command `"$command`""
    Write-Host "started $($s.Name) in a new window"
}
if (-not $Real) { Write-Host "The gateway runs with FAKE_WA=1 (fake WhatsApp); use -Real for a phone." }
exit 0
