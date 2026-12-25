# One-click start for AI Sales CRM (START_CRM.bat calls this): Ollama (GPU-only), the
# WhatsApp gateway and the API (which also serves the web UI), each under a hidden crash-restart supervisor
# (scripts\supervise.ps1), then a one-screen status and an app window. Parts already answering /health are left
# as they are. Works in Windows PowerShell 5.1 and PowerShell 7.
#   -NoBrowser  (or $env:SALESAI_NO_BROWSER=1)  start everything but do not open a window
#   -NoGateway  do not start the WhatsApp gateway (the CRM works without sending or receiving)
#   -Fake       start the gateway with FAKE_WA=1: a fake WhatsApp driver for demos and training without a phone
# Logs: data\logs\api.log (the app), api.out.log / api.err.log, gateway.out.log / gateway.err.log,
#       supervisor.log, supervisor.alerts.log. Stop everything with scripts\stop.ps1.
[CmdletBinding()]
param([switch]$NoBrowser, [switch]$NoGateway, [switch]$Fake)

. "$PSScriptRoot\env.ps1"

$apiPort = $env:SALESAI_API_PORT             # 8820
$gwPort  = $env:SALESAI_GATEWAY_PORT         # 8821
$apiUrl  = "http://127.0.0.1:$apiPort"
$gwUrl   = "http://127.0.0.1:$gwPort"
$apiPy   = "$Root\api\.venv\Scripts\python.exe"
$gwJs    = "$Root\gateway\dist\server.js"
$logs    = "$Root\data\logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

function Write-Line([string]$Label, [string]$Value, [string]$Color = "Gray") {
    Write-Host ("  {0,-18} " -f $Label) -NoNewline
    Write-Host $Value -ForegroundColor $Color
}

function Get-Supervisors {
    @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" -ErrorAction SilentlyContinue |
      Where-Object { "$($_.CommandLine)" -match [regex]::Escape("$Root\scripts\supervise.ps1") })
}

function Start-Supervisor([string]$Name, [switch]$WithFake) {
    if (@(Get-Supervisors | Where-Object { "$($_.CommandLine)" -match "-Name\s+$Name\b" }).Count) {
        Write-Host "$Name supervisor already running (it restarts $Name by itself)"
        return
    }
    $shell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $argv  = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSScriptRoot\supervise.ps1`" -Name $Name"
    if ($WithFake) { $argv += " -Fake" }
    # ShellExecute (no -Redirect*): the supervisor inherits no handle of this console, so whoever captures this
    # script's output is not kept waiting until the CRM stops.
    $null = Start-Process -FilePath $shell -ArgumentList $argv -WindowStyle Hidden -PassThru
}

function Set-OwnerOnlyAcl([string]$Path) {
    # SPEC 12: WhatsApp sessions readable only by this Windows user (and SYSTEM). Inherited entries are removed;
    # the two grants are inheritable so new session files get the same protection. Idempotent.
    try {
        $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
        try {
            $out = & icacls.exe $Path /inheritance:r /grant:r "*${me}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" 2>&1
            $code = $LASTEXITCODE
        } finally { $ErrorActionPreference = $old }
        if ($code) { throw "icacls exit code $code`: $($out -join ' ')" }
        $others = @((Get-Acl -LiteralPath $Path).Access | Where-Object {
            $sid = try { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { "$($_.IdentityReference)" }
            $sid -ne $me -and $sid -ne "S-1-5-18" })
        if ($others.Count) {
            Write-Warning "gateway\auth still lists: $(($others | ForEach-Object { $_.IdentityReference }) -join ', ')"
        }
    } catch {
        Write-Warning "could not restrict access to $Path ($($_.Exception.Message)); WhatsApp sessions keep the default permissions"
    }
}

function Get-Health {
    # Decoded as UTF-8 from the raw bytes: Windows PowerShell 5.1's Invoke-RestMethod reads a JSON body without a
    # charset as ISO-8859-1, which turned the API's Arabic (message_ar, account labels) into mojibake.
    try {
        $r = Invoke-WebRequest -Uri "$apiUrl/api/health" -UseBasicParsing -TimeoutSec 3
        return ([Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json)
    } catch { return $null }
}

# --- 0. Installed? ---------------------------------------------------------------------------------------------
if (-not (Test-Path $apiPy)) {
    Write-Host ""
    Write-Host "النظام غير مثبّت بعد: لم يُعثر على $apiPy" -ForegroundColor Yellow
    Write-Host "شغّل scripts\setup.ps1 ثم scripts\update.ps1، ثم أعد تشغيل START_CRM.bat."
    exit 1
}
if (-not (Test-Path "$Root\web\dist\index.html")) {
    Write-Host "تنبيه: الواجهة غير مبنية (web\dist)؛ شغّل scripts\update.ps1 لبنائها." -ForegroundColor Yellow
}

# --- 1. Ollama (AI) ----------------------------------------------------------------------------------------------
$global:LASTEXITCODE = 0                       # an earlier failure in this window must not read as one here
& "$PSScriptRoot\start-ollama.ps1"
if ($LASTEXITCODE) {
    Write-Host "تنبيه: الذكاء الاصطناعي غير متاح الآن؛ يعمل النظام دونه (السبب أعلاه)." -ForegroundColor Yellow
}

# --- 2. WhatsApp gateway (Node) ----------------------------------------------------------------------------------
$started = @()
$wantGateway = -not $NoGateway
if ($wantGateway -and -not (Test-Path $gwJs)) {
    Write-Host "بوابة واتساب غير مبنية ($gwJs)؛ شغّل scripts\update.ps1. سيعمل النظام دون إرسال أو استقبال." -ForegroundColor Yellow
    $wantGateway = $false
}
if ($wantGateway) {
    New-Item -ItemType Directory -Force -Path "$Root\gateway\auth" | Out-Null
    Set-OwnerOnlyAcl "$Root\gateway\auth"
    $running = $null
    try { $running = Invoke-RestMethod -Uri "$gwUrl/health" -TimeoutSec 2 } catch {}
    if ($running) {
        Write-Host "gateway already running on $gwUrl"
        if ($Fake -and -not $running.fake) {
            Write-Host "تنبيه: البوابة تعمل بالوضع الحقيقي؛ أوقفها (scripts\stop.ps1) ثم شغّل بـ -Fake." -ForegroundColor Yellow
        }
    } else {
        Start-Supervisor "gateway" -WithFake:$Fake
        $started += [pscustomobject]@{ Name = "gateway"; Url = "$gwUrl/health"; Log = "$logs\gateway.err.log" }
    }
}

# --- 3. API + web UI (Python) ------------------------------------------------------------------------------------
if (Test-SalesAIUrl "$apiUrl/health") {
    Write-Host "API already running on $apiUrl"
} else {
    Start-Supervisor "api"
    $started += [pscustomobject]@{ Name = "API"; Url = "$apiUrl/health"; Log = "$logs\api.err.log" }
}

# --- 4. Wait for health (up to 60 s) -----------------------------------------------------------------------------
$deadline = (Get-Date).AddSeconds(60)
$pending = @($started)
while ($pending.Count -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $pending = @($pending | Where-Object { -not (Test-SalesAIUrl $_.Url) })
}
foreach ($p in $pending) {
    Write-Host "$($p.Name) لم يستجب على $($p.Url) خلال 60 ثانية؛ المشرف يواصل المحاولة. راجع $($p.Log)" -ForegroundColor Red
    if (Test-Path -LiteralPath $p.Log) { Get-Content -LiteralPath $p.Log -Tail 8 | ForEach-Object { Write-Host "    $_" } }
}
if (@($pending | Where-Object { $_.Name -eq "API" }).Count) { exit 1 }

# --- 5. Model on the GPU (up to 60 s) ----------------------------------------------------------------------------
# The API's model keeper (api\app\ai\keeper.py) loads the model on the GPU as soon as the API starts and keeps it
# loaded while the CRM runs. Its state is in the unauthenticated /api/health component `ollama` (the same fields as
# GET /api/ai/status: loaded, loading, warmed_at, last_ping_at, message_ar): poll it every second until the model is
# loaded, the load failed, or the keeper is off in the settings.
$modelState = "unknown"
$model = $null
$modelClock = [Diagnostics.Stopwatch]::StartNew()
$announced = $false
while ($modelClock.Elapsed.TotalSeconds -lt 60) {
    $h = Get-Health
    $model = if ($h) { $h.components.ollama } else { $null }
    if ($model -and $model.status -ne "checking") {
        if ($model.loaded -and -not $model.loading) { $modelState = "loaded"; break }
        if ($model.enabled -eq $false -or $model.keep_loaded -eq $false) { $modelState = "off"; break }
        if ($model.load_error) { $modelState = "error"; break }
    }
    if (-not $announced) { Write-Host "جارٍ تحميل النموذج على كرت الشاشة…"; $announced = $true }
    Start-Sleep -Seconds 1
}
if ($modelState -eq "unknown") { $modelState = if ($model -and $model.status -in "ok", "checking") { "loading" } else { "error" } }
$modelSeconds = [Math]::Round($modelClock.Elapsed.TotalSeconds)

# --- 6. Status screen --------------------------------------------------------------------------------------------
# The API caches component checks for ~5 s: wait for the first results, and for a gateway that answers its own
# /health but is still cached as unreachable (it was started a moment ago).
$health = Get-Health
for ($i = 0; $i -lt 16 -and $health; $i++) {
    $checking = @($health.components.PSObject.Properties | Where-Object { $_.Value.status -eq "checking" }).Count
    $gwStale = $wantGateway -and -not $health.components.gateway.reachable -and (Test-SalesAIUrl "$gwUrl/health")
    if (-not $checking -and -not $gwStale) { break }
    Start-Sleep -Milliseconds 500
    $health = Get-Health
}
$lan = @(Get-NetTCPConnection -LocalPort $apiPort -State Listen -ErrorAction SilentlyContinue |
         Where-Object { $_.LocalAddress -in "0.0.0.0", "::" }).Count -gt 0

Write-Host ""
Write-Host "================ AI Sales CRM ================" -ForegroundColor Cyan
Write-Line "الواجهة" $apiUrl "Green"
if ($lan) {
    $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
             Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
             ForEach-Object { "http://$($_.IPAddress):$apiPort" })
    Write-Line "الشبكة المحلية" $(if ($ips.Count) { $ips -join "  " } else { "مفعّلة" }) "Green"
} else {
    Write-Line "الشبكة المحلية" "غير مفعّلة (الإعدادات › الوصول من الشبكة المحلية)"
}
if ($health) {
    Write-Line "الخادم" "يعمل (الإصدار $($health.version)، قاعدة البيانات: $($health.db))" $(if ($health.db -eq "ok") { "Green" } else { "Red" })
    $ai = $health.components.ollama
    if ($ai -and $modelState -ne "loaded" -and $ai.loaded -and -not $ai.loading) { $modelState = "loaded" }
    if (-not $ai) {
        Write-Line "الذكاء الاصطناعي" "غير متاح" "Yellow"
    } elseif ($modelState -eq "loaded" -and $ai.status -eq "ok") {
        Write-Line "الذكاء الاصطناعي" ("النموذج {0} محمّل على كرت الشاشة ({1:0.#}%)" -f $ai.model, [double]$ai.gpu_percent) "Green"
    } elseif ($modelState -eq "loaded") {
        # loaded, but partly on the CPU (degraded): the GPU-only policy is violated
        $why = if ($ai.warning_ar) { $ai.warning_ar } else { $ai.message_ar }
        Write-Line "الذكاء الاصطناعي" $why "Red"
    } elseif ($modelState -eq "off") {
        $why = if ($ai.enabled -eq $false) { "معطّل من الإعدادات" } else { "النموذج $($ai.model) جاهز (الإبقاء محمّلًا معطّل في الإعدادات؛ يُحمَّل عند أول طلب)" }
        Write-Line "الذكاء الاصطناعي" $why "Yellow"
    } elseif ($modelState -eq "loading") {
        Write-Line "الذكاء الاصطناعي" "جارٍ تحميل النموذج… (لم يكتمل خلال $modelSeconds ثانية؛ يتابع النظام التحميل)" "Yellow"
    } else {
        $why = if ($ai.message_ar) { $ai.message_ar } else { $ai.status }
        Write-Line "الذكاء الاصطناعي" $why "Red"
    }
    $gw = $health.components.gateway
    if ($NoGateway) {
        Write-Line "بوابة واتساب" "لم تُشغَّل (-NoGateway)" "Yellow"
    } elseif (-not $gw -or -not $gw.reachable) {
        Write-Line "بوابة واتساب" "لا تستجيب؛ راجع $logs\gateway.err.log" "Red"
    } else {
        $mode = if ($gw.fake) { "وضع تجريبي (FAKE_WA)" } else { "الوضع الحقيقي" }
        $accounts = @($gw.accounts)
        Write-Line "بوابة واتساب" "تعمل — $mode — الحسابات: $($accounts.Count)" $(if ($gw.fake) { "Yellow" } else { "Green" })
        foreach ($a in $accounts) {
            $connected = $a.state -eq "connected"
            $label = if ($a.phone) { "$($a.label) ($($a.phone))" } else { $a.label }
            $text = if ($connected) { "متصل" } else { "غير متصل ($($a.state))" }
            Write-Line "" "• $label`: $text" $(if ($connected) { "Green" } else { "Yellow" })
        }
        if (-not $accounts.Count) { Write-Line "" "لا حسابات بعد: الإعدادات › حسابات واتساب" }
    }
} else {
    Write-Line "الخادم" "لا يجيب على /api/health" "Red"
}
Write-Line "السجلات" $logs
Write-Line "الإيقاف" "STOP_CRM.bat (إيقاف كامل وتحرير كرت الشاشة)"
Write-Host "==============================================" -ForegroundColor Cyan

# --- 7. App window -----------------------------------------------------------------------------------------------
if ($NoBrowser -or $env:SALESAI_NO_BROWSER) { exit 0 }
# Chrome or Edge as a standalone app window with its own profile inside the project (cookies and site data stay
# in cache\browser, not on C:); fall back to the default browser.
$browsers = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
              "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
              "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
              "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
              "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
$browser = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($browser) {
    Start-Process -FilePath $browser -ArgumentList "--app=$apiUrl", "--user-data-dir=`"$Root\cache\browser`"",
        "--no-first-run", "--no-default-browser-check"
} else {
    Start-Process $apiUrl
}
exit 0
