#Requires -Version 5.1
<#
.SYNOPSIS
  Checks the npm registry for a newer DeepSeek Harness CLI and updates the
  global @deepseek-ai/dsh install when it is safe to do so.

.DESCRIPTION
  Default channel is "latest". Use -Channel next for the newest release
  candidate, or -Channel alpha for alpha builds.

  The update is skipped while any DSH Web server is running, because replacing
  the package under a live Node process can break lazily loaded modules. The
  check is logged to update.log next to this script.

  Exit codes:
    0  already current, or updated successfully
    1  error (npm missing, network failure, install failure)
    2  update available but deferred because a DSH server is running
    3  -CheckOnly and an update is available

.PARAMETER CheckOnly
  Only report whether an update is available; never install.

.PARAMETER Channel
  npm dist-tag to follow: latest (default), next, or alpha.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\update-dsh.ps1 -CheckOnly

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\update-dsh.ps1 -Channel next
#>
[CmdletBinding()]
param(
    [ValidateSet('latest', 'next', 'alpha')]
    [string]$Channel = 'latest',

    [switch]$CheckOnly,

    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'DSH Win Quick Launcher\update.log')
)

$ErrorActionPreference = 'Stop'
$script:LogPath = [IO.Path]::GetFullPath($LogPath)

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

    $packagePath = Join-Path $npmRoot '@deepseek-ai\dsh\package.json'
    if (-not (Test-Path -LiteralPath $packagePath)) {
        throw "global @deepseek-ai/dsh was not found under $npmRoot"
    }
    $current = (Get-Content -Raw -LiteralPath $packagePath | ConvertFrom-Json).version
    if (-not $current) {
        throw "could not read the installed version from $packagePath"
    }

    $latestRaw = & $npm.Source view "@deepseek-ai/dsh@$Channel" version --json 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "npm view @deepseek-ai/dsh@$Channel failed"
    }
    $latestLine = @($latestRaw | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1)
    if ($latestLine.Count -eq 0) {
        throw 'npm view returned no version'
    }
    $latest = $latestLine[0].Trim().Trim('"')
    if ($latest -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
        throw "unexpected version from npm: $latest"
    }

    Write-Log "check: installed=$current channel=$Channel available=$latest"

    if ((Compare-SemVer $current $latest) -ge 0) {
        Write-Log 'already up to date; nothing to do'
        exit 0
    }

    if ($CheckOnly) {
        Write-Log "update available: $current -> $latest"
        exit 3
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
        Write-Log "update deferred: DSH server is running (PID $pids); close all DSH windows and retry" 'WARN'
        exit 2
    }

    Write-Log "updating $current -> $latest via npm install -g @deepseek-ai/dsh@$Channel"
    $installOutput = & $npm.Source install -g "@deepseek-ai/dsh@$Channel" --no-fund --no-audit --loglevel=error 2>&1
    if ($LASTEXITCODE -ne 0) {
        $tail = (@($installOutput | Select-Object -Last 12) -join ' | ').Trim()
        Write-Log "npm install failed (exit $LASTEXITCODE): $tail" 'ERROR'
        exit 1
    }

    $installed = (Get-Content -Raw -LiteralPath $packagePath | ConvertFrom-Json).version
    Write-Log "updated: $current -> $installed"

    # The package update replaces the client bundle, so re-apply the local
    # sidebar default-expanded patch before the next DSH window starts.
    $patcher = Join-Path $PSScriptRoot 'patch-dsh-ui.ps1'
    if (Test-Path -LiteralPath $patcher) {
        $patchOutput = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $patcher 2>&1
        $patchCode = $LASTEXITCODE
        if ($patchCode -eq 0) {
            Write-Log 'ui patch ensured after update'
        } else {
            $patchTail = (@($patchOutput | Select-Object -Last 4) -join ' | ').Trim()
            Write-Log "ui patch failed (exit $patchCode): $patchTail" 'WARN'
        }
    }

    exit 0
} catch {
    Write-Log ("ERROR: " + $_.Exception.Message) 'ERROR'
    $exitCode = 1
} finally {
    if ($mutexOwned) {
        try { $mutex.ReleaseMutex() } catch {}
    }
    $mutex.Dispose()
}

exit $exitCode
