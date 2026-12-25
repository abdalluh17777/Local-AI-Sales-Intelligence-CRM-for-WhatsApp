# Health check of the installation and the running system; prints one line per check (ok / warn / FAIL).
#   -Json   print the results as JSON instead (for support or another tool)
# Exit code 1 when any check fails, else 0. Read-only: starts and changes nothing.
# Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param([switch]$Json)

. "$PSScriptRoot\env.ps1"
$ProgressPreference = "SilentlyContinue"

$results = New-Object System.Collections.Generic.List[object]
function Add-Check([string]$Group, [string]$Check, [string]$Status, [string]$Detail) {
    $results.Add([pscustomobject]@{ group = $Group; check = $Check; status = $Status; detail = $Detail })
}
function Get-Version([string]$Exe, [string[]]$Arguments = @("--version")) {
    if (-not (Test-Path -LiteralPath $Exe)) { return $null }
    $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    try { $out = @(& $Exe @Arguments 2>&1 | ForEach-Object { "$_" }) } catch { $out = @() } finally { $ErrorActionPreference = $old }
    return ($out | Where-Object { $_ -match "\d+\.\d+" } | Select-Object -Last 1)
}
function Get-Json([string]$Url, [int]$TimeoutSec = 3) {
    # UTF-8 from the raw bytes: Windows PowerShell 5.1's Invoke-RestMethod reads a JSON body without a charset as
    # ISO-8859-1 (the API's Arabic message_ar would print as mojibake).
    try {
        $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec
        return ([Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json)
    } catch { return $null }
}
function Format-Size([double]$Bytes) { "{0:N1} GB" -f ($Bytes / 1GB) }

# --- 1. Tools --------------------------------------------------------------------------------------------------
$tools = [ordered]@{
    "uv"     = @("$Root\tools\uv\uv.exe", @("--version"))
    "node"   = @("$Root\tools\node\node.exe", @("--version"))
    "npm"    = @("$Root\tools\node\npm.cmd", @("--version"))
    "ollama" = @("$Root\tools\ollama\ollama.exe", @("--version"))
}
foreach ($k in $tools.Keys) {
    $v = Get-Version $tools[$k][0] $tools[$k][1]
    if ($v) { Add-Check "tools" $k "ok" "$("$v".Trim())" } else { Add-Check "tools" $k "fail" "missing: $($tools[$k][0]) (run scripts\setup.ps1)" }
}
$py = "$Root\api\.venv\Scripts\python.exe"
$pyv = Get-Version $py
if ($pyv) { Add-Check "tools" "python venv" "ok" "$("$pyv".Trim()) ($py)" }
else { Add-Check "tools" "python venv" "fail" "missing: $py (run scripts\update.ps1)" }

# A powershell.bat / powershell.cmd earlier on PATH than powershell.exe (e.g. a stray
# C:\Windows\System32\powershell.bat) hijacks every bare `powershell` call made from cmd.exe. The project's
# launchers use the absolute path (START_CRM.bat, start.ps1) and env.ps1 puts WindowsPowerShell\v1.0 first, so
# this only warns; other programs on this PC may still be affected.
function Resolve-OnPath([string]$Name, [string]$PathValue) {
    $exts = @(("$env:PATHEXT" -split ";") | Where-Object { $_ })
    if (-not $exts) { $exts = @(".COM", ".EXE", ".BAT", ".CMD") }
    foreach ($dir in ("$PathValue" -split ";")) {
        if (-not $dir) { continue }
        foreach ($ext in $exts) {
            $candidate = Join-Path ([Environment]::ExpandEnvironmentVariables($dir.Trim('"'))) ($Name + $ext)
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
        }
    }
    return $null
}
$systemPath = @([Environment]::GetEnvironmentVariable("Path", "Machine"), [Environment]::GetEnvironmentVariable("Path", "User")) -join ";"
$shadows = @(foreach ($pv in $systemPath, $env:PATH) {
    $hit = Resolve-OnPath "powershell" $pv
    if ($hit -and -not ($hit -like "*\powershell.exe")) { $hit }
}) | Sort-Object -Unique
# also a latent one: such a file in System32 or any PATH folder wins as soon as that folder comes first on PATH
$latent = @(foreach ($dir in (@("$env:SystemRoot\System32", "$env:SystemRoot") + ("$systemPath;$env:PATH" -split ";"))) {
    if (-not $dir) { continue }
    foreach ($nm in "powershell.bat", "powershell.cmd") {
        $f = Join-Path ([Environment]::ExpandEnvironmentVariables($dir.Trim('"'))) $nm
        if (Test-Path -LiteralPath $f -PathType Leaf) { (Resolve-Path -LiteralPath $f).Path }
    }
}) | Sort-Object -Unique
if ($shadows) {
    Add-Check "tools" "powershell on PATH" "warn" ("bare 'powershell' resolves to $($shadows -join ', ') instead of powershell.exe " +
        "(the CRM launchers use the full path; rename or delete that file to fix other programs)")
} elseif ($latent) {
    Add-Check "tools" "powershell on PATH" "warn" ("$($latent -join ', ') would shadow powershell.exe for a program whose PATH " +
        "lists that folder first (the CRM launchers use the full path; rename or delete it)")
} else {
    Add-Check "tools" "powershell on PATH" "ok" "bare 'powershell' resolves to powershell.exe"
}

# --- 2. Build outputs ------------------------------------------------------------------------------------------
foreach ($nm in "gateway", "web") {
    if (Test-Path -LiteralPath "$Root\$nm\node_modules") { Add-Check "build" "$nm\node_modules" "ok" "present" }
    else { Add-Check "build" "$nm\node_modules" "fail" "missing (run scripts\update.ps1)" }
}
foreach ($f in @("web\dist\index.html", "gateway\dist\server.js")) {
    $item = Get-Item -LiteralPath "$Root\$f" -ErrorAction SilentlyContinue
    if ($item) { Add-Check "build" ($f -replace "\\[^\\]+$", "") "ok" ("built {0:yyyy-MM-dd HH:mm}" -f $item.LastWriteTime) }
    else { Add-Check "build" ($f -replace "\\[^\\]+$", "") "fail" "missing $f (run scripts\update.ps1)" }
}

# --- 3. Ollama -------------------------------------------------------------------------------------------------
$base = $env:CRM_OLLAMA_URL
$model = $env:CRM_MODEL
$ver = Get-Json "$base/api/version" 2
if (-not $ver) {
    Add-Check "ai" "ollama" "fail" "not reachable at $base (START_CRM.bat or scripts\start-ollama.ps1 starts it)"
} else {
    Add-Check "ai" "ollama" "ok" "version $($ver.version) at $base"
    $tags = Get-Json "$base/api/tags" 10
    $names = @($tags.models | ForEach-Object { $_.name })
    if ($names -contains "$model`:latest" -or $names -contains $model) { Add-Check "ai" "model $model" "ok" "installed" }
    else { Add-Check "ai" "model $model" "fail" "not installed (scripts\start-ollama.ps1 creates it)" }
    $ps = Get-Json "$base/api/ps" 5
    $loaded = @($ps.models | Where-Object { $_.name -eq "$model`:latest" -or $_.name -eq $model }) | Select-Object -First 1
    # The running API's model keeper loads the model at start-up and keeps it loaded (health component `ollama`).
    $keeper = (Get-Json "http://127.0.0.1:$($env:SALESAI_API_PORT)/api/health" 3).components.ollama
    if (-not $loaded) {
        if (-not $keeper) {
            Add-Check "ai" "model on GPU" "ok" "غير محمّل (يُحمَّل عند تشغيل النظام)"
        } elseif ($keeper.enabled -eq $false -or $keeper.keep_loaded -eq $false) {
            Add-Check "ai" "model on GPU" "ok" "غير محمّل (الإبقاء محمّلًا معطّل في إعدادات الذكاء الاصطناعي؛ يُحمَّل عند أول طلب)"
        } elseif ($keeper.loading) {
            Add-Check "ai" "model on GPU" "warn" "غير محمّل بعد: جارٍ تحميله على كرت الشاشة"
        } elseif ($keeper.load_error) {
            Add-Check "ai" "model on GPU" "fail" "غير محمّل والنظام يعمل: $($keeper.message_ar)"
        } else {
            Add-Check "ai" "model on GPU" "warn" "غير محمّل والنظام يعمل؛ يعيد النظام تحميله خلال ثوانٍ ($($keeper.message_ar))"
        }
    } else {
        $size = [double]$loaded.size; $vram = [double]$loaded.size_vram
        $pct = if ($size) { [Math]::Round(100 * $vram / $size, 1) } else { 0 }
        $until = try { " حتى {0:HH:mm}" -f ([datetime]$loaded.expires_at) } catch { "" }
        $detail = "{0}% في ذاكرة كرت الشاشة ({1} من {2})، يبقى محمّلًا{3}" -f $pct, (Format-Size $vram), (Format-Size $size), $until
        if ($pct -ge 100) {
            Add-Check "ai" "model on GPU" "ok" "محمّل — $detail"
        } else {
            Add-Check "ai" "model on GPU" "fail" "على المعالج — $detail؛ يخالف سياسة كرت الشاشة فقط: أغلق البرامج التي تستخدم كرت الشاشة ثم أعد تشغيل Ollama"
        }
    }
}

# --- 4. Ports and services ---------------------------------------------------------------------------------------
$svc = @(
    [pscustomobject]@{ Name = "API"; Port = [int]$env:SALESAI_API_PORT; Health = "http://127.0.0.1:$($env:SALESAI_API_PORT)/health" },
    [pscustomobject]@{ Name = "gateway"; Port = [int]$env:SALESAI_GATEWAY_PORT; Health = "http://127.0.0.1:$($env:SALESAI_GATEWAY_PORT)/health" }
)
foreach ($s in $svc) {
    $listen = @(Get-NetTCPConnection -LocalPort $s.Port -State Listen -ErrorAction SilentlyContinue) | Select-Object -First 1
    if (-not $listen) { Add-Check "services" "port $($s.Port) ($($s.Name))" "ok" "free (not running)"; continue }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($listen.OwningProcess)" -ErrorAction SilentlyContinue
    $ours = $proc -and ("$($proc.ExecutablePath) $($proc.CommandLine)" -match [regex]::Escape($Root))
    $h = Get-Json $s.Health 3
    if ($ours -and $h) {
        $extra = if ($s.Name -eq "gateway" -and $h.fake) { ", FAKE_WA" } else { "" }
        Add-Check "services" "port $($s.Port) ($($s.Name))" "ok" "serving (pid $($listen.OwningProcess)$extra)"
    } elseif ($ours) {
        Add-Check "services" "port $($s.Port) ($($s.Name))" "warn" "CRM process (pid $($listen.OwningProcess)) does not answer $($s.Health)"
    } else {
        Add-Check "services" "port $($s.Port) ($($s.Name))" "fail" "in use by another program: $($proc.Name) (pid $($listen.OwningProcess))"
    }
}
foreach ($nm in "api", "gateway") {
    $statePath = "$Root\data\run\supervisor-$nm.json"
    $st = $null
    if (Test-Path -LiteralPath $statePath) { try { $st = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json } catch {} }
    $alive = $st -and (Get-Process -Id $st.supervisor_pid -ErrorAction SilentlyContinue)
    if ($alive) {
        $status = if ($st.status -eq "running") { "ok" } else { "warn" }
        Add-Check "services" "supervisor $nm" $status ("{0}, {1} restart(s) since {2}" -f $st.status, $st.restarts, $st.supervisor_started_at)
    } elseif ($st -and $st.status -eq "gave_up") {
        Add-Check "services" "supervisor $nm" "fail" "gave up (see data\logs\supervisor.alerts.log)"
    } else {
        Add-Check "services" "supervisor $nm" "ok" "not running (START_CRM.bat starts it)"
    }
}

# --- 5. Data, secrets, backups, disk -----------------------------------------------------------------------------
if (Test-Path -LiteralPath "$Root\data\secrets.json") { Add-Check "data" "data\secrets.json" "ok" "present" }
else { Add-Check "data" "data\secrets.json" "warn" "missing (created at the first start of the API or gateway)" }
$db = Get-Item -LiteralPath "$Root\data\crm.sqlite" -ErrorAction SilentlyContinue
if ($db) { Add-Check "data" "database" "ok" ("data\crm.sqlite, {0:N1} MB" -f ($db.Length / 1MB)) }
else { Add-Check "data" "database" "warn" "not created yet (the API creates it at its first start)" }
$last = Get-ChildItem -LiteralPath "$Root\data\backups" -File -Filter "crm_*.zip" -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $last) {
    Add-Check "data" "last backup" "warn" "none yet (scripts\backup.ps1)"
} else {
    $age = (Get-Date) - $last.LastWriteTime
    $status = if ($age.TotalHours -le 26) { "ok" } elseif ($age.TotalHours -le 72) { "warn" } else { "fail" }
    Add-Check "data" "last backup" $status ("{0} ({1:N1} h ago)" -f $last.Name, $age.TotalHours)
}
$auth = "$Root\gateway\auth"
if (Test-Path -LiteralPath $auth) {
    try {
        $acl = Get-Acl -LiteralPath $auth
        $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $others = @($acl.Access | Where-Object {
            $sid = try { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { "$($_.IdentityReference)" }
            $sid -ne $me -and $sid -ne "S-1-5-18" })
        if ($acl.AreAccessRulesProtected -and -not $others.Count) { Add-Check "data" "gateway\auth access" "ok" "this user and SYSTEM only" }
        else { Add-Check "data" "gateway\auth access" "warn" "open to others; START_CRM.bat restricts it" }
    } catch { Add-Check "data" "gateway\auth access" "warn" "could not read the ACL: $($_.Exception.Message)" }
} else {
    Add-Check "data" "gateway\auth access" "ok" "no WhatsApp session yet"
}
$drive = Get-PSDrive -Name ($Root.Substring(0, 1)) -ErrorAction SilentlyContinue
if ($drive) {
    $free = [double]$drive.Free
    $status = if ($free -ge 20GB) { "ok" } elseif ($free -ge 5GB) { "warn" } else { "fail" }
    Add-Check "data" "disk $($drive.Name):" $status "$(Format-Size $free) free"
}

# --- 6. Optional components --------------------------------------------------------------------------------------
$chromium = @(Get-ChildItem -LiteralPath $env:PLAYWRIGHT_BROWSERS_PATH -Directory -Filter "chromium-*" -ErrorAction SilentlyContinue)
if ($chromium.Count) { Add-Check "extras" "playwright chromium" "ok" "$($chromium.Name -join ', ') (quote PDFs)" }
else { Add-Check "extras" "playwright chromium" "warn" "missing: quote PDFs unavailable (scripts\update.ps1 installs it)" }
$whisper = Get-ChildItem -LiteralPath "$Root\models\whisper" -Directory -Filter "models--*" -ErrorAction SilentlyContinue
$turbo = @($whisper | Where-Object { $_.Name -match "large-v3-turbo" })
if ($turbo.Count) { Add-Check "extras" "whisper model" "ok" "$($turbo[0].Name)" }
elseif ($whisper) { Add-Check "extras" "whisper model" "warn" "large-v3-turbo missing (found: $($whisper.Name -join ', '))" }
else { Add-Check "extras" "whisper model" "warn" "models\whisper is empty (voice notes)" }
# Whisper runtime: faster-whisper and the CUDA 12 wheels in api\.venv (uv sync --extra voice). The voice
# endpoints are GPU-only: without these they answer 503 voice_unavailable and never fall back to the CPU.
$site = "$Root\api\.venv\Lib\site-packages"
$fw = Test-Path -LiteralPath "$site\faster_whisper"
$cudnn = @(Get-ChildItem -LiteralPath "$site\nvidia\cudnn\bin" -Filter "cudnn*.dll" -ErrorAction SilentlyContinue).Count
$cublas = @(Get-ChildItem -LiteralPath "$site\nvidia\cublas\bin" -Filter "cublas*.dll" -ErrorAction SilentlyContinue).Count
if ($fw -and $cudnn -and $cublas) { Add-Check "extras" "whisper runtime" "ok" "faster-whisper + cuBLAS/cuDNN (CUDA 12) in api\.venv" }
elseif ($fw) { Add-Check "extras" "whisper runtime" "warn" "CUDA 12 wheels missing: run scripts\update.ps1 (uv sync --extra voice)" }
else { Add-Check "extras" "whisper runtime" "warn" "faster-whisper not installed: run scripts\update.ps1 (uv sync --extra voice)" }

# --- Output ------------------------------------------------------------------------------------------------------
$failed = @($results | Where-Object { $_.status -eq "fail" }).Count
if ($Json) {
    $doc = [ordered]@{ root = $Root; time = (Get-Date).ToString("o"); ok = ($failed -eq 0); checks = $results }
    Write-Output ($doc | ConvertTo-Json -Depth 4)
} else {
    Write-Host ""
    Write-Host "AI Sales CRM doctor ($Root)" -ForegroundColor Cyan
    $group = ""
    foreach ($r in $results) {
        if ($r.group -ne $group) { $group = $r.group; Write-Host ""; Write-Host "[$group]" -ForegroundColor Cyan }
        $tag, $color = switch ($r.status) { "ok" { "  ok ", "Green" } "warn" { "warn ", "Yellow" } default { "FAIL ", "Red" } }
        Write-Host ("  {0}" -f $tag) -ForegroundColor $color -NoNewline
        Write-Host ("{0,-26} {1}" -f $r.check, $r.detail)
    }
    $warned = @($results | Where-Object { $_.status -eq "warn" }).Count
    Write-Host ""
    Write-Host ("{0} checks: {1} ok, {2} warning(s), {3} failure(s)" -f $results.Count, ($results.Count - $warned - $failed), $warned, $failed) -ForegroundColor $(if ($failed) { "Red" } elseif ($warned) { "Yellow" } else { "Green" })
}
exit $(if ($failed) { 1 } else { 0 })
