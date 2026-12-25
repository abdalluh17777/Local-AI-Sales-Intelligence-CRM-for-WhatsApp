# Makes sure an Ollama server answers on 127.0.0.1:11434 and that the model "crm-assistant:latest" is available.
# If an Ollama server is already running (another app's or ours), it is used.
# Otherwise the project's portable Ollama (tools\ollama) is started hidden, GPU-only through Modelfile
# (num_gpu 999: loading fails loudly instead of spilling to the CPU).
# Exit code 0 = ready; 1 = not ready (the reason is printed). Works in Windows PowerShell 5.1 and PowerShell 7.
. "$PSScriptRoot\env.ps1"

$base   = $env:CRM_OLLAMA_URL                  # http://127.0.0.1:11434
$exe    = "$Root\tools\ollama\ollama.exe"
$model  = "$($env:CRM_MODEL):latest"           # crm-assistant:latest
$base9b = "qwen3.5:9b"

function Get-OllamaVersion {
    try { return (Invoke-RestMethod -Uri "$base/api/version" -TimeoutSec 2).version } catch { return $null }
}

function Get-OllamaModels {
    try { return @((Invoke-RestMethod -Uri "$base/api/tags" -TimeoutSec 10).models | ForEach-Object { $_.name }) }
    catch { return $null }
}

function Get-ServerExecutable {
    # Path of the process listening on the Ollama port, so we know whose server (and model store) this is.
    try {
        $port = [int]($env:OLLAMA_HOST -split ":")[-1]
        $owner = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | Select-Object -First 1
        return (Get-CimInstance Win32_Process -Filter "ProcessId = $($owner.OwningProcess)").ExecutablePath
    } catch { return $null }
}

function Invoke-Ollama([string[]]$Arguments) {
    # Runs the Ollama client (progress goes to stderr; keep it visible without turning it into errors).
    $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    $savedProfile = $env:USERPROFILE; $env:USERPROFILE = $ollamaHome
    try { & $exe @Arguments 2>&1 | ForEach-Object { Write-Host "$_" } }
    finally { $ErrorActionPreference = $old; $env:USERPROFILE = $savedProfile }
    return $LASTEXITCODE
}

# Ollama keeps files in %USERPROFILE%\.ollama (its identity key, and a model-recommendations cache the server
# refreshes at start-up). The processes started here get a home inside the project instead, so nothing is
# written to C:. Only these processes see it; the rest of the session keeps the real USERPROFILE.
$ollamaHome = "$Root\cache\ollama-home"
New-Item -ItemType Directory -Force -Path $ollamaHome | Out-Null

# --- 1. Server ---------------------------------------------------------------------------------------------
$version = Get-OllamaVersion
if ($version) {
    $owner = Get-ServerExecutable
    Write-Host "using running Ollama $version on $env:OLLAMA_HOST$(if ($owner) { " ($owner)" })"
} else {
    if (-not (Test-Path $exe)) {
        Write-Host "Ollama is not installed at $exe. Run scripts\setup.ps1 first." -ForegroundColor Red
        exit 1
    }
    $log = "$Root\data\logs\ollama-server.log"
    $err = "$Root\data\logs\ollama-server.err.log"
    New-Item -ItemType Directory -Force -Path "$Root\data\logs" | Out-Null
    Move-SalesAILog $log
    Move-SalesAILog $err
    $savedProfile = $env:USERPROFILE; $env:USERPROFILE = $ollamaHome
    try {
        $null = Start-SalesAIBackground -FilePath $exe -ArgumentList "serve" -WorkingDirectory "$Root\tools\ollama" `
            -StdOut $log -StdErr $err
    } finally { $env:USERPROFILE = $savedProfile }
    for ($i = 0; $i -lt 30; $i++) {             # up to 15 s
        Start-Sleep -Milliseconds 500
        $version = Get-OllamaVersion
        if ($version) { break }
    }
    if (-not $version) {
        Write-Host "Ollama did not start within 15 s; see $err" -ForegroundColor Red
        exit 1
    }
    $owner = "$exe"
    Write-Host "started Ollama $version on $env:OLLAMA_HOST (models: $env:OLLAMA_MODELS, log: $err)"
}

# --- 2. Model ----------------------------------------------------------------------------------------------
$models = Get-OllamaModels
if ($null -eq $models) {
    Write-Host "Ollama answered /api/version but not /api/tags; see $Root\data\logs\ollama-server.err.log" -ForegroundColor Red
    exit 1
}

if ($models -notcontains $model) {
    $ours = $owner -and $owner.StartsWith("$Root\", [StringComparison]::OrdinalIgnoreCase)
    if (-not $ours) {
        # A server we did not start keeps its models in another app's folder: never create or pull into it.
        Write-Host ("The running Ollama ($(if ($owner) { $owner } else { 'unknown process' })) has no '$model'. " +
            "Start it from its own app so it creates the model, or stop it and run this script again to use " +
            "the CRM's own Ollama.") -ForegroundColor Red
        exit 1
    }
    if ($models -notcontains $base9b) {
        Write-Host "The base model $base9b is not in $env:OLLAMA_MODELS; pulling it now (about 6.6 GB, needs internet)..."
        if ((Invoke-Ollama @("pull", $base9b)) -ne 0) {
            Write-Host "ollama pull $base9b failed." -ForegroundColor Red
            exit 1
        }
    }
    Write-Host "Creating the model '$($env:CRM_MODEL)' from models\Modelfile..."
    if ((Invoke-Ollama @("create", $env:CRM_MODEL, "-f", "$Root\models\Modelfile")) -ne 0) {
        Write-Host "ollama create $($env:CRM_MODEL) failed." -ForegroundColor Red
        exit 1
    }
    $models = Get-OllamaModels
    if ($models -notcontains $model) {
        Write-Host "'$model' is still not listed by $base/api/tags." -ForegroundColor Red
        exit 1
    }
}

Write-Host "model $model is available"
exit 0
