#Requires -Version 5.1
# Record a known-good combination: DSH version + every component repo HEAD +
# machine-state hashes. Use after a verified upgrade; use snapshots to roll
# back the whole layer to a combination that worked together.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\snapshot.ps1 [-Label note]
param([string]$Label = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $root 'scripts\suite-common.ps1')
$suite = Get-Suite -Root $root

$installed = (Get-Content -Raw -LiteralPath (Join-Path $suite.dshRoot 'package.json') | ConvertFrom-Json).version
$launcher = ($suite.components | Where-Object { $_.id -eq 'launcher' }).path
$comp = ($suite.components | Where-Object { $_.id -eq 'compaction' }).path
$stamp = (Select-String -LiteralPath (Join-Path $comp 'cordis.patch.yml') -Pattern '^# Source DSH version:\s*(\S+)' | Select-Object -First 1).Matches[0].Groups[1].Value

$repos = @()
foreach ($c in $suite.components) {
    $rr = git -C $c.path rev-parse --show-toplevel 2>$null
    if ($rr -and ($repos -notcontains $rr)) { $repos += $rr }
}
$components = @()
foreach ($rr in $repos) {
    $ids = @($suite.components | Where-Object { (git -C $_.path rev-parse --show-toplevel 2>$null) -eq $rr } | ForEach-Object { $_.id })
    $components += [ordered]@{
        id     = if ($ids -contains 'launcher' -and $ids -contains 'compaction') { 'dsh-suite' } else { $ids -join '+' }
        branch = (git -C $rr rev-parse --abbrev-ref HEAD 2>$null)
        head   = (git -C $rr rev-parse HEAD 2>$null)
        dirty  = @(git -C $rr status --porcelain 2>$null).Count
    }
}

$taskXml = & schtasks /Query /TN $suite.scheduledTaskName /XML 2>$null
$taskHash = if ($taskXml) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($taskXml -join "`n"))
    (Get-FileHash -InputStream ([IO.MemoryStream]::new($bytes)) -Algorithm SHA256).Hash
} else { $null }

$snap = [ordered]@{
    takenAt         = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    label           = $Label
    dshVersion      = $installed
    compactionStamp = $stamp
    monorepoHead    = (git -C $root rev-parse HEAD 2>$null)
    components      = $components
    policyHash      = (Get-FileHash -LiteralPath (Join-Path $launcher 'compat-policy.json') -Algorithm SHA256).Hash
    taskXmlHash     = $taskHash
}

$dir = Join-Path $root 'snapshots'
if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$name = '{0}-{1}.json' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $installed
$path = Join-Path $dir $name
$snap | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $path -Encoding UTF8
Write-Host "snapshot written: $path"
Write-Host "DSH $installed | compaction stamp $stamp | $(@($components).Count) component HEADs recorded"
