#Requires -Version 5.1
# One-command dashboard for the whole DSH adaptation layer.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\status.ps1
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $root 'scripts\suite-common.ps1')
$suite = Get-Suite -Root $root
$launcher = ($suite.components | Where-Object { $_.id -eq 'launcher' }).path
$comp = ($suite.components | Where-Object { $_.id -eq 'compaction' }).path
if ($PSVersionTable.PSEdition -eq 'Core') {
    $childShell = Join-Path $PSHOME 'pwsh.exe'
} else {
    $childShell = 'powershell.exe'
}

function Section([string]$Title) { Write-Host ''; Write-Host "=== $Title ===" }

Section 'DSH installation'
$dshPkg = Join-Path $suite.dshRoot 'package.json'
$installed = (Get-Content -Raw -LiteralPath $dshPkg | ConvertFrom-Json).version
Write-Host "installed: $installed"
$vbs = Join-Path $launcher 'update-dsh.vbs'
$channel = (Select-String -LiteralPath $vbs -Pattern '-Channel\s+(\w+)').Matches[0].Groups[1].Value
Write-Host "channel:   $channel"
$tags = npm view '@deepseek-ai/dsh' dist-tags --json 2>$null | ConvertFrom-Json
Write-Host "dist-tags: latest=$($tags.latest) next=$($tags.next) alpha=$($tags.alpha)"
$resolver = Join-Path $launcher 'resolve-dsh-release.mjs'
if (Test-Path -LiteralPath $resolver) {
    $resolverRaw = & node $resolver --channel newest --dsh-root $suite.dshRoot 2>$null
    if ($LASTEXITCODE -eq 0 -and $resolverRaw) {
        $newest = ($resolverRaw -join "`n") | ConvertFrom-Json
        Write-Host "newest:    $($newest.target) (matched tags: $(@($newest.matchedTags) -join ', '))"
        Write-Host "node:      $($newest.nodeVersion) vs target engines.node '$($newest.enginesNode)' -> satisfied=$($newest.nodeSatisfies)"
    } else {
        Write-Host 'newest:    unavailable (release resolver failed)'
    }
} else {
    Write-Host 'newest:    unavailable (resolve-dsh-release.mjs missing)'
}

Section 'Repositories'
$repos = @()
foreach ($c in $suite.components) {
    $rr = git -C $c.path rev-parse --show-toplevel 2>$null
    if ($rr -and ($repos -notcontains $rr)) { $repos += $rr }
}
foreach ($rr in $repos) {
    $head = git -C $rr log -1 --format='%h %s' 2>$null
    $branch = git -C $rr rev-parse --abbrev-ref HEAD 2>$null
    $dirty = @(git -C $rr status --porcelain 2>$null).Count
    $ids = @($suite.components | Where-Object { (git -C $_.path rev-parse --show-toplevel 2>$null) -eq $rr } | ForEach-Object { $_.id })
    $label = if ($ids -contains 'launcher' -and $ids -contains 'compaction') { 'dsh-suite (monorepo)' } else { $ids -join '+' }
    Write-Host ("{0} {1} @ {2}  dirty={3}" -f $label, $branch, $head, $dirty)
    Write-Host ("             {0}" -f $rr)
}

Section 'Component paths'
foreach ($c in $suite.components) {
    $tag = if ($c.related) { ' (related)' } else { '' }
    Write-Host ("{0,-12}{1} -> {2}" -f $c.id, $tag, $c.path)
    if ($c.accessPath) { Write-Host ("             access via junction: {0}" -f $c.accessPath) }
}

Section 'Consolidated layout'
Write-Host "root: $($suite.consolidatedRoot)"
if ($suite.pendingRelocation) {
    Write-Host "PENDING: $($suite.pendingRelocation.component) -> $($suite.pendingRelocation.to) (completes on a trigger when launcher.cjs is not running)"
}

Section 'Compatibility gate'
$gate = Join-Path $launcher 'compat-gate.ps1'
$null = & $childShell -NoProfile -ExecutionPolicy Bypass -File $gate -TargetVersion $installed -ReportOnly 2>&1
Write-Host "gate dry-run vs installed ${installed}: exit $LASTEXITCODE (0=clear 4=would-block 2=error)"
$decision = Join-Path $launcher 'update-blocked.json'
if (Test-Path -LiteralPath $decision) {
    $d = Get-Content -Raw -LiteralPath $decision -Encoding UTF8 | ConvertFrom-Json
    Write-Host "PENDING DECISION: target $($d.target) blocked since $($d.blockedAt) ($($d.plugins.Count) plugin(s))"
} else {
    Write-Host 'pending decision: none'
}

Section 'Compaction preset patch'
$patch = Join-Path $comp 'cordis.patch.yml'
$stamp = (Select-String -LiteralPath $patch -Pattern '^# Source DSH version:\s*(\S+)' | Select-Object -First 1).Matches[0].Groups[1].Value
$fresh = if ($stamp -eq $installed) { 'FRESH' } else { 'STALE' }
Write-Host "stamp: $stamp  installed: $installed  -> $fresh"

Section 'Scheduled task'
$task = schtasks /Query /TN $suite.scheduledTaskName /FO LIST 2>$null | Select-String -Pattern 'Next Run Time|Last Run Time|Last Result|Status'
foreach ($line in $task) { Write-Host $line.Line.Trim() }

Section 'Updater log (tail 5)'
Get-Content -LiteralPath (Join-Path $launcher 'update.log') -Tail 5 | ForEach-Object { Write-Host $_ }

Section 'Known-good snapshots'
$snapDir = Join-Path $root 'snapshots'
if (Test-Path -LiteralPath $snapDir) {
    Get-ChildItem -LiteralPath $snapDir -Filter '*.json' | Sort-Object Name | Select-Object -Last 3 | ForEach-Object { Write-Host $_.Name }
} else { Write-Host '(none yet; run scripts\snapshot.ps1)' }
