# One-time setup for AI Sales CRM: folder layout, portable tools (uv, Python 3.12, Node, Ollama), and the
# AI model definition. Idempotent: every step checks what is already there, so it is safe to re-run at any time
# (a re-run also repairs an interrupted model copy). Nothing is installed outside the project folder.
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1
# Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$ProgressPreference    = "SilentlyContinue"   # the 5.1 progress bar slows Invoke-WebRequest down many times
. "$PSScriptRoot\env.ps1"

$NodeVersion  = "v24.13.0"
$NodeZip      = "node-$NodeVersion-win-x64.zip"
$NodeBaseUrl  = "https://nodejs.org/dist/$NodeVersion"
$UvZipUrl     = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip"
$OllamaZipUrl = "https://github.com/ollama/ollama/releases/latest/download/ollama-windows-amd64.zip"
$Downloads    = "$Root\cache\downloads"
$WhisperRepo  = "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo"

try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$summary = New-Object System.Collections.Generic.List[object]
function Add-Result([string]$Step, [string]$Status, [string]$Detail) {
    $summary.Add([pscustomobject]@{ Step = $Step; Status = $Status; Detail = $Detail })
}
function Write-Step([string]$Text) { Write-Host ""; Write-Host "== $Text" -ForegroundColor Cyan }

function Invoke-Native([string]$Exe, [string[]]$Arguments) {
    # Runs a native program and returns stdout+stderr as strings. Under ErrorAction Stop, Windows PowerShell 5.1
    # would turn every stderr line (uv and ollama print progress and warnings there) into a terminating error.
    $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    try { $out = @(& $Exe @Arguments 2>&1 | ForEach-Object { "$_" }) } finally { $ErrorActionPreference = $old }
    return $out
}

function Get-Download([string]$Url, [string]$OutFile) {
    $partial = "$OutFile.partial"
    Invoke-WebRequest -Uri $Url -OutFile $partial -UseBasicParsing
    Move-Item -LiteralPath $partial -Destination $OutFile -Force
}

function Expand-Zip([string]$Zip, [string]$To) {
    # tar.exe (bsdtar, built into Windows 10/11) extracts zips far faster than Expand-Archive; fall back to it.
    New-Item -ItemType Directory -Force -Path $To | Out-Null
    $tar = "C:\Windows\System32\tar.exe"
    if (Test-Path $tar) {
        $null = Invoke-Native $tar @("-xf", $Zip, "-C", $To)
        if ($LASTEXITCODE -eq 0) { return }
    }
    Expand-Archive -LiteralPath $Zip -DestinationPath $To -Force
}

function Test-OllamaStore([string]$Store, [string[]]$Models) {
    # True when every manifest exists and every blob it references is present with the right size.
    foreach ($m in $Models) {
        $manifest = Join-Path $Store ("manifests\registry.ollama.ai\library\" + ($m -replace "/", "\"))
        if (-not (Test-Path -LiteralPath $manifest)) { return $false }
        $j = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
        foreach ($layer in (@($j.layers) + @($j.config))) {
            $blob = Join-Path $Store ("blobs\" + ($layer.digest -replace ":", "-"))
            if (-not (Test-Path -LiteralPath $blob)) { return $false }
            if ((Get-Item -LiteralPath $blob).Length -ne [int64]$layer.size) { return $false }
        }
    }
    return $true
}

# --- 1. Folder layout ---------------------------------------------------------------------------------------
Write-Step "1/6 Folder layout"
$dirs = @(
    "docs", "scripts", "knowledge\product", "knowledge\style",
    "tools\uv", "tools\python", "tools\node", "tools\ollama",
    "cache\uv", "cache\npm", "cache\cuda", "cache\pip", "cache\downloads", "cache\tmp",
    "models\ollama", "models\whisper", "models\hf",
    "data\imports", "data\attachments", "data\backups", "data\logs"
)
foreach ($d in $dirs) { New-Item -ItemType Directory -Force -Path "$Root\$d" | Out-Null }
Add-Result "Folders" "OK" "$($dirs.Count) folders under $Root"

# --- 2. uv and Ollama binaries ------------------------------------------------------------------------------
Write-Step "2/6 uv and Ollama binaries"
try {
    if (Test-Path "$Root\tools\uv\uv.exe") {
        Add-Result "uv binary" "present" "$Root\tools\uv"
    } else {
        Write-Host "Downloading uv from GitHub releases..."
        $zip = "$Downloads\uv-x86_64-pc-windows-msvc.zip"
        Get-Download $UvZipUrl $zip
        $tmp = "$Root\cache\tmp\uv-extract"
        if (Test-Path $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
        Expand-Zip $zip $tmp
        Get-ChildItem -LiteralPath $tmp -Recurse -File -Include "uv.exe", "uvx.exe", "uvw.exe" |
            Copy-Item -Destination "$Root\tools\uv" -Force
        Remove-Item -LiteralPath $tmp -Recurse -Force
        Add-Result "uv binary" "downloaded" $UvZipUrl
    }
    if (-not (Test-Path "$Root\tools\uv\uv.exe")) { throw "uv.exe is still missing" }
} catch {
    Add-Result "uv binary" "FAILED" "$($_.Exception.Message). Download $UvZipUrl and put uv.exe, uvx.exe, uvw.exe in $Root\tools\uv"
}

try {
    if (Test-Path "$Root\tools\ollama\ollama.exe") {
        Add-Result "Ollama binary" "present" "$Root\tools\ollama"
    } else {
        Write-Host "Downloading the portable Ollama zip (about 1.5 GB) from GitHub releases..."
        $zip = "$Downloads\ollama-windows-amd64.zip"
        Get-Download $OllamaZipUrl $zip
        Expand-Zip $zip "$Root\tools\ollama"
        Add-Result "Ollama binary" "downloaded" $OllamaZipUrl
    }
    if (-not (Test-Path "$Root\tools\ollama\ollama.exe")) { throw "ollama.exe is still missing" }
} catch {
    Add-Result "Ollama binary" "FAILED" ("$($_.Exception.Message). Get the standalone zip (ollama-windows-amd64.zip) from " +
        "https://ollama.com/download/windows or $OllamaZipUrl and extract it into $Root\tools\ollama " +
        "(do not run OllamaSetup.exe: it installs under %LOCALAPPDATA%)")
}

# --- 3. Python 3.12 (uv-managed, inside tools\python) -------------------------------------------------------
Write-Step "3/6 Python 3.12"
try {
    $uv = "$Root\tools\uv\uv.exe"
    if (-not (Test-Path $uv)) { throw "uv.exe is missing (step 2)" }
    # --no-registry: write no PEP 514 entry to HKCU
    Invoke-Native $uv @("python", "install", "3.12", "--no-registry") | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "uv python install 3.12 exited with $LASTEXITCODE" }
    $py = "$(Invoke-Native $uv @('python', 'find', '3.12') | Select-Object -Last 1)".Trim()
    if ($LASTEXITCODE -ne 0 -or -not $py.StartsWith("$Root\tools\python\", [StringComparison]::OrdinalIgnoreCase)) {
        throw "uv python find 3.12 returned '$py', which is not inside $Root\tools\python"
    }
    Add-Result "Python 3.12" "OK" $py
} catch {
    Add-Result "Python 3.12" "FAILED" $_.Exception.Message
}

# --- 4. Portable Node.js -----------------------------------------------------------------------------------
Write-Step "4/6 Node.js $NodeVersion (portable)"
try {
    $nodeDir = "$Root\tools\node"
    $current = $null
    if (Test-Path "$nodeDir\node.exe") { $current = "$(Invoke-Native "$nodeDir\node.exe" @('--version') | Select-Object -First 1)".Trim() }
    if ($current -eq $NodeVersion -and (Test-Path "$nodeDir\npm.cmd")) {
        Add-Result "Node.js" "present" "$current in $nodeDir"
    } else {
        $sumsFile = "$Downloads\SHASUMS256-$NodeVersion.txt"
        Get-Download "$NodeBaseUrl/SHASUMS256.txt" $sumsFile
        $pattern = "^([0-9a-f]{64})\s+" + [regex]::Escape($NodeZip) + "$"
        $line = Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match $pattern } | Select-Object -First 1
        if (-not $line) { throw "$NodeZip is not listed in $NodeBaseUrl/SHASUMS256.txt" }
        $expected = ($line -split "\s+")[0].ToUpperInvariant()
        $zip = "$Downloads\$NodeZip"
        $haveGood = (Test-Path $zip) -and ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -eq $expected)
        if (-not $haveGood) {
            Write-Host "Downloading $NodeBaseUrl/$NodeZip ..."
            Get-Download "$NodeBaseUrl/$NodeZip" $zip
            $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
            if ($actual -ne $expected) {
                Remove-Item -LiteralPath $zip -Force
                throw "SHA256 mismatch for ${NodeZip}: expected $expected, got $actual"
            }
        }
        Write-Host "SHA256 verified: $expected"
        $tmp = "$Root\cache\tmp\node-extract"
        if (Test-Path $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
        Expand-Zip $zip $tmp
        $inner = "$tmp\node-$NodeVersion-win-x64"
        if (-not (Test-Path "$inner\node.exe")) { throw "unexpected zip layout: $inner\node.exe not found" }
        # Replace any partial or older install with the verified one
        Get-ChildItem -LiteralPath $nodeDir -Force | Remove-Item -Recurse -Force
        Get-ChildItem -LiteralPath $inner -Force | Move-Item -Destination $nodeDir -Force
        Remove-Item -LiteralPath $tmp -Recurse -Force
        if (-not ((Test-Path "$nodeDir\node.exe") -and (Test-Path "$nodeDir\npm.cmd"))) { throw "node.exe or npm.cmd missing after extraction" }
        Add-Result "Node.js" "installed" "$NodeVersion in $nodeDir (SHA256 verified)"
    }
} catch {
    Add-Result "Node.js" "FAILED" "$($_.Exception.Message). Get $NodeBaseUrl/$NodeZip and put the inner folder's contents in $Root\tools\node"
}

# --- 5. Models: Ollama store, Whisper, Modelfile -------------------------------------------------------------
Write-Step "5/6 Models"
try {
    $store = "$Root\models\ollama"
    $wanted = @("qwen3.5/9b", "crm-assistant/latest")
    if (Test-OllamaStore $store $wanted) {
        Add-Result "Ollama models" "present" "qwen3.5:9b + crm-assistant:latest verified in $store"
    } else {
        Add-Result "Ollama models" "pending" "scripts\start-ollama.ps1 pulls qwen3.5:9b and creates crm-assistant on the first start"
    }
} catch {
    Add-Result "Ollama models" "FAILED" $_.Exception.Message
}

try {
    $whisper = "$Root\models\whisper"
    $hasWhisper = @(Get-ChildItem -LiteralPath "$whisper\$WhisperRepo\snapshots" -Recurse -Filter "model.bin" -ErrorAction SilentlyContinue).Count -gt 0
    if ($hasWhisper) {
        Add-Result "Whisper models" "present" "$whisper\$WhisperRepo"
    } else {
        Add-Result "Whisper models" "pending" "downloaded on first use into $whisper"
    }
} catch {
    Add-Result "Whisper models" "FAILED" $_.Exception.Message
}

try {
    if (Test-Path "$Root\models\Modelfile") {
        Add-Result "Modelfile" "present" "$Root\models\Modelfile"
    } else {
        throw "missing; it must say FROM qwen3.5:9b with num_gpu 999 and num_ctx 16384 (see docs\ADR-001-stack.md)"
    }
} catch {
    Add-Result "Modelfile" "FAILED" $_.Exception.Message
}

# --- 6. Versions --------------------------------------------------------------------------------------------
Write-Step "6/6 Versions"
$versions = [ordered]@{}
if (Test-Path "$Root\tools\uv\uv.exe") {
    $versions["uv"] = Invoke-Native "$Root\tools\uv\uv.exe" @("--version") | Select-Object -First 1
    $py = "$(Invoke-Native "$Root\tools\uv\uv.exe" @('python', 'find', '3.12') | Select-Object -Last 1)".Trim()
    if ($LASTEXITCODE -eq 0 -and $py) {
        $versions["python"] = "$(Invoke-Native $py @('--version') | Select-Object -First 1)  ($py)"
    }
}
if (Test-Path "$Root\tools\node\node.exe") { $versions["node"] = Invoke-Native "$Root\tools\node\node.exe" @("--version") | Select-Object -First 1 }
if (Test-Path "$Root\tools\node\npm.cmd")  { $versions["npm"]  = Invoke-Native "$Root\tools\node\npm.cmd" @("--version") | Select-Object -First 1 }
if (Test-Path "$Root\tools\ollama\ollama.exe") {
    # Without a running server ollama prints "Warning: client version is X"; with one, "ollama version is X".
    $versions["ollama"] = Invoke-Native "$Root\tools\ollama\ollama.exe" @("--version") | Where-Object { $_ -match "version is" } | Select-Object -Last 1
}
foreach ($k in $versions.Keys) { Write-Host ("{0,-7} {1}" -f $k, $versions[$k]) }

Write-Host ""
Write-Host "== Summary" -ForegroundColor Cyan
$summary | Format-Table -AutoSize -Wrap | Out-Host
$failed = @($summary | Where-Object { $_.Status -eq "FAILED" })
if ($failed.Count) {
    Write-Host "$($failed.Count) step(s) failed; fix them and run this script again." -ForegroundColor Red
    exit 1
}
Write-Host "Setup complete. Start the CRM with START_CRM.bat (or scripts\start.ps1)." -ForegroundColor Green
exit 0
