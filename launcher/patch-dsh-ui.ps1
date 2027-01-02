#Requires -Version 5.1
<#
.SYNOPSIS
  Keeps the left sidebar open by default on a narrow viewport after an
  @deepseek-ai/dsh update.

.DESCRIPTION
  DSH starts the sidebar as an icon-only rail when the viewport is narrower
  than 1024px (narrowExpanded defaults to false). This idempotent text patch
  changes that initial default to true, so the workspace/history pane is
  visible without clicking the rail first. The workspace bundle is left
  untouched: DSH already expands the active workspace's history group on its
  own. update-dsh.ps1 calls this after a successful package update.
#>
[CmdletBinding()]
param(
    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'DSH Win Quick Launcher\ui-patch.log')
)

$ErrorActionPreference = 'Stop'

$patches = @(
    @{
        Name = 'sidebar-default-open'
        Package = 'dsh-client-ui-layout'
        Old = 'viewportWidth:window.innerWidth,narrowExpanded:false,rightbar:widths.rightbar'
        New = 'viewportWidth:window.innerWidth,narrowExpanded:true,rightbar:widths.rightbar'
    }
)

function Write-PatchLog {
    param([string]$Message, [string]$Level = 'INFO')
    $line = '{0:yyyy-MM-dd HH:mm:ss} [{1}] {2}' -f (Get-Date), $Level, $Message
    try {
        $dir = Split-Path -Parent $LogPath
        if ($dir -and -not (Test-Path -LiteralPath $dir)) {
            New-Item -ItemType Directory -Force -Path $dir | Out-Null
        }
        Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8 -ErrorAction Stop
    } catch {}
    if ($Host.Name -eq 'ConsoleHost') {
        Write-Host $line
    }
}

try {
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
    $dshRoot = Join-Path $npmRoot '@deepseek-ai\dsh'

    $changed = 0
    $already = 0
    $missing = @()

    foreach ($patch in $patches) {
        $file = Join-Path $dshRoot "node_modules\@deepseek-ai\$($patch.Package)\lib\client.js"
        if (-not (Test-Path -LiteralPath $file)) {
            $match = Get-ChildItem -LiteralPath $dshRoot -Recurse -File -Filter 'client.js' -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -match "$([regex]::Escape($patch.Package))[\\/]lib[\\/]client\.js$" } |
                Select-Object -First 1
            if ($match) {
                $file = $match.FullName
            }
        }
        if (-not (Test-Path -LiteralPath $file)) {
            $missing += "$($patch.Name): client.js not found"
            continue
        }

        $text = [IO.File]::ReadAllText($file, [Text.UTF8Encoding]::new($false))
        if ($text.Contains($patch.New)) {
            $already++
            continue
        }
        if (-not $text.Contains($patch.Old)) {
            $missing += "$($patch.Name): anchor not found in $file"
            continue
        }

        $patched = $text.Replace($patch.Old, $patch.New)
        [IO.File]::WriteAllText($file, $patched, [Text.UTF8Encoding]::new($false))
        $changed++
        Write-PatchLog "applied $($patch.Name): $file"
    }

    Write-PatchLog "summary: applied=$changed already=$already missing=$($missing.Count)"
    foreach ($item in $missing) {
        Write-PatchLog $item 'WARN'
    }
    if ($missing.Count -gt 0) {
        exit 2
    }
    exit 0
} catch {
    Write-PatchLog ("ERROR: " + $_.Exception.Message) 'ERROR'
    exit 1
}
