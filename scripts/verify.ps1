# One-command verification after any change. Runs, in order:
#   API      uv run pytest -q, uv run ruff check .
#   gateway  npm test, npm run typecheck, npm run build
#   web      npm run gen:api, npm run typecheck, npm run lint, npm run build, npm run test:e2e, and the same e2e
#            suites on React's development build (npm run test:e2e:react-dev: React warnings such as duplicate
#            sibling keys fail there; the production build hides them)
#   stack    (unless -NoStack) the full-stack acceptance scenario, api\tests\acceptance\run.py: a TEMPORARY copy
#            of data\crm.sqlite in cache\acceptance\<time>, API + fake-mode gateway on free ports, the
#            full walk (login ... reports), a pass/fail table with timings, everything stopped afterwards. The real
#            database and the running CRM are never touched.
# Options: -NoStack (skip the acceptance run), -RequireAi (the acceptance run fails instead of skipping the AI and
#          voice steps when the model or Whisper is missing), -Keep (keep the acceptance work folder),
#          -Only api,gateway,web,stack (run a subset).
# Logs go to cache\verify\<check>.log. Exit code 1 when anything fails. Works in Windows PowerShell 5.1 and 7.
[CmdletBinding()]
param([switch]$NoStack, [switch]$RequireAi, [switch]$Keep, [string[]]$Only)

. "$PSScriptRoot\env.ps1"
$ProgressPreference = "SilentlyContinue"
$LogDir = "$Root\cache\verify"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$env:PYTHONIOENCODING = "utf-8"
$uv = "$Root\tools\uv\uv.exe"
$npm = "$Root\tools\node\npm.cmd"

$results = New-Object System.Collections.Generic.List[object]

function Get-Counts([string]$Text) {
    $patterns = @(
        "(passed \d+, failed \d+, skipped \d+)",  # acceptance run
        "(\d+ passed[^\r\n]*)",          # pytest / playwright summary
        "(Tests\s+\d+ passed[^\r\n]*)",  # vitest
        "(All checks passed!)",           # ruff
        "(Found \d+ errors?)"
    )
    foreach ($p in $patterns) {
        $m = [regex]::Matches($Text, $p)
        if ($m.Count -gt 0) { return $m[$m.Count - 1].Groups[1].Value.Trim() }
    }
    return ""
}

function Invoke-Check([string]$Group, [string]$Name, [string]$Dir, [string]$Exe, [string[]]$Arguments) {
    $log = Join-Path $LogDir ((($Group + "-" + $Name) -replace "[^A-Za-z0-9_.-]", "_") + ".log")
    Write-Host ("==> {0}: {1}" -f $Group, $Name) -ForegroundColor Cyan
    $sw = [Diagnostics.Stopwatch]::StartNew()
    Push-Location $Dir
    $old = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } | Out-File -FilePath $log -Encoding utf8
        $code = $LASTEXITCODE
    } catch {
        "$_" | Out-File -FilePath $log -Append -Encoding utf8
        $code = 1
    } finally {
        $ErrorActionPreference = $old
        Pop-Location
    }
    $sw.Stop()
    $text = if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Raw -Encoding UTF8 } else { "" }
    $status = if ($code -eq 0) { "PASS" } else { "FAIL" }
    $results.Add([pscustomobject]@{
        group = $Group; check = $Name; result = $status; seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
        detail = (Get-Counts $text); log = $log
    })
    $color = if ($status -eq "PASS") { "Green" } else { "Red" }
    Write-Host ("    {0} in {1:N1} s  {2}" -f $status, $sw.Elapsed.TotalSeconds, (Get-Counts $text)) -ForegroundColor $color
    if ($status -eq "FAIL") {
        Get-Content -LiteralPath $log -Tail 25 -Encoding UTF8 | ForEach-Object { Write-Host "      $_" }
    }
}

function Want([string]$Part) { return (-not $Only) -or ($Only -contains $Part) }

if (Want "api") {
    Invoke-Check "api" "pytest" "$Root\api" $uv @("run", "pytest", "-q", "-p", "no:cacheprovider")
    Invoke-Check "api" "ruff" "$Root\api" $uv @("run", "ruff", "check", ".")
}
if (Want "gateway") {
    Invoke-Check "gateway" "test" "$Root\gateway" $npm @("test")
    Invoke-Check "gateway" "typecheck" "$Root\gateway" $npm @("run", "typecheck")
    Invoke-Check "gateway" "build" "$Root\gateway" $npm @("run", "build")
}
if (Want "web") {
    Invoke-Check "web" "gen-api" "$Root\web" $npm @("run", "gen:api")
    Invoke-Check "web" "typecheck" "$Root\web" $npm @("run", "typecheck")
    Invoke-Check "web" "lint" "$Root\web" $npm @("run", "lint")
    Invoke-Check "web" "build" "$Root\web" $npm @("run", "build")
    Invoke-Check "web" "e2e" "$Root\web" $npm @("run", "test:e2e")
    Invoke-Check "web" "e2e-react-dev" "$Root\web" $npm @("run", "test:e2e:react-dev")
}
if ((Want "stack") -and -not $NoStack) {
    $acceptance = @("run", "python", "tests\acceptance\run.py")
    if ($RequireAi) { $acceptance += "--require-ai" }
    if ($Keep) { $acceptance += "--keep" }
    Invoke-Check "stack" "acceptance" "$Root\api" $uv $acceptance
    $stackLog = ($results | Where-Object { $_.group -eq "stack" } | Select-Object -Last 1).log
    if ($stackLog -and (Test-Path -LiteralPath $stackLog)) {
        Write-Host ""
        $lines = Get-Content -LiteralPath $stackLog -Encoding UTF8
        $start = ($lines | Select-String -Pattern "^step\s+result" | Select-Object -Last 1).LineNumber
        if ($start) { $lines[($start - 1)..($lines.Count - 1)] | ForEach-Object { Write-Host $_ } }
    }
}

Write-Host ""
Write-Host "Verification summary" -ForegroundColor Cyan
$results | Format-Table group, check, result, seconds, detail -AutoSize | Out-String -Width 200 | Write-Host
$failed = @($results | Where-Object { $_.result -ne "PASS" })
if ($failed.Count) {
    Write-Host ("{0} check(s) failed; logs in {1}" -f $failed.Count, $LogDir) -ForegroundColor Red
    exit 1
}
Write-Host "All checks passed." -ForegroundColor Green
exit 0
