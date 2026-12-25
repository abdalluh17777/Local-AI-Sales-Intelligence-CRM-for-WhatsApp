# Brings dependencies, the database schema and the built assets up to date after new code arrives:
#   api\      uv sync --extra voice (faster-whisper + CUDA 12 wheels for voice notes); a verified
#             backup (when a database exists); alembic upgrade head;
#             Playwright Chromium (quote PDFs) only when cache\ms-playwright\chromium-* is missing
#   gateway\  npm ci (only when package-lock.json changed since the last install, or -Force); npm run build
#   web\      npm ci (same rule); npm run build      (FastAPI serves web\dist)
# then prints a summary. Stop the CRM first (scripts\stop.ps1): Windows locks the files of a running .venv.
#   -SkipBuild  skip both npm builds (fast path after a Python-only change)
#   -Force      run npm ci even when node_modules looks current
# Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param([switch]$SkipBuild, [switch]$Force)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"

$uv  = "$Root\tools\uv\uv.exe"
$npm = "$Root\tools\node\npm.cmd"
$summary = New-Object System.Collections.Generic.List[object]

function Add-Result([string]$Step, [string]$Status, [string]$Detail = "", [double]$Seconds = 0) {
    $summary.Add([pscustomobject]@{ Step = $Step; Status = $Status; Seconds = [Math]::Round($Seconds, 1); Detail = $Detail })
}

function Invoke-Step([string]$Step, [string]$Dir, [string]$Exe, [string[]]$Arguments) {
    Write-Host ""
    Write-Host "> [$Dir] $(Split-Path -Leaf $Exe) $($Arguments -join ' ')" -ForegroundColor Cyan
    $t0 = Get-Date
    Push-Location -LiteralPath $Dir
    $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"   # native stderr is progress, not failure
    try { & $Exe @Arguments; $code = $LASTEXITCODE } finally { $ErrorActionPreference = $old; Pop-Location }
    $secs = ((Get-Date) - $t0).TotalSeconds
    if ($code) {
        Add-Result $Step "FAILED" "exit code $code" $secs
        Show-Summary
        throw "'$(Split-Path -Leaf $Exe) $($Arguments -join ' ')' failed in $Dir (exit code $code)"
    }
    Add-Result $Step "ok" "" $secs
}

function Show-Summary {
    Write-Host ""
    Write-Host "Update summary" -ForegroundColor Cyan
    $summary | Format-Table -AutoSize Step, Status, Seconds, Detail | Out-String -Width 160 | Write-Host
}

function Test-NodeModulesCurrent([string]$Dir) {
    # npm writes node_modules\.package-lock.json at every install: older than package-lock.json = stale.
    $lock = Get-Item -LiteralPath "$Dir\package-lock.json" -ErrorAction SilentlyContinue
    $installed = Get-Item -LiteralPath "$Dir\node_modules\.package-lock.json" -ErrorAction SilentlyContinue
    if (-not $lock -or -not $installed) { return $false }
    return $installed.LastWriteTimeUtc -ge $lock.LastWriteTimeUtc.AddSeconds(-2)
}

$started = Get-Date
if (Test-SalesAIUrl "http://127.0.0.1:$($env:SALESAI_API_PORT)/health") {
    Write-Host "Warning: the API is running; stop it first (scripts\stop.ps1) or uv sync may fail on locked files." -ForegroundColor Yellow
}

# --- api ---------------------------------------------------------------------------------------------------------
$api = "$Root\api"
if (Test-Path -LiteralPath "$api\pyproject.toml") {
    # --extra voice: the optional Whisper stack (faster-whisper, nvidia-cublas-cu12, nvidia-cudnn-cu12, av<19).
    # A plain `uv sync` would REMOVE it again; the exact command is: uv sync --extra voice
    Invoke-Step "api: uv sync --extra voice" $api $uv @("sync", "--extra", "voice")
    if (Test-Path -LiteralPath "$Root\data\crm.sqlite") {
        # A consistent, verified copy BEFORE the migration (app.cli backup would migrate first, so the backup
        # service is called directly). Restore with: uv run python -m app.cli restore <zip>
        $code = "import sys; from app.core.config import get_settings; from app.db import session as db; " +
                "from app.services import backups; s = get_settings(); s.ensure_dirs(); db.configure(s); " +
                "r = backups.create('before-update', settings=s); print(r.path)"
        Invoke-Step "api: backup before migration" $api $uv @("run", "--no-sync", "python", "-c", $code)
    } else {
        Add-Result "api: backup before migration" "skipped" "no database yet"
    }
    Invoke-Step "api: alembic upgrade head" $api $uv @("run", "--no-sync", "alembic", "upgrade", "head")
    $chromium = @(Get-ChildItem -LiteralPath $env:PLAYWRIGHT_BROWSERS_PATH -Directory -Filter "chromium-*" -ErrorAction SilentlyContinue)
    if ($chromium.Count) {
        Add-Result "api: playwright chromium" "skipped" "present: $($chromium[0].Name)"
    } else {
        Invoke-Step "api: playwright chromium" $api $uv @("run", "--no-sync", "playwright", "install", "chromium")
    }
} else {
    Add-Result "api" "skipped" "api\ not present"
}

# --- gateway, web ------------------------------------------------------------------------------------------------
foreach ($name in "gateway", "web") {
    $dir = "$Root\$name"
    if (-not (Test-Path -LiteralPath "$dir\package.json")) { Add-Result $name "skipped" "$name\ not present"; continue }
    if (-not (Test-Path -LiteralPath "$dir\package-lock.json")) {
        Invoke-Step "${name}: npm install" $dir $npm @("install")
    } elseif ($Force -or -not (Test-NodeModulesCurrent $dir)) {
        Invoke-Step "${name}: npm ci" $dir $npm @("ci")
    } else {
        Add-Result "${name}: npm ci" "skipped" "node_modules matches package-lock.json (-Force to reinstall)"
    }
    if ($SkipBuild) {
        $out = if ($name -eq "web") { "web\dist\index.html" } else { "gateway\dist\server.js" }
        $present = if (Test-Path -LiteralPath "$Root\$out") { "present" } else { "MISSING" }
        Add-Result "${name}: npm run build" "skipped" "-SkipBuild ($out $present)"
    } else {
        Invoke-Step "${name}: npm run build" $dir $npm @("run", "build")
    }
}

Show-Summary
Write-Host ("Update finished in {0:N0} s." -f ((Get-Date) - $started).TotalSeconds) -ForegroundColor Green
exit 0
