#Requires -Version 5.1
<#
.SYNOPSIS
  Checks the npm registry for a newer DeepSeek Harness CLI and updates the
  global @deepseek-ai/dsh install when it is safe to do so.

.DESCRIPTION
  The default selector is "newest": resolve-dsh-release.mjs reads npm's
  current dist-tags and picks the highest semver across all of them, including
  alpha/beta/RC builds and future tag names. Use -Channel latest, next, or
  alpha only when deliberately pinning a named channel.

  The update is skipped while any DSH Web server is running, because replacing
  the package under a live Node process can break lazily loaded modules. The
  check is logged to update.log next to this script.

  After a successful update (and on every up-to-date check) the script also
  keeps the link-installed compaction plugin's generated preset patch in sync:
  it re-runs build-preset-patch.mjs when the patch's recorded source DSH
  version differs from the installed one. Sync failures are WARN, never fatal.

  Before installing, compat-gate.ps1 evaluates every non-official profile
  plugin's version requirement against the target. A "block"-policy plugin
  that would be refused holds the update (exit 4) and queues update-blocked.json
  for the daily compat check; "allow-disable" plugins degrade instead. Before
  gating, plan-plugin-updates.mjs is invoked for the target and its plan is
  passed to the gate, so a block-policy plugin with an official compatible
  release can be auto-readied for the post-update plugin step.
  -SkipGate bypasses the gate for a deliberate manual update.

  While this run may replace the package (after -CheckOnly and the running
  guard), it holds update.lock {pid, startedAt}; launcher.cjs waits for the
  lock to disappear before starting DSH, so reopening the window during the
  install cannot lock native files mid-replace. The lock is removed in finally.

  Exit codes:
    0  already current, or updated successfully
    1  error (npm missing, network failure, install failure)
    2  update available but deferred because a DSH server is running
    3  -CheckOnly and an update is available
    4  update blocked by the compatibility gate (see update-blocked.json)

.PARAMETER CheckOnly
  Only report whether an update is available; never install.

.PARAMETER Channel
  newest (default): dynamically pick the highest semver among all current npm
  dist-tags. latest, next, alpha: pin that dist-tag.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\update-dsh.ps1 -CheckOnly

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\update-dsh.ps1 -Channel next
#>
[CmdletBinding()]
param(
    [ValidateSet('newest', 'latest', 'next', 'alpha')]
    [string]$Channel = 'newest',

    [switch]$CheckOnly,

    [switch]$SkipGate,

    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'DSH Win Quick Launcher\update.log'),

    # Machine-specific: the link-installed compaction plugin whose generated
    # cordis.patch.yml must be regenerated against each new DSH installation.
    [string]$CompactionDir = ''
)

$ErrorActionPreference = 'Stop'
$script:LogPath = [IO.Path]::GetFullPath($LogPath)
$script:UpdateLockPath = Join-Path $PSScriptRoot 'update.lock'
$script:UpdateLockOwned = $false
# $PSScriptRoot can be the %LOCALAPPDATA% junction path (scheduled task /
# shortcut). Resolve its target when it is a junction, so sibling paths in
# the monorepo (dsh-compaction-custom, scripts/) are found either way.
$script:ScriptDirResolved = $PSScriptRoot
try {
    $ownItem = Get-Item -LiteralPath $PSScriptRoot -Force -ErrorAction Stop
    if ($ownItem.LinkType -eq 'Junction' -and $ownItem.Target) { $script:ScriptDirResolved = @($ownItem.Target)[0] }
} catch {}
# Default: the compaction plugin next to the launcher directory (monorepo sibling).
if (-not $CompactionDir) { $CompactionDir = Join-Path (Split-Path -Parent $script:ScriptDirResolved) 'dsh-compaction-custom' }
# Child scripts run in the same engine as this process: pwsh 7 when running
# under pwsh, powershell.exe only for the legacy 5.1 fallback.
if ($PSVersionTable.PSEdition -eq 'Core') {
    $script:ChildShell = Join-Path $PSHOME 'pwsh.exe'
} else {
    $script:ChildShell = 'powershell.exe'
}

function Write-Log {
    param(
        [string]$Message,
        [string]$Level = 'INFO'
    )
    $line = '{0:yyyy-MM-dd HH:mm:ss} [{1}] {2}' -f (Get-Date), $Level, $Message
    try {
        Add-Content -LiteralPath $script:LogPath -Value $line -Encoding UTF8 -ErrorAction Stop
    } catch {
        # Logging must never prevent an update attempt.
    }
    if ($Host.Name -eq 'ConsoleHost') {
        Write-Host $line
    }
}

# Windows PowerShell 5.1 turns a native command's stderr into ErrorRecords; with
# $ErrorActionPreference = 'Stop' the first stderr line terminates the script
# before we can read the exit code — the catch then logs only that first line
# (this is how the npm ETARGET detail was lost on 2026-12-15). Run native
# commands through this helper: it captures combined stdout+stderr as plain
# strings without letting stderr throw, and returns the real exit code.
function Invoke-NativeCapture {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @()
    )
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

function Compare-SemVer {
    param(
        [string]$Left,
        [string]$Right
    )

    $leftParts = $Left -split '-', 2
    $rightParts = $Right -split '-', 2
    $leftCore = [version]$leftParts[0]
    $rightCore = [version]$rightParts[0]

    if ($leftCore -gt $rightCore) { return 1 }
    if ($leftCore -lt $rightCore) { return -1 }

    $leftPre = if ($leftParts.Count -gt 1) { $leftParts[1] } else { $null }
    $rightPre = if ($rightParts.Count -gt 1) { $rightParts[1] } else { $null }

    if (-not $leftPre -and -not $rightPre) { return 0 }
    if (-not $leftPre) { return 1 }
    if (-not $rightPre) { return -1 }

    $leftIds = $leftPre.Split('.')
    $rightIds = $rightPre.Split('.')
    $max = [Math]::Max($leftIds.Count, $rightIds.Count)

    for ($i = 0; $i -lt $max; $i++) {
        if ($i -ge $leftIds.Count) { return -1 }
        if ($i -ge $rightIds.Count) { return 1 }

        $leftNumber = 0
        $rightNumber = 0
        $leftIsNumber = [int]::TryParse($leftIds[$i], [ref]$leftNumber)
        $rightIsNumber = [int]::TryParse($rightIds[$i], [ref]$rightNumber)

        if ($leftIsNumber -and $rightIsNumber) {
            if ($leftNumber -gt $rightNumber) { return 1 }
            if ($leftNumber -lt $rightNumber) { return -1 }
        } elseif ($leftIsNumber) {
            return -1
        } elseif ($rightIsNumber) {
            return 1
        } else {
            $comparison = [string]::CompareOrdinal($leftIds[$i], $rightIds[$i])
            if ($comparison -gt 0) { return 1 }
            if ($comparison -lt 0) { return -1 }
        }
    }

    return 0
}

# Regenerate the compaction preset patch when it was built against a different
# DSH version. The patch copies the shipped preset plugin lists verbatim, so a
# DSH upgrade invalidates it; the bundle is link-installed, therefore rewriting
# cordis.patch.yml in place is enough — the next DSH start composes the new one.
# Failures are logged as WARN and never fail the DSH update itself.
function Sync-CompactionPreset {
    param(
        [string]$InstalledVersion,
        [string]$DshRoot,
        [switch]$Force,
        [switch]$ReportOnly
    )
    $builder = Join-Path $CompactionDir 'build-preset-patch.mjs'
    $patch = Join-Path $CompactionDir 'cordis.patch.yml'
    if (-not (Test-Path -LiteralPath $builder)) {
        Write-Log 'compaction preset sync skipped: plugin not installed'
        return
    }
    $stamp = $null
    if (Test-Path -LiteralPath $patch) {
        $head = Get-Content -LiteralPath $patch -TotalCount 6
        $m = $head | Select-String -Pattern '^# Source DSH version:\s*(\S+)' | Select-Object -First 1
        if ($m) { $stamp = $m.Matches[0].Groups[1].Value }
    }
    if (($stamp -eq $InstalledVersion) -and -not $Force) {
        Write-Log "compaction preset patch is current ($InstalledVersion)"
        return
    }
    if ($ReportOnly) {
        Write-Log "compaction preset patch stale (stamp=$stamp installed=$InstalledVersion); would regenerate" 'WARN'
        return
    }
    $compactionNode = Get-Command node -ErrorAction SilentlyContinue
    if (-not $compactionNode) {
        Write-Log 'compaction preset sync failed: node not found on PATH' 'WARN'
        return
    }
    $syncResult = Invoke-NativeCapture -FilePath $compactionNode.Source -ArgumentList @($builder, $DshRoot)
    $code = $syncResult.ExitCode
    if ($code -ne 0) {
        $tail = (@($syncResult.Lines | Select-Object -Last 4) -join ' | ').Trim()
        Write-Log "compaction preset sync failed (exit $code): $tail" 'WARN'
        return
    }
    $head = Get-Content -LiteralPath $patch -TotalCount 6
    $m = $head | Select-String -Pattern '^# Source DSH version:\s*(\S+)' | Select-Object -First 1
    $newStamp = if ($m) { $m.Matches[0].Groups[1].Value } else { $null }
    if ($newStamp -eq $InstalledVersion) {
        Write-Log "compaction preset patch regenerated for $InstalledVersion"
    } else {
        Write-Log "compaction preset sync ran but stamp mismatch (stamp=$newStamp installed=$InstalledVersion)" 'WARN'
    }
}

# Upgrade enabled non-official profile plugins through the documented
# `dsh plugin add` pnpm path. update-plugins.ps1 auto-discovers active
# dependencies, tracks registry packages from npm, and uses trusted
# plugin-update-policy.json sources for GitHub-release tarballs. It plans
# against $DshVersion with the loader's own semver rule, chooses the highest
# compatible stable version, skips incompatible/failed candidates, and
# preserves each plugin's enabled/disabled choice. Only call while no DSH
# server is running — the caller holds update.lock around it, so a launcher
# started meanwhile waits.
function Update-RegistryPlugins {
    param(
        [string]$DshVersion,
        [string]$ProfileDir,
        [switch]$ReportOnly
    )
    $pluginUpdater = Join-Path $PSScriptRoot 'update-plugins.ps1'
    if (-not (Test-Path -LiteralPath $pluginUpdater)) { return }
    $pluginArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $pluginUpdater, '-ProfileDir', $ProfileDir, '-DshVersion', $DshVersion)
    if ($ReportOnly) { $pluginArgs += '-ReportOnly' }
    $pluginResult = Invoke-NativeCapture -FilePath $script:ChildShell -ArgumentList $pluginArgs
    foreach ($line in @($pluginResult.Lines)) {
        if ("$line".Trim()) { Write-Log "plugin update: $line" }
    }
    if ($pluginResult.ExitCode -ne 0) { Write-Log "plugin update step exited $($pluginResult.ExitCode)" 'WARN' }
}

function Update-GlobalRegistryPlugins {
    param(
        [string]$DshVersion,
        [switch]$ReportOnly
    )
    $globalUpdater = Join-Path $PSScriptRoot 'update-global-plugins.ps1'
    if (-not (Test-Path -LiteralPath $globalUpdater)) { return }
    $globalArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $globalUpdater, '-DshVersion', $DshVersion)
    if ($ReportOnly) { $globalArgs += '-ReportOnly' }
    $globalResult = Invoke-NativeCapture -FilePath $script:ChildShell -ArgumentList $globalArgs
    foreach ($line in @($globalResult.Lines)) {
        if ("$line".Trim()) { Write-Log "global plugin update: $line" }
    }
    if ($globalResult.ExitCode -ne 0) { Write-Log "global plugin update step exited $($globalResult.ExitCode)" 'WARN' }
}

function Get-UpdateProfileDirs {
    $root = Join-Path $env:USERPROFILE '.dsh\profiles'
    if (-not (Test-Path -LiteralPath $root)) { return @() }
    $dirs = @(Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'package.json') } |
        Sort-Object Name | ForEach-Object { $_.FullName })
    $web = Join-Path $root 'web'
    # Update auxiliary profiles first; web remains last so the primary runtime
    # still gets its own independent plan even if another profile reports WARN.
    return @((@($dirs | Where-Object { $_ -ne $web }) + @($web | Where-Object { $dirs -contains $_ })))
}

function Update-AllProfilePlugins {
    param(
        [string]$DshVersion,
        [switch]$ReportOnly
    )
    Update-GlobalRegistryPlugins -DshVersion $DshVersion -ReportOnly:$ReportOnly
    foreach ($dir in @(Get-UpdateProfileDirs)) {
        $name = Split-Path -Leaf $dir
        Write-Log "plugin update profile: $name"
        Update-RegistryPlugins -DshVersion $DshVersion -ProfileDir $dir -ReportOnly:$ReportOnly
    }
}

$logDir = Split-Path -Parent $script:LogPath
if ($logDir -and -not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
}
if ((Test-Path -LiteralPath $script:LogPath) -and (Get-Item -LiteralPath $script:LogPath).Length -gt 2MB) {
    Move-Item -LiteralPath $script:LogPath -Destination ($script:LogPath + '.1') -Force
}

$mutex = New-Object System.Threading.Mutex($false, 'Local\DshHarnessAutoUpdate')
$mutexOwned = $false
try {
    $mutexOwned = $mutex.WaitOne(0)
} catch [System.Threading.AbandonedMutexException] {
    $mutexOwned = $true
}

if (-not $mutexOwned) {
    Write-Log 'another update check is already running; exit'
    exit 0
}

$exitCode = 0
Write-Log ("engine: PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition))")
try {
    # One-time launcher relocation (consolidated D: layout). The flag is
    # created by the suite migration; the relocate script guards itself
    # (skips while launcher.cjs is alive) and removes the flag on success.
    $relocFlag = Join-Path $PSScriptRoot 'relocate.pending'
    if (Test-Path -LiteralPath $relocFlag) {
        $relocScript = Join-Path (Split-Path -Parent $script:ScriptDirResolved) 'scripts\relocate-launcher.ps1'
        if (Test-Path -LiteralPath $relocScript) {
            $relocResult = Invoke-NativeCapture -FilePath $script:ChildShell -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $relocScript, '-WaitSeconds', '15', '-FlagFile', $relocFlag)
            foreach ($line in @($relocResult.Lines)) { if ("$line".Trim()) { Write-Log "relocation: $line" } }
        }
    }

    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npm) {
        $npm = Get-Command npm -ErrorAction SilentlyContinue
    }
    if (-not $npm) {
        throw 'npm was not found on PATH'
    }

    $npmRootRaw = & $npm.Source root -g 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw 'npm root -g failed'
    }
    $npmRoot = @($npmRootRaw | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1)
    if ($npmRoot.Count -eq 0) {
        throw 'npm root -g returned no path'
    }
    $npmRoot = $npmRoot[0].Trim()

    $packagePath = Join-Path $npmRoot '@deepseek-ai\dsh\package.json'
    if (-not (Test-Path -LiteralPath $packagePath)) {
        throw "global @deepseek-ai/dsh was not found under $npmRoot"
    }
    $current = (Get-Content -Raw -LiteralPath $packagePath | ConvertFrom-Json).version
    if (-not $current) {
        throw "could not read the installed version from $packagePath"
    }

    # Resolve every selector through one helper. "newest" is dynamic: it
    # inspects all current dist-tags on every run instead of assuming that the
    # npm latest tag (or next) is the highest published version.
    $resolver = Join-Path $PSScriptRoot 'resolve-dsh-release.mjs'
    if (-not (Test-Path -LiteralPath $resolver)) {
        throw 'resolve-dsh-release.mjs missing next to update-dsh.ps1'
    }
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCommand) { throw 'node was not found on PATH' }
    $dshRoot = Join-Path $npmRoot '@deepseek-ai\dsh'
    $resolveResult = Invoke-NativeCapture -FilePath $nodeCommand.Source -ArgumentList @(
        $resolver, '--channel', $Channel, '--dsh-root', $dshRoot, '--json'
    )
    if ($resolveResult.ExitCode -ne 0) {
        $resolveTail = (@($resolveResult.Lines | Select-Object -Last 6) -join ' | ').Trim()
        throw "release resolution failed (exit $($resolveResult.ExitCode)): $resolveTail"
    }
    try {
        $resolvedRelease = (@($resolveResult.Lines) -join "`n") | ConvertFrom-Json -ErrorAction Stop
    } catch {
        throw "release resolution returned invalid JSON: $($_.Exception.Message)"
    }
    $latest = [string]$resolvedRelease.target
    if ($latest -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
        throw "unexpected version from npm: $latest"
    }

    $tagSummary = @($resolvedRelease.distTags.PSObject.Properties | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ' '
    $matchedTags = @($resolvedRelease.matchedTags) -join ','
    Write-Log "check: installed=$current channel=$Channel available=$latest"
    Write-Log "release selection: target=$latest matchedTags=$matchedTags selection=$($resolvedRelease.selection) dist-tags=[$tagSummary]"
    if ($resolvedRelease.engineLookupError) {
        Write-Log "node engine lookup failed: $($resolvedRelease.engineLookupError)" 'WARN'
    } elseif ($resolvedRelease.enginesNode) {
        Write-Log "node engine check: current=$($resolvedRelease.nodeVersion) target=$latest requires=$($resolvedRelease.enginesNode) satisfied=$($resolvedRelease.nodeSatisfies)"
    }

    $dshUpdateAvailable = (Compare-SemVer $current $latest) -lt 0
    if ($dshUpdateAvailable -and $resolvedRelease.enginesNode -and $resolvedRelease.nodeSatisfies -eq $false) {
        Write-Log "update deferred: Node $($resolvedRelease.nodeVersion) does not satisfy target $latest engines.node '$($resolvedRelease.enginesNode)'" 'WARN'
        exit 1
    }
    $profileDir = Join-Path $env:USERPROFILE '.dsh\profiles\web'

    if (-not $dshUpdateAvailable) {
        Write-Log 'already up to date; nothing to do'
        # Covers manual npm updates done outside this script: the installed
        # version changed but no update hook ran. CheckOnly only reports.
        Sync-CompactionPreset -InstalledVersion $current -DshRoot (Join-Path $npmRoot '@deepseek-ai\dsh') -ReportOnly:$CheckOnly
        if ($CheckOnly) {
            Update-AllProfilePlugins -DshVersion $current -ReportOnly
            exit 0
        }
    }

    if ($CheckOnly) {
        Write-Log "update available: $current -> $latest"
        $gateScript = Join-Path $PSScriptRoot 'compat-gate.ps1'
        if (Test-Path -LiteralPath $gateScript) {
            $gateDry = Invoke-NativeCapture -FilePath $script:ChildShell -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $gateScript, '-TargetVersion', $latest, '-ReportOnly')
            foreach ($line in @($gateDry.Lines)) { if ("$line".Trim()) { Write-Log "compat gate (dry): $line" } }
        }
        Update-AllProfilePlugins -DshVersion $latest -ReportOnly
        exit 3
    }

    # From here on this run may replace the installation. Hold update.lock so
    # a launcher started during the update waits for us (launcher.cjs reads
    # it before spawning DSH) instead of loading native files mid-install —
    # the EBUSY "reopen race" seen on 2026-12-15.
    try {
        $lockInfo = [ordered]@{
            pid = $PID
            startedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        } | ConvertTo-Json -Compress
        Set-Content -LiteralPath $script:UpdateLockPath -Value $lockInfo -Encoding UTF8
        $script:UpdateLockOwned = $true
    } catch {
        Write-Log "could not create update.lock: $($_.Exception.Message)" 'WARN'
    }

    $running = @(
        Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
            Where-Object {
                $_.CommandLine -and
                $_.CommandLine -match '@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js'
            }
    )
    if ($running.Count -gt 0) {
        $pids = ($running | ForEach-Object { $_.ProcessId }) -join ', '
        if (-not $dshUpdateAvailable) {
            # DSH itself is up to date; only plugin updates would have run.
            # Keep the historic up-to-date exit code (0) and say why it was skipped.
            Write-Log "plugin updates deferred: DSH server is running (PID $pids); close all DSH windows and retry"
            exit 0
        }
        Write-Log "update deferred: DSH server is running (PID $pids); close all DSH windows and retry" 'WARN'
        exit 2
    }

    if ($dshUpdateAvailable) {
    # Compatibility gate: hold the update when a block-policy plugin would be
    # refused by the target version; the daily compat check assesses and the
    # user approves fixes before the next trigger proceeds.
    $gateScript = Join-Path $PSScriptRoot 'compat-gate.ps1'
    if ($SkipGate) {
        Write-Log 'compat gate skipped by request (-SkipGate)' 'WARN'
    } elseif (Test-Path -LiteralPath $gateScript) {
        $gateArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $gateScript, '-TargetVersion', $latest)
        $gatePlanFile = $null
        $pluginPlanner = Join-Path $PSScriptRoot 'plan-plugin-updates.mjs'
        $pluginPolicy = Join-Path $PSScriptRoot 'plugin-update-policy.json'
        if ((Test-Path -LiteralPath $pluginPlanner) -and (Test-Path -LiteralPath $pluginPolicy)) {
            $planCapture = Invoke-NativeCapture -FilePath $nodeCommand.Source -ArgumentList @($pluginPlanner, $profileDir, $latest, $pluginPolicy)
            if ($planCapture.ExitCode -ne 0) {
                $planTail = (@($planCapture.Lines | Select-Object -Last 4) -join ' | ').Trim()
                Write-Log "plugin update preplan failed (exit $($planCapture.ExitCode)): $planTail" 'WARN'
            } else {
                $planText = (@($planCapture.Lines) -join "`n")
                try {
                    $planned = $planText | ConvertFrom-Json
                    if ($planned.error) {
                        Write-Log "plugin update preplan error: $($planned.error)" 'WARN'
                    } else {
                        $gatePlanFile = Join-Path $env:TEMP ('dsh-plugin-preplan-' + [guid]::NewGuid().ToString('N') + '.json')
                        [IO.File]::WriteAllText($gatePlanFile, $planText, [Text.UTF8Encoding]::new($false))
                        $compatibleCount = @($planned.plugins | Where-Object { $_.status -eq 'available' }).Count
                        Write-Log "plugin update preplan: $compatibleCount compatible update(s) available for gate"
                    }
                } catch {
                    Write-Log 'plugin update preplan returned unreadable JSON' 'WARN'
                }
            }
        } else {
            Write-Log 'plugin update preplan skipped: planner or policy file is missing' 'WARN'
        }
        if ($gatePlanFile) { $gateArgs += @('-PluginPlanFile', $gatePlanFile) }
        try {
            $gateResult = Invoke-NativeCapture -FilePath $script:ChildShell -ArgumentList $gateArgs
        } finally {
            if ($gatePlanFile) { Remove-Item -LiteralPath $gatePlanFile -Force -ErrorAction SilentlyContinue }
        }
        $gateCode = $gateResult.ExitCode
        foreach ($line in @($gateResult.Lines)) { if ("$line".Trim()) { Write-Log "compat gate: $line" } }
        if ($gateCode -eq 4) {
            Write-Log "update blocked by compatibility gate: $current -> $latest; decision queued in update-blocked.json" 'WARN'
            exit 4
        }
        if ($gateCode -ne 0) {
            Write-Log "compat gate error (exit $gateCode); update deferred" 'WARN'
            exit 1
        }
    }

    # Install the exact version the gate evaluated. This also closes the race
    # where a moving selector could change between resolution and install.
    $installSpec = "@deepseek-ai/dsh@$latest"
    Write-Log "updating $current -> $latest via npm install -g $installSpec"
    $installStartedAt = Get-Date
    $installResult = Invoke-NativeCapture -FilePath $npm.Source -ArgumentList @('install', '-g', $installSpec, '--no-fund', '--no-audit', '--loglevel=error')
    if ($installResult.ExitCode -ne 0) {
        $tail = (@($installResult.Lines | Select-Object -Last 12) -join ' | ').Trim()
        $elapsed = [int]((Get-Date) - $installStartedAt).TotalSeconds
        Write-Log "npm install failed (exit $($installResult.ExitCode), ${elapsed}s): $tail" 'ERROR'
        exit 1
    }

    $installed = (Get-Content -Raw -LiteralPath $packagePath | ConvertFrom-Json).version
    Write-Log "updated: $current -> $installed"

    # The package update replaces the client bundle, so re-apply the local
    # sidebar default-expanded patch before the next DSH window starts.
    $patcher = Join-Path $PSScriptRoot 'patch-dsh-ui.ps1'
    if (Test-Path -LiteralPath $patcher) {
        $patchResult = Invoke-NativeCapture -FilePath $script:ChildShell -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $patcher)
        $patchCode = $patchResult.ExitCode
        if ($patchCode -eq 0) {
            Write-Log 'ui patch ensured after update'
        } else {
            $patchTail = (@($patchResult.Lines | Select-Object -Last 4) -join ' | ').Trim()
            Write-Log "ui patch failed (exit $patchCode): $patchTail" 'WARN'
        }
    }

    # The compaction preset patch copies the shipped preset lists verbatim;
    # rebuild it against the new installation before the next DSH start.
    Sync-CompactionPreset -InstalledVersion $installed -DshRoot (Join-Path $npmRoot '@deepseek-ai\dsh') -Force
    }

    # Plugin updates: registry-installed plugins (plugin-update-policy.json)
    # move to their latest compatible npm version. Runs after a DSH update and
    # on up-to-date checks, always with no DSH server running and while we hold
    # update.lock, so a launcher started meanwhile waits for it.
    $effectiveVersion = if ($dshUpdateAvailable) { (Get-Content -Raw -LiteralPath $packagePath | ConvertFrom-Json).version } else { $current }
    Update-AllProfilePlugins -DshVersion $effectiveVersion

    exit 0
} catch {
    Write-Log ("ERROR: " + $_.Exception.Message) 'ERROR'
    $exitCode = 1
} finally {
    if ($script:UpdateLockOwned) {
        try { Remove-Item -LiteralPath $script:UpdateLockPath -Force -ErrorAction SilentlyContinue } catch {}
    }
    if ($mutexOwned) {
        try { $mutex.ReleaseMutex() } catch {}
    }
    $mutex.Dispose()
}

exit $exitCode
