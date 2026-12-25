# Demo mode: the whole CRM with fictional data and a fake WhatsApp driver, next to (never on top of) a real
# installation. Everything it writes stays in data\demo, on its own ports (8830 API and web, 8831 gateway).
#   -Reset      delete data\demo first and create the demo data again (dates are relative to today)
#   -NoBrowser  do not open a window
# Sign in with admin@salesai.example or operator@salesai.example, password Demo#2026. Ctrl+C stops the demo.
# AI answers need Ollama (scripts\start-ollama.ps1); every other screen works without it.
# Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param([switch]$Reset, [switch]$NoBrowser)

. "$PSScriptRoot\env.ps1"
$ErrorActionPreference = "Stop"

$py    = "$Root\api\.venv\Scripts\python.exe"
$gwJs  = "$Root\gateway\dist\server.js"
$demo  = "$Root\data\demo"
$api   = "http://127.0.0.1:8830"
$gw    = "http://127.0.0.1:8831"
foreach ($f in $py, $gwJs, "$Root\web\dist\index.html") {
    if (-not (Test-Path -LiteralPath $f)) { Write-Host "Missing: $f. Run scripts\setup.ps1 first." -ForegroundColor Yellow; exit 1 }
}

function Wait-Http([string]$Url, [int]$Seconds) {
    $until = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $until) {
        try { $null = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2; return $true } catch { Start-Sleep -Milliseconds 300 }
    }
    return $false
}

if ($Reset -and (Test-Path -LiteralPath $demo)) { Remove-Item -LiteralPath $demo -Recurse -Force }
$fresh = -not (Test-Path -LiteralPath "$demo\crm.sqlite")
New-Item -ItemType Directory -Force -Path "$demo\logs" | Out-Null

$env:SALESAI_DATA_DIR          = $demo
$env:SALESAI_API_PORT          = "8830"
$env:SALESAI_GATEWAY_URL       = $gw
$env:SALESAI_GATEWAY_MEDIA_DIR = "$demo\gateway\media"
$env:SALESAI_LAN_ENABLED       = "0"

$procs = @()
Push-Location "$Root\api"
try {
    if ($fresh) {
        & $py -m app.cli seed-demo
        if ($LASTEXITCODE) { throw "seed-demo failed (exit code $LASTEXITCODE)" }
    }
    $procs += Start-Process -FilePath $py -ArgumentList "-m", "app" -WorkingDirectory "$Root\api" -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput "$demo\logs\api.out.log" -RedirectStandardError "$demo\logs\api.err.log"
    if (-not (Wait-Http "$api/health" 60)) { throw "the API did not start; see $demo\logs\api.err.log" }

    $secrets = Get-Content -Raw -LiteralPath "$demo\secrets.json" | ConvertFrom-Json
    $env:FAKE_WA          = "1"
    $env:GATEWAY_PORT     = "8831"
    $env:API_WEBHOOK_URL  = "$api/internal/wa/events"
    $env:GATEWAY_TOKEN    = $secrets.gateway_token
    $env:WEBHOOK_SECRET   = $secrets.webhook_secret
    $env:GATEWAY_DATA_DIR = "$demo\gateway"
    $env:GATEWAY_AUTH_DIR = "$demo\gateway\auth"
    $env:ATTACHMENTS_DIR  = "$demo\attachments"
    $procs += Start-Process -FilePath "node" -ArgumentList "`"$gwJs`"" -WorkingDirectory "$Root\gateway" -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput "$demo\logs\gateway.out.log" -RedirectStandardError "$demo\logs\gateway.err.log"
    if (-not (Wait-Http "$gw/health" 30)) { throw "the gateway did not start; see $demo\logs\gateway.err.log" }

    Write-Host ""
    Write-Host "  Demo CRM:  $api" -ForegroundColor Green
    Write-Host "  Sign in:   admin@salesai.example  /  Demo#2026"
    Write-Host "  WhatsApp:  fake driver; connect it in Settings > WhatsApp (it pairs by itself)"
    Write-Host "  Ctrl+C stops the demo."
    if (-not $NoBrowser) { Start-Process $api }
    while (-not ($procs | Where-Object { $_.HasExited })) { Start-Sleep -Seconds 1 }
    throw "a demo process stopped; see $demo\logs"
} finally {
    $procs | Where-Object { $_ -and -not $_.HasExited } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    Pop-Location
}
