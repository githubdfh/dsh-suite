#Requires -Version 5.1
# Cross-component verification: launcher self-check + compaction structure +
# gate dry-run + repo cleanliness. Exit 0 when nothing FAILs.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\verify-all.ps1
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $root 'scripts\suite-common.ps1')
$suite = Get-Suite -Root $root
$launcher = ($suite.components | Where-Object { $_.id -eq 'launcher' }).path
$comp = ($suite.components | Where-Object { $_.id -eq 'compaction' }).path
$fail = 0
$warn = 0

function Report([string]$Name, [string]$State, [string]$Detail) {
    Write-Host "[$State] $Name - $Detail"
    if ($State -eq 'FAIL') { $script:fail++ }
    if ($State -eq 'WARN') { $script:warn++ }
}

# 1. launcher self-check (includes UI anchors, compaction freshness, gate health)
$vl = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $launcher 'verify-launcher.ps1') -Channel next 2>&1
$summary = @($vl) | Select-String -Pattern '^summary:' | Select-Object -Last 1
if ($LASTEXITCODE -eq 0) {
    Report 'verify-launcher' 'PASS' $summary.Line
} else {
    Report 'verify-launcher' 'FAIL' $summary.Line
    @($vl) | Select-String -Pattern '^\[FAIL\]|^\[WARN\]' | ForEach-Object { Write-Host "    $($_.Line)" }
}

# 2. compaction patch structure
Push-Location $comp
$null = node check-patch.mjs 2>&1
$code = $LASTEXITCODE
Pop-Location
if ($code -eq 0) { Report 'check-patch.mjs' 'PASS' 'YAML OK' } else { Report 'check-patch.mjs' 'FAIL' "exit $code" }

# 3. gate dry-run against the installed version
$dshPkg = Join-Path $suite.dshRoot 'package.json'
$installed = (Get-Content -Raw -LiteralPath $dshPkg | ConvertFrom-Json).version
$null = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $launcher 'compat-gate.ps1') -TargetVersion $installed -ReportOnly 2>&1
if ($LASTEXITCODE -eq 0) { Report 'gate dry-run' 'PASS' "clear for $installed" } else { Report 'gate dry-run' 'FAIL' "exit $LASTEXITCODE" }

# 4. repo cleanliness (uncommitted work is a WARN, not a FAIL)
foreach ($c in $suite.components) {
    $dirty = @(git -C $c.path status --porcelain 2>$null)
    if ($dirty.Count -eq 0) {
        Report "repo $($c.id)" 'PASS' (git -C $c.path log -1 --format='%h %s' 2>$null)
    } else {
        Report "repo $($c.id)" 'WARN' "$($dirty.Count) uncommitted change(s)"
    }
}

# 5. pending decision is informational
$decision = Join-Path $launcher 'update-blocked.json'
if (Test-Path -LiteralPath $decision) {
    $d = Get-Content -Raw -LiteralPath $decision -Encoding UTF8 | ConvertFrom-Json
    Report 'pending decision' 'WARN' "update to $($d.target) awaits assessment"
}

Write-Host ''
Write-Host "verify-all: FAIL=$fail WARN=$warn"
if ($fail -gt 0) { exit 1 }
exit 0
