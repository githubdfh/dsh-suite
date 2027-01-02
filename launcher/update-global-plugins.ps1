#Requires -Version 5.1
<#
.SYNOPSIS
  Keep explicitly configured global npm copies of non-official DSH plugins on
  the same verified, compatible official release as the profile copies.

.DESCRIPTION
  DSH validates globally installed plugin packages during `dsh plugin add`.
  A stale global dsh-live-compact copy can therefore block profile updates even
  when the profile itself is correct. Only policy entries with
  `"globalNpm": true` are considered. The existing planner's official-source
  selection, checksum verification, manifest validation and DSH compatibility
  rules are reused through its `--global-npm` mode.

  Run only while DSH is closed; update-dsh.ps1 holds update.lock around this.
  Exit codes: 0 all fine; 1 an update failed and was restored; 2 planner error.
#>
param(
    [string]$DshVersion = '',
    [string]$PolicyFile = '',
    [switch]$ReportOnly
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $PolicyFile) { $PolicyFile = Join-Path $scriptDir 'plugin-update-policy.json' }

function Write-GLog([string]$Message, [string]$Level = 'INFO') {
    if ($Level -eq 'INFO') { Write-Host $Message } else { Write-Host "[$Level] $Message" }
}

function Invoke-NativeCapture {
    param([Parameter(Mandatory = $true)][string]$FilePath, [string[]]$ArgumentList = @())
    $savedPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $lines = @(& $FilePath @ArgumentList 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $savedPreference
    }
    return [pscustomobject]@{ ExitCode = $code; Lines = $lines }
}

if (-not (Test-Path -LiteralPath $PolicyFile)) {
    Write-Host 'global plugin update policy missing; nothing to do'
    exit 0
}
if (-not $DshVersion) {
    $candidate = Join-Path $env:APPDATA 'npm\node_modules\@deepseek-ai\dsh\package.json'
    if (Test-Path -LiteralPath $candidate) {
        $DshVersion = (Get-Content -Raw -LiteralPath $candidate -Encoding UTF8 | ConvertFrom-Json).version
    }
}
if (-not $DshVersion) { Write-Host 'global plugin update: could not determine the DSH version'; exit 2 }

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host 'global plugin update: node not found on PATH'; exit 2 }
$npm = $null
foreach ($name in @('npm.cmd', 'npm')) {
    $c = Get-Command $name -ErrorAction SilentlyContinue
    if ($c) { $npm = $c.Source; break }
}
if (-not $npm -and -not $ReportOnly) { Write-Host 'global plugin update: npm not found on PATH'; exit 2 }

$planner = Join-Path $scriptDir 'plan-plugin-updates.mjs'
$planRun = Invoke-NativeCapture -FilePath $node.Source -ArgumentList @($planner, '--global-npm', $DshVersion, $PolicyFile)
if ($planRun.ExitCode -ne 0) {
    $tail = (@($planRun.Lines | Select-Object -Last 4) -join ' | ').Trim()
    Write-Host "global plugin update planner failed (exit $($planRun.ExitCode)): $tail"
    exit 2
}
try { $plan = (($planRun.Lines -join "`n")) | ConvertFrom-Json } catch {
    Write-Host 'global plugin update planner returned unreadable JSON'; exit 2
}
if ($plan.error) { Write-Host "global plugin update planner error: $($plan.error)"; exit 2 }

$globalRoot = Join-Path $env:APPDATA 'npm\node_modules'
$failed = $false
foreach ($p in @($plan.plugins)) {
    switch ($p.status) {
        'up-to-date' { Write-Host "global plugin $($p.name) is up to date ($($p.installed))" }
        'ahead' { Write-Host "global plugin $($p.name) installed $($p.installed) is newer than latest $($p.latest)" }
        'incompatible' { Write-GLog "global plugin $($p.name) latest $($p.latest) is not compatible with DSH $DshVersion [$($p.requirement)]; skipped" 'WARN' }
        'skipped' { Write-Host "global plugin $($p.name) skipped: $($p.detail)" }
        'absent' { }
        'error' { $failed = $true; Write-GLog "global plugin $($p.name) update check error: $($p.detail)" 'WARN' }
        'available' {
            $installSpec = if ($p.installSpec) { [string]$p.installSpec } else { "$($p.name)@$($p.latest)" }
            $sourceNote = if ($p.source -and $p.source -ne 'npm') { " via $($p.source)" } else { '' }
            if ($ReportOnly) {
                Write-Host "global plugin update available: $($p.name) $($p.installed) -> $($p.latest)$sourceNote (compatible with DSH $DshVersion)"
                continue
            }
            $packageDir = Join-Path $globalRoot $p.name
            $backup = Join-Path $env:TEMP ('dsh-global-plugin-backup-' + [guid]::NewGuid().ToString('N'))
            $hadPackage = Test-Path -LiteralPath $packageDir
            if ($hadPackage) { Copy-Item -LiteralPath $packageDir -Destination $backup -Recurse -Force }
            Write-Host "global plugin $($p.name): updating $($p.installed) -> $($p.latest)$sourceNote"
            $install = Invoke-NativeCapture -FilePath $npm -ArgumentList @('install', '-g', $installSpec, '--no-audit', '--no-fund')
            $ok = $install.ExitCode -eq 0
            $got = $null
            if ($ok) {
                $installedPkg = Join-Path $packageDir 'package.json'
                if (Test-Path -LiteralPath $installedPkg) {
                    $got = (Get-Content -Raw -LiteralPath $installedPkg -Encoding UTF8 | ConvertFrom-Json).version
                }
                if ($got -ne $p.latest) {
                    $ok = $false
                    Write-GLog "global plugin $($p.name): post-install version is $got, expected $($p.latest)" 'WARN'
                } else {
                    Write-Host "global plugin $($p.name) updated $($p.installed) -> $got"
                }
            }
            if (-not $ok) {
                $failed = $true
                $tail = (@($install.Lines | Select-Object -Last 6) -join ' | ').Trim()
                Write-GLog "global plugin $($p.name) update failed (exit $($install.ExitCode)): $tail" 'WARN'
                if ($hadPackage -and (Test-Path -LiteralPath $backup)) {
                    Remove-Item -LiteralPath $packageDir -Recurse -Force -ErrorAction SilentlyContinue
                    Copy-Item -LiteralPath $backup -Destination $packageDir -Recurse -Force
                    Write-Host "global plugin $($p.name): restored previous global package directory"
                }
            }
            Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
if ($failed) { exit 1 }
exit 0
