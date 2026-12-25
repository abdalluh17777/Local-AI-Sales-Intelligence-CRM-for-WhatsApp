# Project environment for AI Sales CRM. Dot-source it (. .\scripts\env.ps1) before working on the project;
# every other script does. Every tool, runtime, cache and model is kept inside the project folder, so
# nothing is installed system-wide. Works in Windows PowerShell 5.1 and PowerShell 7. Safe to dot-source repeatedly.

$Root = Split-Path -Parent $PSScriptRoot   # the project folder, wherever it was cloned

# --- Ollama -------------------------------------------------------------------------------------------------
# One server on 11434 and ONE model name ("crm-assistant"), so the GPU holds a single copy and the runner is never
# reloaded.
$env:OLLAMA_MODELS            = "$Root\models\ollama"
$env:OLLAMA_HOST              = "127.0.0.1:11434"
$env:OLLAMA_FLASH_ATTENTION   = "1"
$env:OLLAMA_CONTEXT_LENGTH    = "16384"
$env:OLLAMA_NUM_PARALLEL      = "1"
$env:OLLAMA_MAX_LOADED_MODELS = "1"
$env:OLLAMA_KEEP_ALIVE        = "30m"
$env:OLLAMA_NOHISTORY         = "1"   # `ollama run` would otherwise keep a history file under %USERPROFILE%\.ollama
$env:OLLAMA_NO_CLOUD          = "1"   # local only (SPEC: internet is for WhatsApp); also stops the start-up fetch of
                                      # a model-recommendations list from ollama.com. Does not affect inference.

# llama-server (spawned by Ollama) inherits these; the defaults
# (8 GB host prompt cache, 32 context checkpoints) let the engine grow to 6.4 GB of private RAM.
$env:LLAMA_ARG_CACHE_RAM       = "0"
$env:LLAMA_ARG_CTX_CHECKPOINTS = "4"

# --- Python (uv) --------------------------------------------------------------------------------------------
$env:UV_CACHE_DIR          = "$Root\cache\uv"
$env:UV_PYTHON_INSTALL_DIR = "$Root\tools\python"
$env:UV_PYTHON_PREFERENCE  = "only-managed"
$env:UV_PYTHON_DOWNLOADS   = "manual"   # only scripts\setup.ps1 installs Python (with --no-registry)
$env:UV_TOOL_DIR           = "$Root\tools\uv-tools"
$env:UV_TOOL_BIN_DIR       = "$Root\tools\uv-tools\bin"
$env:UV_PYTHON_BIN_DIR     = "$Root\tools\python\bin"
$env:PIP_CACHE_DIR         = "$Root\cache\pip"
Remove-Item Env:UV_PROJECT_ENVIRONMENT -ErrorAction SilentlyContinue   # each sub-project keeps its own .venv

# --- Node / npm ---------------------------------------------------------------------------------------------
$env:npm_config_cache        = "$Root\cache\npm"
$env:COREPACK_HOME           = "$Root\cache\corepack"
$env:PLAYWRIGHT_BROWSERS_PATH = "$Root\cache\ms-playwright"
Remove-Item Env:npm_config_prefix -ErrorAction SilentlyContinue        # npm uses the portable node folder
Remove-Item Env:NODE_OPTIONS      -ErrorAction SilentlyContinue        # empty: no inherited flags

# --- CUDA, Hugging Face, Whisper ----------------------------------------------------------------------------
# CUDA's compiled-kernel cache (default: 256 MB under %LOCALAPPDATA%); large enough not to be evicted.
$env:CUDA_CACHE_PATH       = "$Root\cache\cuda"
$env:CUDA_CACHE_MAXSIZE    = "2147483648"
$env:HF_HOME               = "$Root\models\hf"
Remove-Item Env:HF_HUB_OFFLINE -ErrorAction SilentlyContinue
$env:SALESAI_WHISPER_DIR = "$Root\models\whisper"   # faster-whisper download_root (HF cache layout)

# --- Temporary files ----------------------------------------------------------------------------------------
# Python's tempfile, Node's os.tmpdir(), uv, npm and Chromium all honour TEMP/TMP; keep them off C:.
$env:TEMP = "$Root\cache\tmp"
$env:TMP  = "$Root\cache\tmp"
if (-not (Test-Path -LiteralPath $env:TEMP)) { New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null }

# --- Application --------------------------------------------------------------------------------------------
$env:SALESAI_ROOT         = $Root
$env:SALESAI_API_PORT     = "8820"
$env:SALESAI_GATEWAY_PORT = "8821"
$env:CRM_MODEL              = "crm-assistant"
$env:CRM_OLLAMA_URL         = "http://127.0.0.1:11434"

# --- PATH ---------------------------------------------------------------------------------------------------
# Project tools first, then the Windows essentials, then whatever was there (without duplicating our entries
# when this file is dot-sourced more than once in the same session). WindowsPowerShell\v1.0 comes before
# System32 so a bare `powershell` started from cmd.exe finds powershell.exe, not a stray System32\powershell.bat; the project's own launchers use the full path anyway.
$appPath = @("$Root\tools\ollama", "$Root\tools\uv", "$Root\tools\node", "$Root\tools\python\bin",
                   "C:\Windows\System32\WindowsPowerShell\v1.0", "C:\Windows\System32", "C:\Windows")
$restPath = @("$env:PATH" -split ";" | Where-Object { $_ -and ($appPath -notcontains $_.TrimEnd("\")) })
$env:PATH = (@($appPath) + $restPath) -join ";"
Remove-Variable appPath, restPath

# Native tools (uv, npm, ollama) print UTF-8; let the console show Arabic and box characters correctly.
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

# --- Helpers shared by the scripts --------------------------------------------------------------------------
function Test-SalesAIUrl([string]$Url, [int]$TimeoutSec = 2) {
    # True when the URL answers with a 2xx status within the timeout.
    try {
        $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec
        return ($r.StatusCode -ge 200 -and $r.StatusCode -lt 300)
    } catch { return $false }
}

function Start-SalesAIBackground([string]$FilePath, [string[]]$ArgumentList, [string]$WorkingDirectory,
                                   [string]$StdOut, [string]$StdErr) {
    # Starts a long-running server hidden, stdout/stderr to log files; returns the hidden cmd.exe hosting it.
    # Why not Start-Process -RedirectStandardOutput: that creates the server with handle inheritance on, so it
    # keeps this shell's output pipe open and whoever captures the script's output (an agent, a scheduled task,
    # `| Tee-Object`) waits until the server exits (measured in Windows PowerShell 5.1). Start-Process without
    # -Redirect* goes through ShellExecute, which passes no handles; cmd.exe writes the log files instead.
    # The environment set by this file is inherited as usual.
    $quoted = @($ArgumentList | Where-Object { $_ -ne $null } | ForEach-Object {
        # quote anything with spaces, quotes or cmd metacharacters (& | < > ^ parentheses); avoid % in arguments
        if ($_ -match '[\s"&|<>^()]' -or $_ -eq "") { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join " "
    $inner = "`"$FilePath`" $quoted 1>`"$StdOut`" 2>`"$StdErr`""
    $p = @{ FilePath = "$env:SystemRoot\System32\cmd.exe"; ArgumentList = "/d /s /c `"$inner`""
            WindowStyle = "Hidden"; PassThru = $true }
    if ($WorkingDirectory) { $p.WorkingDirectory = $WorkingDirectory }
    return Start-Process @p
}

function Move-SalesAILog([string]$Path, [int]$Keep = 5) {
    # Rotate a log before a process overwrites it: x.log -> x.log.1 -> ... -> x.log.<Keep> (oldest dropped).
    # A log still held open by a running process is left in place (one warning, no error).
    if (-not (Test-Path -LiteralPath $Path)) { return }
    try {
        for ($i = $Keep - 1; $i -ge 1; $i--) {
            if (Test-Path -LiteralPath "$Path.$i") { Move-Item -LiteralPath "$Path.$i" -Destination "$Path.$($i + 1)" -Force -ErrorAction Stop }
        }
        Move-Item -LiteralPath $Path -Destination "$Path.1" -Force -ErrorAction Stop
    } catch {
        Write-Warning "log not rotated (in use by another process?): $Path"
    }
}