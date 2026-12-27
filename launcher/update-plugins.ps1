#Requires -Version 5.1
<#
.SYNOPSIS
  Update enabled non-official profile plugins while DSH is not running
  (auto-discovered registry packages, or verified trusted GitHub-release
  tarballs covered by plugin-update-policy.json).

.DESCRIPTION
  Called by update-dsh.ps1 after a successful DSH update and on up-to-date
  checks (only while no DSH server is running). The updater holds update.lock
  around this call, so a launcher started meanwhile waits for it.

  Steps per enabled non-official profile plugin:
    1. plan-plugin-updates.mjs discovers from the profile, resolves the highest
       stable version newer than installed whose manifest accepts the target
       DSH version, verifies a mirror tarball's SHA-256 and package.json when
       source is github-release, and uses the loader's own compatibility rule
       (engines.dsh, else dsh peers, prereleases included). Local link/file,
       disabled, and untrusted non-registry plugins are reported but skipped.
    2. For a compatible newer version: `dsh plugin --profile <name> add
       <installSpec> --save-exact` (the same pnpm path plugin_manager uses).
       installSpec is <plugin>@<version> for npm, or the verified tarball URL.
       Profile package.json / lockfile / workspace file are backed up first;
       on failure they are restored and the install is re-synced.
    3. The plugin's enabled/disabled choice is never touched: only the
       dependency version changes, `dsh.profile.bundles` stays as it was.

  Exit codes: 0 all fine; 1 an update failed (restored); 2 planner/policy error.
  -ReportOnly prints the plan and writes nothing.

.PARAMETER DshVersion
  The DSH version to test candidates against. Defaults to the global install.
#>
param(
    [string]$ProfileDir = '',
    [string]$DshVersion = '',
    [string]$PolicyFile = '',
    [switch]$ReportOnly
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ProfileDir) { $ProfileDir = Join-Path $env:USERPROFILE '.dsh\profiles\web' }
if (-not $PolicyFile) { $PolicyFile = Join-Path $scriptDir 'plugin-update-policy.json' }

function Write-PLog([string]$Message, [string]$Level = 'INFO') {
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
    Write-Host 'plugin update policy missing; nothing to do'
    exit 0
}

if (-not $DshVersion) {
    $candidate = Join-Path $env:APPDATA 'npm\node_modules\@deepseek-ai\dsh\package.json'
    if (Test-Path -LiteralPath $candidate) {
        $DshVersion = (Get-Content -Raw -LiteralPath $candidate -Encoding UTF8 | ConvertFrom-Json).version
    }
}
if (-not $DshVersion) {
    Write-Host 'plugin update: could not determine the DSH version'
    exit 2
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host 'plugin update: node not found on PATH'; exit 2 }

$planner = Join-Path $scriptDir 'plan-plugin-updates.mjs'
$planRun = Invoke-NativeCapture -FilePath $node.Source -ArgumentList @($planner, $ProfileDir, $DshVersion, $PolicyFile)
if ($planRun.ExitCode -ne 0) {
    $tail = (@($planRun.Lines | Select-Object -Last 4) -join ' | ').Trim()
    Write-Host "plugin update planner failed (exit $($planRun.ExitCode)): $tail"
    exit 2
}
try {
    $plan = (($planRun.Lines -join "`n")) | ConvertFrom-Json
} catch {
    Write-Host 'plugin update planner returned unreadable JSON'
    exit 2
}
if ($plan.error) { Write-Host "plugin update planner error: $($plan.error)"; exit 2 }

$dshCmd = $null
foreach ($name in @('dsh.cmd', 'dsh')) {
    $c = Get-Command $name -ErrorAction SilentlyContinue
    if ($c) { $dshCmd = $c.Source; break }
}
if (-not $dshCmd) {
    $guess = Join-Path $env:APPDATA 'npm\dsh.cmd'
    if (Test-Path -LiteralPath $guess) { $dshCmd = $guess }
}
$profileName = Split-Path -Leaf $ProfileDir

$failed = $false
$any = $false
foreach ($p in @($plan.plugins)) {
    $any = $true
    switch ($p.status) {
        'up-to-date' {
            Write-Host "plugin $($p.name) is up to date ($($p.installed))"
        }
        'ahead' {
            Write-Host "plugin $($p.name) installed $($p.installed) is newer than npm latest $($p.latest)"
        }
        'incompatible' {
            Write-PLog "plugin $($p.name) latest $($p.latest) is not compatible with DSH $DshVersion [$($p.requirement)]; skipped" 'WARN'
        }
        'skipped' {
            Write-Host "plugin $($p.name) skipped: $($p.detail)"
        }
        'absent' {
            # listed in policy but not installed: nothing to do
        }
        'error' {
            $failed = $true
            Write-PLog "plugin $($p.name) update check error: $($p.detail)" 'WARN'
        }
        'available' {
            $installSpec = if ($p.installSpec) { [string]$p.installSpec } else { "$($p.name)@$($p.latest)" }
            $sourceNote = if ($p.source -and $p.source -ne 'npm') { " via $($p.source)" } else { '' }
            if ($ReportOnly) {
                Write-Host "plugin update available: $($p.name) $($p.installed) -> $($p.latest)$sourceNote (compatible with DSH $DshVersion)"
                continue
            }
            if (-not $dshCmd) {
                Write-PLog 'plugin update: dsh command not found; cannot update plugins' 'WARN'
                $failed = $true
                continue
            }
            # Back up the three profile files pnpm may touch.
            $backup = Join-Path $env:TEMP ('dsh-plugin-update-' + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Force -Path $backup | Out-Null
            $backedUp = @()
            foreach ($file in @('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml')) {
                $src = Join-Path $ProfileDir $file
                if (Test-Path -LiteralPath $src) {
                    Copy-Item -LiteralPath $src -Destination (Join-Path $backup $file) -Force
                    $backedUp += $file
                }
            }
            $before = Get-Content -Raw -LiteralPath (Join-Path $ProfileDir 'package.json') -Encoding UTF8 | ConvertFrom-Json
            $beforeBundles = if ($before.dsh -and $before.dsh.profile -and $before.dsh.profile.bundles) { @($before.dsh.profile.bundles) -join ',' } else { '' }

            Write-Host "plugin $($p.name): updating $($p.installed) -> $($p.latest)$sourceNote"
            $add = Invoke-NativeCapture -FilePath $dshCmd -ArgumentList @('plugin', '--profile', $profileName, 'add', $installSpec, '--save-exact')
            $ok = $add.ExitCode -eq 0
            if ($ok) {
                $installedPkg = Join-Path $ProfileDir "node_modules\$($p.name)\package.json"
                $got = if (Test-Path -LiteralPath $installedPkg) { (Get-Content -Raw -LiteralPath $installedPkg -Encoding UTF8 | ConvertFrom-Json).version } else { $null }
                if ($got -ne $p.latest) {
                    $ok = $false
                    Write-PLog "plugin $($p.name): post-install version is $got, expected $($p.latest)" 'WARN'
                } else {
                    $after = Get-Content -Raw -LiteralPath (Join-Path $ProfileDir 'package.json') -Encoding UTF8 | ConvertFrom-Json
                    $afterBundles = if ($after.dsh -and $after.dsh.profile -and $after.dsh.profile.bundles) { @($after.dsh.profile.bundles) -join ',' } else { '' }
                    if ($afterBundles -ne $beforeBundles) {
                        Write-PLog "plugin $($p.name): note — bundle list changed during update (before=$beforeBundles after=$afterBundles)" 'WARN'
                    }
                    Write-Host "plugin $($p.name) updated $($p.installed) -> $got"
                }
            }
            if (-not $ok) {
                $failed = $true
                $tail = (@($add.Lines | Select-Object -Last 6) -join ' | ').Trim()
                Write-PLog "plugin $($p.name) update failed (exit $($add.ExitCode)): $tail" 'WARN'
                # Restore the three files and re-sync node_modules from the restored lockfile.
                foreach ($file in $backedUp) {
                    Copy-Item -LiteralPath (Join-Path $backup $file) -Destination (Join-Path $ProfileDir $file) -Force
                }
                $restore = Invoke-NativeCapture -FilePath $dshCmd -ArgumentList @('plugin', '--profile', $profileName, 'install', '--frozen-lockfile')
                if ($restore.ExitCode -eq 0) {
                    Write-Host "plugin $($p.name): profile files restored and re-synced"
                } else {
                    Write-PLog "plugin $($p.name): RESTORE FAILED (exit $($restore.ExitCode)) — run pnpm install in $ProfileDir manually" 'ERROR'
                }
            }
            Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
if (-not $any) { Write-Host 'plugin update: no non-official profile dependencies found' }
if ($failed) { exit 1 }
exit 0
