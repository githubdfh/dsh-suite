#Requires -Version 5.1
<#
  Finish the 2026-12-16 monorepo migration (idempotent).

  The old launcher directory %DSH_WORKSPACE%\dsh\launcher could not be removed
  while the launcher.cjs started from it was still running (its CWD holds the
  directory). This script waits for that path to be free (optional), deletes
  the leftover copy and replaces it with a junction to dsh-suite\launcher.
  If the path is already a junction it does nothing.

  Usage (after closing the DSH window; the migration watcher normally does
  this automatically right after close):
      pwsh -NoProfile -File scripts\finish-monorepo-migration.ps1
#>
param([int]$WaitSeconds = 0)

$old = '%DSH_WORKSPACE%\dsh\launcher'
$new = '%DSH_WORKSPACE%\dsh\dsh-suite\launcher'

$deadline = (Get-Date).AddSeconds([Math]::Max(0, $WaitSeconds))
while ($true) {
    $item = Get-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
    if (-not $item) {
        New-Item -ItemType Junction -Path $old -Target $new -ErrorAction Stop | Out-Null
        Write-Host "created junction: $old -> $new"
        exit 0
    }
    if ($item.LinkType -eq 'Junction') {
        Write-Host "already a junction: $old -> $($item.Target -join ';')"
        exit 0
    }
    try {
        Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction Stop
        New-Item -ItemType Junction -Path $old -Target $new -ErrorAction Stop | Out-Null
        Write-Host "retired old launcher dir; created junction: $old -> $new"
        exit 0
    } catch {
        if ((Get-Date) -ge $deadline) {
            Write-Host "still locked (close the DSH window first), or run again later: $($_.Exception.Message)"
            exit 2
        }
        Start-Sleep -Seconds 5
    }
}
