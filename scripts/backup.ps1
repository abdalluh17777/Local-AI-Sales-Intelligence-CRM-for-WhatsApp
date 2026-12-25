# Backs up the CRM into data\backups\crm_YYYY-MM-DD_HHmmss.zip (Asia/Riyadh time in the name).
# When the API is installed (api\.venv) the API's own backup does it: `uv run python -m app.cli backup`, a
# consistent online SQLite copy (works while the CRM runs), verified by reopening it, plus data\attachments\,
# knowledge\, gateway\auth\ and backup-manifest.json; retention and the mirror copy follow Settings › النسخ
# الاحتياطي. That zip is what `python -m app.cli restore <zip>` and Settings › النسخ الاحتياطي restore.
# Without the API (before the first update) the files are zipped as they are (database with -wal/-shm, folders).
#   -Keep <n>        additionally keep only the newest n backups in data\backups (without -API: default 30)
#   -Mirror <path>   also copy the new zip to this folder (e.g. another disk)
#   -Reason <text>   recorded in the manifest (default "manual")
# Works in Windows PowerShell 5.1 and PowerShell 7.
[CmdletBinding()]
param(
    [ValidateRange(1, 10000)][int]$Keep = 30,
    [string]$Mirror,
    [string]$Reason = "manual"
)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\env.ps1"

$backups = "$Root\data\backups"
New-Item -ItemType Directory -Force -Path $backups | Out-Null
$nameRx = "^crm_\d{4}-\d{2}-\d{2}_\d{6}(_\d{2})?\.zip$"
$zip = $null

if (Test-Path -LiteralPath "$Root\api\.venv\Scripts\python.exe") {
    # --- the API's backup (consistent copy of a live database) ---------------------------------------------------
    Push-Location -LiteralPath "$Root\api"
    $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    try {
        $out = @(& "$Root\tools\uv\uv.exe" run --no-sync python -m app.cli backup --reason $Reason 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $old; Pop-Location }
    $out | Where-Object { $_ -notmatch "^\S+ INFO " } | ForEach-Object { Write-Host $_ }
    if ($code) { Write-Host "Backup failed (exit code $code)." -ForegroundColor Red; exit 1 }
    $line = $out | Where-Object { $_ -match "^backup: (.+\.zip) \(" } | Select-Object -Last 1
    if ($line -and $line -match "^backup: (.+\.zip) \(") { $zip = $Matches[1] }
    if (-not $zip -or -not (Test-Path -LiteralPath $zip)) {
        $zip = (Get-ChildItem -LiteralPath $backups -File -Filter "crm_*.zip" | Sort-Object Name -Descending | Select-Object -First 1).FullName
    }
    $applyKeep = $PSBoundParameters.ContainsKey("Keep")   # otherwise the API's retention setting decides
} else {
    # --- fallback: zip the files as they are (no API yet) ----------------------------------------------------------
    Add-Type -AssemblyName System.IO.Compression.FileSystem   # ZipFile in Windows PowerShell 5.1
    $stamp = Get-Date -Format "yyyy-MM-dd_HHmmss"
    $zip   = "$backups\crm_$stamp.zip"
    $stage = "$Root\cache\tmp\backup_$stamp"
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    $included = @(); $missing = @()
    try {
        $db = @(Get-ChildItem -LiteralPath "$Root\data" -File -Force -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match "^crm\.sqlite(-wal|-shm)?$" })
        if ($db.Count) {
            New-Item -ItemType Directory -Force -Path "$stage\data" | Out-Null
            foreach ($f in $db) { Copy-Item -LiteralPath $f.FullName -Destination "$stage\data\$($f.Name)"; $included += "data\$($f.Name)" }
        } else { $missing += "data\crm.sqlite" }
        foreach ($rel in "gateway\auth", "data\attachments", "knowledge") {
            $src = "$Root\$rel"
            if (Test-Path -LiteralPath $src) {
                New-Item -ItemType Directory -Force -Path (Split-Path -Parent "$stage\$rel") | Out-Null
                Copy-Item -LiteralPath $src -Destination "$stage\$rel" -Recurse -Force
                $included += "$rel\"
            } else { $missing += "$rel\" }
        }
        $fileCount = @(Get-ChildItem -LiteralPath $stage -Recurse -File -Force).Count
        $manifest = [ordered]@{ created_at = (Get-Date).ToString("o"); computer = $env:COMPUTERNAME; root = $Root
                                kind = "files"; reason = $Reason; included = $included; missing = $missing; files = $fileCount }
        [System.IO.File]::WriteAllText("$stage\backup-manifest.json", ($manifest | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding $false))
        $partial = "$zip.partial"
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
        [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $partial, [System.IO.Compression.CompressionLevel]::Optimal, $false)
        Move-Item -LiteralPath $partial -Destination $zip -Force
    } finally {
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Write-Host ("Backup written (files, no API yet): {0} ({1} files)" -f $zip, $fileCount)
    Write-Host ("  included: {0}" -f $(if ($included.Count) { $included -join ", " } else { "(nothing yet)" }))
    if ($missing.Count) { Write-Host ("  not present yet: {0}" -f ($missing -join ", ")) }
    $applyKeep = $true
}

$size = (Get-Item -LiteralPath $zip).Length
Write-Host ("Backup: {0} ({1:N1} KB)" -f $zip, ($size / 1KB))

if ($applyKeep) {
    $old = @(Get-ChildItem -LiteralPath $backups -File -Filter "crm_*.zip" | Where-Object { $_.Name -match $nameRx } |
             Sort-Object Name -Descending | Select-Object -Skip $Keep)
    foreach ($o in $old) { Remove-Item -LiteralPath $o.FullName -Force; Write-Host "  removed old backup $($o.Name)" }
}
if ($Mirror) {
    New-Item -ItemType Directory -Force -Path $Mirror | Out-Null
    Copy-Item -LiteralPath $zip -Destination $Mirror -Force
    Write-Host "  mirrored to $(Join-Path $Mirror (Split-Path -Leaf $zip))"
}
exit 0
