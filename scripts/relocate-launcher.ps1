#Requires -Version 5.1
# One-time relocation of the launcher repo from %LOCALAPPDATA% to the
# consolidated D: root, leaving a junction at the old path so the scheduled
# task, desktop shortcut, close-time hook, and log paths keep working.
#
# The live launcher.cjs pins its directory as CWD; Windows blocks delete/rename
# of that directory while it runs. This script therefore refuses to act while
# launcher.cjs is alive. The "DSH launcher relocate" logon task retries at each
# logon until it succeeds, then deletes itself. Manual use: close all DSH
# windows first, run this script, then reopen the launcher.
#
# Usage: powershell -ExecutionPolicy Bypass -File relocate-launcher.ps1
#          [-WaitSeconds 15] [-FlagFile <path>]
# -WaitSeconds: poll for launcher.cjs to exit (used by the close-time update
#   hook, where launcher spawns the updater and exits right after).
# -FlagFile: deleted on success (the updater's relocate.pending marker).
param(
    [int]$WaitSeconds = 0,
    [string]$FlagFile = ''
)
$ErrorActionPreference = 'Stop'
$old = Join-Path $env:LOCALAPPDATA 'DSH Win Quick Launcher'
$new = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'launcher'
$taskName = 'DSH launcher relocate'
$logFile = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'relocation.log'

function Log([string]$Message) {
    $line = '{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $Message
    Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
    Write-Host $line
}

function Finish([string]$Message) {
    Log $Message
    if ($FlagFile -and (Test-Path -LiteralPath $FlagFile)) {
        Remove-Item -LiteralPath $FlagFile -Force
        Log "removed flag: $FlagFile"
    }
    # self-cleanup: remove the retry task once relocation is done
    $null = schtasks /Query /TN $taskName 2>$null
    if ($LASTEXITCODE -eq 0) {
        $null = schtasks /Delete /TN $taskName /F 2>&1
        Log "removed scheduled task: $taskName"
    }
    exit 0
}

# already relocated?
$item = Get-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
if ($item -and $item.LinkType -eq 'Junction') {
    Finish 'already a junction; nothing to do'
}

# launcher.cjs alive? (its CWD pins the directory)
$deadline = (Get-Date).AddSeconds($WaitSeconds)
while ($true) {
    $launcherProc = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'DSH Win Quick Launcher[\\/]launcher\.cjs' })
    if ($launcherProc.Count -eq 0) { break }
    if ((Get-Date) -ge $deadline) {
        Log "skip: launcher.cjs running (PID $($launcherProc[0].ProcessId)); close all DSH windows and retry"
        exit 0
    }
    Start-Sleep -Seconds 1
}

if (Test-Path -LiteralPath $new) {
    Log "ABORT: destination already exists: $new (resolve manually; will not overwrite)"
    exit 1
}

try {
    Move-Item -LiteralPath $old -Destination $new -ErrorAction Stop
    Log "moved: $old -> $new"
} catch {
    Log "Move-Item failed ($($_.Exception.Message)); trying robocopy /MOVE"
    $null = robocopy $old $new /E /MOVE /R:1 /W:1 /NFL /NDL /NJH /NJS
    if ($LASTEXITCODE -ge 8) { Log "ABORT: robocopy failed exit $LASTEXITCODE"; exit 1 }
    if (Test-Path -LiteralPath $old) {
        Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction Stop
    }
    Log 'robocopy move complete'
}

New-Item -ItemType Junction -Path $old -Target $new | Out-Null
Log "junction created: $old -> $new"

# verify the paths the machine depends on
$checks = @("$old\update-dsh.vbs", "$old\start-web.vbs", "$old\update-dsh.ps1", "$old\launcher.cjs")
foreach ($c in $checks) {
    if (-not (Test-Path -LiteralPath $c)) { Log "ABORT: verification failed, missing $c"; exit 1 }
}
$head = git -C $new log -1 --format='%h %s' 2>$null
Log "verified: task/shortcut paths resolve; git HEAD = $head"
Finish 'relocation complete'
