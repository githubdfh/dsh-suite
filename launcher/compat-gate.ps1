#Requires -Version 5.1
<#
.SYNOPSIS
  Compatibility gate: would the target DSH version keep every non-official
  profile plugin loadable? Blocks the update when a "block"-policy plugin
  would be refused, unless a trusted plugin update plan proves a compatible
  newer version is available. Queues a decision when unresolved blockers remain.

.DESCRIPTION
  Runs check-engines.mjs (loader-faithful SemVer evaluation) against the
  target version, applies compat-policy.json per plugin, and:
    - clear   -> exit 0; deletes a stale update-blocked.json (self-healing)
    - blocked -> exit 4; writes update-blocked.json unless -ReportOnly
    - error   -> exit 2 (evaluator/structural failure; caller should defer)
  "allow-disable" plugins never block; they are reported as degraded.
  "ignore" plugins are skipped entirely.
  When -PluginPlanFile is supplied by update-dsh.ps1, a block-policy plugin
  that the planner can update to a compatible active release is reported as
  AUTO-READY and does not block; update-plugins.ps1 performs that install after
  the DSH update. An absent, malformed, or target-mismatched plan never rescues
  a blocker.

.PARAMETER TargetVersion
  The DSH version about to be installed.

.PARAMETER ReportOnly
  Evaluate and report; never write or delete the decision file.

.PARAMETER PluginPlanFile
  Optional JSON plan produced by plan-plugin-updates.mjs for this target.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File compat-gate.ps1 -TargetVersion 0.4.0 -ReportOnly
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$TargetVersion,

    [string]$ProfileDir = '',
    [string]$PolicyFile = '',
    [string]$DecisionFile = '',
    [string]$PluginPlanFile = '',
    [switch]$ReportOnly
)

$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 leaves $PSScriptRoot empty in param-block defaults;
# resolve paths in the body instead (same pattern as verify-launcher.ps1).
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ProfileDir) { $ProfileDir = Join-Path $env:USERPROFILE '.dsh\profiles\web' }
if (-not $PolicyFile) { $PolicyFile = Join-Path $scriptDir 'compat-policy.json' }
if (-not $DecisionFile) { $DecisionFile = Join-Path $scriptDir 'update-blocked.json' }

function Say([string]$Message) { Write-Host $Message }

try {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { throw 'node not found on PATH' }
    $evaluator = Join-Path $scriptDir 'check-engines.mjs'
    if (-not (Test-Path -LiteralPath $evaluator)) { throw "check-engines.mjs missing next to this script" }

    $raw = & $node.Source $evaluator $TargetVersion $ProfileDir 2>&1
    if ($LASTEXITCODE -ne 0) { throw "check-engines.mjs exit $LASTEXITCODE`: $(@($raw) -join ' | ')" }
    $result = (@($raw) -join "`n") | ConvertFrom-Json
    if ($result.error) { throw $result.error }

    $policy = @{ default = 'block'; plugins = @{} }
    if (Test-Path -LiteralPath $PolicyFile) {
        $parsed = Get-Content -Raw -LiteralPath $PolicyFile -Encoding UTF8 | ConvertFrom-Json
        if ($parsed.default) { $policy.default = $parsed.default }
        if ($parsed.plugins) {
            foreach ($p in $parsed.plugins.PSObject.Properties) { $policy.plugins[$p.Name] = $p.Value }
        }
    }

    $planByName = @{}
    if ($PluginPlanFile) {
        if (-not (Test-Path -LiteralPath $PluginPlanFile)) {
            Say 'plugin update plan missing; only installed declarations can be evaluated'
        } else {
            try {
                $pluginPlan = Get-Content -Raw -LiteralPath $PluginPlanFile -Encoding UTF8 | ConvertFrom-Json
                if ($pluginPlan.error) {
                    Say 'plugin update plan has an error; automatic update candidates ignored'
                } elseif ([string]$pluginPlan.dshVersion -ne $TargetVersion) {
                    Say "plugin update plan targets $($pluginPlan.dshVersion), not $TargetVersion; automatic update candidates ignored"
                } else {
                    foreach ($planned in @($pluginPlan.plugins)) {
                        if ($planned.name) { $planByName[[string]$planned.name] = $planned }
                    }
                }
            } catch {
                Say 'plugin update plan unreadable; automatic update candidates ignored'
                $planByName = @{}
            }
        }
    }

    $blocked = @()
    $degraded = @()
    $autoUpdatable = @()
    foreach ($plugin in $result.plugins) {
        $mode = $policy.plugins[$plugin.name]
        if (-not $mode) { $mode = $policy.default }
        if ($mode -eq 'ignore') { continue }
        if ($plugin.satisfied) { continue }
        $requirement = if ($plugin.kind -eq 'peerDependencies') {
            ($plugin.range.PSObject.Properties | ForEach-Object { "$($_.Name)@$($_.Value)" }) -join '; '
        } else { "$($plugin.kind): $($plugin.range)" }
        $entry = [ordered]@{
            name        = $plugin.name
            version     = $plugin.version
            source      = $plugin.spec
            requirement = $requirement
            manifest    = $plugin.manifestPath
            mode        = $mode
        }
        if ($mode -eq 'block' -and $planByName.ContainsKey([string]$plugin.name)) {
            $planned = $planByName[[string]$plugin.name]
            if ($planned.status -eq 'available') {
                $autoUpdatable += [ordered]@{
                    name         = $plugin.name
                    installed    = $plugin.version
                    target       = $planned.latest
                    source       = $planned.source
                    installSpec  = $planned.installSpec
                    currentRange = $requirement
                    planVersion  = $planned.dshVersion
                }
                $sourceNote = if ($planned.source -and $planned.source -ne 'npm') { " via $($planned.source)" } else { '' }
                Say "AUTO-READY: $($plugin.name) $($plugin.version) -> $($planned.latest)$sourceNote will satisfy DSH $TargetVersion after its automatic update"
                continue
            }
        }
        if ($mode -eq 'allow-disable') {
            $degraded += $entry
            Say "degraded (allow-disable): $($plugin.name) $($plugin.version) would be refused by DSH $TargetVersion [$requirement]"
        } else {
            $blocked += $entry
            Say "BLOCKED: $($plugin.name) $($plugin.version) rejects DSH $TargetVersion [$requirement]"
        }
    }

    if ($blocked.Count -gt 0) {
        Say "gate: BLOCKED ($($blocked.Count) plugin(s)) for DSH $TargetVersion"
        if (-not $ReportOnly) {
            $decision = [ordered]@{
                target      = $TargetVersion
                blockedAt   = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
                status      = 'pending-assessment'
                plugins     = $blocked
                degraded    = $degraded
                autoUpdatable = $autoUpdatable
                profile     = $ProfileDir
            }
            $decision | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $DecisionFile -Encoding UTF8
            Say "decision queued: $DecisionFile"
        }
        exit 4
    }

    foreach ($entry in $degraded) { Say "note: $($entry.name) will be disabled after the update (allow-disable)" }
    if ($autoUpdatable.Count -gt 0) { Say "gate: $($autoUpdatable.Count) blocker(s) have compatible plugin updates queued for the post-update plugin step" }
    Say "gate: clear for DSH $TargetVersion ($($result.plugins.Count) plugin(s) evaluated)"
    if ((Test-Path -LiteralPath $DecisionFile) -and -not $ReportOnly) {
        $old = Get-Content -Raw -LiteralPath $DecisionFile | ConvertFrom-Json
        Remove-Item -LiteralPath $DecisionFile -Force
        Say "cleared stale decision (was blocked for $($old.target))"
    }
    exit 0
} catch {
    Say "gate ERROR: $($_.Exception.Message)"
    exit 2
}
