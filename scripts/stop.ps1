# Stops the CRM: first the crash-restart supervisors started by scripts\start.ps1 (recognised by
# "scripts\supervise.ps1" in their command line, so nothing is restarted meanwhile), then their API / gateway
# processes, then whatever still listens on the CRM ports (8820, 8821) from this folder, and the servers of the
# development windows opened by scripts\dev.ps1 -Run (their windows stay open). Child processes are included.
# Other processes of this project (a pytest run, a test gateway on another port, a Vite server started by hand)
# keep running unless -All is given.
# Ollama is left running by default: another app may be using the same server.
#   -All            also stop every other API (uvicorn / python -m app), gateway and Vite process of this folder
#   -IncludeOllama  also stop Ollama, but only the CRM's own copy (tools\ollama), never another app's server
#   -Full           complete shutdown (what STOP_CRM.bat runs): everything above plus the CRM's own Ollama
#                   (-IncludeOllama), the CRM app window (the Chrome/Edge window that start.ps1 opens with its
#                   own profile in cache\browser), and the AI model freed from the GPU. When the running Ollama
#                   server belongs to another app, only this model is unloaded from it (the server process is not
#                   ours to stop).
#   -DryRun         only list what would be stopped
# Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param([switch]$All, [switch]$IncludeOllama, [switch]$Full, [switch]$DryRun)

. "$PSScriptRoot\env.ps1"
if ($Full) { $IncludeOllama = [switch]$true }

$procs    = @(Get-CimInstance Win32_Process)
$rootRx = [regex]::Escape($Root)
$byId   = @{}
foreach ($p in $procs) { $byId[[int]$p.ProcessId] = $p }

# This shell and its ancestors are never touched (e.g. a dev window that runs this script).
$protected = @()
$walk = $PID
while ($walk -and $protected -notcontains $walk) {
    $protected += $walk
    $walk = if ($byId.ContainsKey([int]$walk)) { $byId[[int]$walk].ParentProcessId } else { $null }
}
function Test-Mine($p) { $p -and ($protected -notcontains $p.ProcessId) }

# 1. Supervisors (stopped first, without their children, so they cannot restart anything).
$supervisors = @($procs | Where-Object {
    (Test-Mine $_) -and $_.Name -in "powershell.exe", "pwsh.exe" -and "$($_.CommandLine)" -match ($rootRx + "\\scripts\\supervise\.ps1") })

# 2. Roots whose whole process tree is stopped.
$roots = New-Object System.Collections.Generic.List[object]
foreach ($s in $supervisors) {
    foreach ($c in @($procs | Where-Object { $_.ParentProcessId -eq $s.ProcessId -and (Test-Mine $_) })) { $roots.Add($c) }
}
# whatever listens on the CRM ports and runs from this folder (also an API/gateway whose supervisor is gone)
foreach ($port in @($env:SALESAI_API_PORT, $env:SALESAI_GATEWAY_PORT)) {
    foreach ($conn in @(Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue)) {
        $p = $byId[[int]$conn.OwningProcess]
        if ((Test-Mine $p) -and ("$($p.ExecutablePath) $($p.CommandLine)" -match $rootRx)) { $roots.Add($p) }
    }
}
# the servers of the dev windows (scripts\dev.ps1 -Run titles them "SalesAI dev - <name>")
foreach ($w in @($procs | Where-Object { (Test-Mine $_) -and "$($_.CommandLine)" -match "SalesAI dev - " })) {
    foreach ($c in @($procs | Where-Object { $_.ParentProcessId -eq $w.ProcessId -and (Test-Mine $_) })) { $roots.Add($c) }
}
if ($All) {
    $appNames = @("python.exe", "pythonw.exe", "uvicorn.exe", "uv.exe", "node.exe")
    foreach ($p in @($procs | Where-Object {
        $cmd = "$($_.CommandLine)"
        (Test-Mine $_) -and ($appNames -contains $_.Name.ToLowerInvariant()) -and ($cmd -match $rootRx) -and (
            ($cmd -match "uvicorn" -and $cmd -match "app\.main:app") -or ($cmd -match "\s-m\s+app(\s|$)") -or
            ($_.Name -ieq "node.exe" -and $cmd -match ($rootRx + "\\(gateway|web)\\"))) })) { $roots.Add($p) }
}
if ($IncludeOllama) {
    $ollama = @($procs | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$Root\tools\ollama\", [StringComparison]::OrdinalIgnoreCase) })
    foreach ($o in $ollama) { $roots.Add($o) }
    $foreign = @($procs | Where-Object { $_.Name -ieq "ollama.exe" -and $ollama.ProcessId -notcontains $_.ProcessId })
    foreach ($f in $foreign) { Write-Host "Ollama from $($f.ExecutablePath) (pid $($f.ProcessId)) is not the CRM's; left running." }
}

# Every descendant of the roots (cmd.exe hosts, the base python behind the venv launcher, uvicorn --reload
# workers, tsx children, Ollama runners). The snapshot was taken before anything is stopped.
$ids = New-Object System.Collections.Generic.List[int]
foreach ($r in $roots) { if (-not $ids.Contains([int]$r.ProcessId)) { $ids.Add([int]$r.ProcessId) } }
do {
    $added = 0
    foreach ($p in $procs) {
        if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId) -and (Test-Mine $p)) {
            $ids.Add([int]$p.ProcessId); $added++
        }
    }
} while ($added)

# -Full: the app window.
$profileRx = [regex]::Escape("$Root\cache\browser")
$appWindow = @(if ($Full) { $procs | Where-Object {
    (Test-Mine $_) -and $_.Name -in "chrome.exe", "msedge.exe" -and "$($_.CommandLine)" -match $profileRx } })

if (-not $supervisors.Count -and -not $ids.Count) {
    Write-Host "Nothing to stop: no CRM supervisor, API, gateway or dev server is running from $Root."
    if (-not $IncludeOllama) {
        Write-Host "Ollama was not checked; use -IncludeOllama to stop the CRM's own Ollama."
        exit 0
    }
    if (-not $Full) { exit 0 }
}

if ($DryRun) {
    foreach ($s in $supervisors) { Write-Host "Would stop supervisor $($s.ProcessId): $($s.CommandLine)" }
    for ($i = $ids.Count - 1; $i -ge 0; $i--) {
        $p = $byId[[int]$ids[$i]]
        if ($p) { Write-Host "Would stop $($p.Name) ($($p.ProcessId)): $($p.CommandLine)" }
    }
    if ($Full) {
        Write-Host "Would close the CRM app window: $($appWindow.Count) browser process(es)."
        Write-Host "Would free the model '$($env:CRM_MODEL)' from the GPU (unload it if another app's Ollama still serves it)."
    }
    exit 0
}
foreach ($s in $supervisors) {
    $name = if ("$($s.CommandLine)" -match "-Name\s+(\w+)") { $Matches[1] } else { "?" }
    Write-Host "Stopping supervisor of $name ($($s.ProcessId))"
    Stop-Process -Id $s.ProcessId -Force -ErrorAction SilentlyContinue
}
# Children first, then parents.
for ($i = $ids.Count - 1; $i -ge 0; $i--) {
    $p = $byId[[int]$ids[$i]]
    if (-not $p) { continue }
    Write-Host "Stopping $($p.Name) ($($p.ProcessId))"
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

# Confirm the ports are free (a process may take a moment to release its socket).
$deadline = (Get-Date).AddSeconds(10)
do {
    $busy = @(Get-NetTCPConnection -LocalPort ([int]$env:SALESAI_API_PORT), ([int]$env:SALESAI_GATEWAY_PORT) -State Listen -ErrorAction SilentlyContinue)
    if (-not $busy.Count) { break }
    Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)
Remove-Item -Path "$Root\data\run\supervisor-*.json" -Force -ErrorAction SilentlyContinue
foreach ($b in $busy) {
    $owner = $byId[[int]$b.OwningProcess]
    Write-Host ("Port {0} is still in use by {1} (pid {2}); it is not a CRM process of {3}." -f $b.LocalPort, $(if ($owner) { $owner.Name } else { "?" }), $b.OwningProcess, $Root) -ForegroundColor Yellow
}
if (-not $IncludeOllama) { Write-Host "Ollama left running; use -IncludeOllama to stop the CRM's own Ollama." }

if ($Full) {
    # 1. The app window: ask it to close, then make sure every process of that browser profile is gone.
    if ($appWindow.Count) {
        foreach ($w in $appWindow) { try { [void](Get-Process -Id $w.ProcessId -ErrorAction Stop).CloseMainWindow() } catch {} }
        Start-Sleep -Seconds 2
        foreach ($w in $appWindow) { Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue }
        Write-Host "Closed the CRM app window ($($appWindow.Count) browser processes)."
    }

    # 2. The model. The CRM's own Ollama was stopped above with its runners, which frees the GPU. If a server still
    #    answers on the Ollama port it belongs to another app: only unload the CRM's model from it.
    $ollamaUrl = $env:CRM_OLLAMA_URL
    $ps = $null
    $deadline = (Get-Date).AddSeconds(5)
    do {
        try { $ps = Invoke-RestMethod "$ollamaUrl/api/ps" -TimeoutSec 2 } catch { $ps = $null; break }
        $ownLeft = @(Get-CimInstance Win32_Process | Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$Root\tools\ollama\", [StringComparison]::OrdinalIgnoreCase) })
        if (-not $ownLeft.Count) { break }          # what answers now is not ours
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    if ($ps) {
        $loaded = @($ps.models | Where-Object { $_.name -like "$($env:CRM_MODEL):*" })
        if (-not $loaded.Count) {
            Write-Host "The model '$($env:CRM_MODEL)' is not loaded on the GPU."
        } else {
            $body = @{ model = $env:CRM_MODEL; keep_alive = 0 } | ConvertTo-Json -Compress
            try {
                Invoke-RestMethod "$ollamaUrl/api/generate" -Method Post -Body $body -ContentType "application/json" -TimeoutSec 30 | Out-Null
                Write-Host "Unloaded the model '$($env:CRM_MODEL)' from the GPU (the Ollama server belongs to another app and keeps running)."
            } catch { Write-Host "Could not unload the model: $($_.Exception.Message)" -ForegroundColor Yellow }
        }
    } else {
        Write-Host "Ollama is stopped; the model is no longer on the GPU."
    }

    # 3. What is left on the GPU (information only).
    $smi = "$env:SystemRoot\System32\nvidia-smi.exe"
    if (Test-Path $smi) {
        $mem = (& $smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1)
        if ($mem) { $u, $t = $mem -split ",\s*"; Write-Host "GPU memory in use now: $u MB of $t MB." }
    }
    Write-Host "AI Sales CRM is fully stopped. Start it again with START_CRM.bat." -ForegroundColor Green
}
exit 0
