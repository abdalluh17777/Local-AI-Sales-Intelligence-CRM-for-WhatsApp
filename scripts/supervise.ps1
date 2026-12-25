# Crash-restart supervisor for ONE CRM process; scripts\start.ps1 launches one hidden supervisor per process:
#   -Name api       api\.venv\Scripts\python.exe -m app      (binds 127.0.0.1, or 0.0.0.0 when LAN access is on)
#                   stdout/stderr -> data\logs\api.out.log / api.err.log (the app's own rotating log is api.log)
#   -Name gateway   tools\node\node.exe gateway\dist\server.js   -> data\logs\gateway.out.log / gateway.err.log
#                   -Fake starts it with FAKE_WA=1 (fake WhatsApp driver, for demos without a phone)
# When the process exits it is started again after 2, 5, 15, 60, 60 ... seconds (the back-off starts over after
# 10 minutes of healthy running). After 10 restarts within 10 minutes the supervisor gives up and appends an
# alert to data\logs\supervisor.alerts.log. Every start and exit is written to data\logs\supervisor.log and the
# current state to data\run\supervisor-<name>.json (read by scripts\doctor.ps1).
# scripts\stop.ps1 recognises supervisors by "scripts\supervise.ps1" in their command line and stops them before
# their children, so nothing is restarted while stopping. Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet("api", "gateway")][string]$Name,
    [switch]$Fake
)

. "$PSScriptRoot\env.ps1"

$logs = "$Root\data\logs"
$run  = "$Root\data\run"
New-Item -ItemType Directory -Force -Path $logs, $run | Out-Null
$supLog   = "$logs\supervisor.log"
$alertLog = "$logs\supervisor.alerts.log"
$state    = "$run\supervisor-$Name.json"

function Write-SupLog([string]$Text, [string]$Path = $supLog) {
    $line = "{0} [{1}] {2}" -f (Get-Date).ToString("yyyy-MM-dd HH:mm:ss"), $Name, $Text
    for ($i = 0; $i -lt 5; $i++) {          # the two supervisors share the file: retry on a sharing violation
        try { [System.IO.File]::AppendAllText($Path, "$line`r`n", (New-Object System.Text.UTF8Encoding $false)); return }
        catch { Start-Sleep -Milliseconds 100 }
    }
}

function Write-State([hashtable]$Values) {
    $json = ([pscustomobject]$Values) | ConvertTo-Json -Depth 3
    try { [System.IO.File]::WriteAllText($state, $json, (New-Object System.Text.UTF8Encoding $false)) } catch {}
}

# One supervisor per name: a second one (double-click on START_CRM.bat) leaves quietly.
$mutex = New-Object System.Threading.Mutex($false, "Local\SalesAI-supervise-$Name")
try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { exit 0 }

switch ($Name) {
    "api" {
        $exe  = "$Root\api\.venv\Scripts\python.exe"
        $argv = @("-m", "app")
        $wd   = "$Root\api"
        # the app already writes data\logs\api.log itself; keep stdout for what bypasses logging (no duplicates)
        $env:SALESAI_LOG_TO_STDOUT = "false"
    }
    "gateway" {
        $exe  = "$Root\tools\node\node.exe"
        $argv = @("$Root\gateway\dist\server.js")
        $wd   = "$Root\gateway"
        if ($Fake) { $env:FAKE_WA = "1" } else { Remove-Item Env:FAKE_WA -ErrorAction SilentlyContinue }
    }
}
$out = "$logs\$Name.out.log"
$err = "$logs\$Name.err.log"

$backoff   = @(2, 5, 15, 60)                  # seconds; the last value repeats
$window    = [TimeSpan]::FromMinutes(10)
$maxInWin  = 10
$restarts  = New-Object System.Collections.Generic.List[datetime]
$attempt   = 0
$supStart  = Get-Date

Write-SupLog "supervisor started (pid $PID$(if ($Fake) { ', fake WhatsApp' }))"
while ($true) {
    if (-not (Test-Path -LiteralPath $exe)) {
        Write-SupLog "cannot start: $exe is missing (run scripts\update.ps1)"
        Write-SupLog "[$Name] gave up: $exe is missing" $alertLog
        exit 1
    }
    Move-SalesAILog $out; Move-SalesAILog $err
    $started = Get-Date
    $proc = Start-SalesAIBackground -FilePath $exe -ArgumentList $argv -WorkingDirectory $wd -StdOut $out -StdErr $err
    $null = $proc.Handle                       # keep the handle so ExitCode is available in Windows PowerShell 5.1
    Write-SupLog "started (host pid $($proc.Id))"
    Write-State @{ name = $Name; supervisor_pid = $PID; host_pid = $proc.Id; fake = [bool]$Fake
                   supervisor_started_at = $supStart.ToString("o"); started_at = $started.ToString("o")
                   restarts = $restarts.Count; status = "running" }
    $proc.WaitForExit()
    $code = $proc.ExitCode
    $ran  = (Get-Date) - $started
    Write-SupLog ("exited with code {0} after {1:N0} s" -f $code, $ran.TotalSeconds)

    if ($ran -ge $window) { $attempt = 0 }    # it had been healthy: start the back-off over
    $now = Get-Date
    $recent = @($restarts | Where-Object { ($now - $_) -lt $window })
    if ($recent.Count -ge $maxInWin) {
        $msg = "gave up after $($recent.Count) restarts within $($window.TotalMinutes) minutes (last exit code $code); see $err"
        Write-SupLog $msg
        Write-SupLog $msg $alertLog
        Write-State @{ name = $Name; supervisor_pid = $PID; host_pid = $null; fake = [bool]$Fake
                       supervisor_started_at = $supStart.ToString("o"); gave_up_at = $now.ToString("o")
                       restarts = $restarts.Count; status = "gave_up"; last_exit_code = $code }
        exit 1
    }
    $delay = $backoff[[Math]::Min($attempt, $backoff.Count - 1)]
    $attempt++
    Write-SupLog "restarting in $delay s"
    Write-State @{ name = $Name; supervisor_pid = $PID; host_pid = $null; fake = [bool]$Fake
                   supervisor_started_at = $supStart.ToString("o"); restarts = $restarts.Count
                   status = "restarting"; last_exit_code = $code; restart_in_s = $delay }
    Start-Sleep -Seconds $delay
    $restarts.Add((Get-Date))
}
