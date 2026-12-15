#Requires -Version 5.1
# Export machine state that no component repo owns: the scheduled task XML,
# the web profile manifests, and the daily compat-check schedule prompt.
# Re-run after changing any of them; commit the diff in this umbrella repo.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\export-machine-state.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $root 'scripts\suite-common.ps1')
$suite = Get-Suite -Root $root
$out = Join-Path $root 'machine-state'
if (-not (Test-Path -LiteralPath $out)) { New-Item -ItemType Directory -Force -Path $out | Out-Null }

# 1. scheduled task definition
$xml = & schtasks /Query /TN $suite.scheduledTaskName /XML 2>&1
if ($LASTEXITCODE -ne 0) { throw "schtasks query failed: $($xml -join ' | ')" }
$taskPath = Join-Path $out 'DSH Harness Auto Update.task.xml'
[IO.File]::WriteAllText($taskPath, ($xml -join "`r`n"), [Text.UTF8Encoding]::new($false))
Write-Host "exported: $taskPath"

# 2. profile manifests (contain personal model config; repo is local-only)
foreach ($file in @('package.json', 'cordis.patch.yml')) {
    $src = Join-Path $suite.profileDir $file
    if (Test-Path -LiteralPath $src) {
        $dst = Join-Path $out ("profile-web." + $file)
        Copy-Item -LiteralPath $src -Destination $dst -Force
        Write-Host "exported: $dst"
    }
}

# 3. daily schedule prompt (reference copy; live copy stays in DSH storage)
# docs/daily-task-prompt.md is tracked in a public repo: scrub the username
# and session ids so a re-export never re-introduces them.
function Protect-PromptText([string]$Text) {
    if (-not $Text) { return $Text }
    $out = $Text
    if ($env:USERPROFILE) {
        $out = $out.Replace($env:USERPROFILE, '%USERPROFILE%')
        $out = $out.Replace($env:USERPROFILE.Replace('\', '/'), '%USERPROFILE%')
    }
    $out = [regex]::Replace($out, 'session-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<session-id>')
    return $out
}

$store = Get-Content -Raw -LiteralPath $suite.scheduleStore -Encoding UTF8 | ConvertFrom-Json
# storage shape: { unit, global, tables: { tasks: { <id>: { record, target, ... } } } }
$entry = $null
if ($store.tables -and $store.tables.tasks) {
    $prop = $store.tables.tasks.PSObject.Properties[$suite.dailyScheduleId]
    if ($prop) { $entry = $prop.Value }
}
if (-not $entry) {
    Write-Host 'WARN: daily schedule not found in store; export the prompt manually via schedule_view'
} else {
    $task = $entry.record
    $doc = @(
        '# Daily compat-check schedule (reference copy)'
        ''
        "- id: $($task.id)"
        "- title: $($task.title)"
        "- rrule: $($task.rrule -replace "`n", ' / ')"
        "- target: $($entry.target.kind) $(Protect-PromptText $entry.target.sessionId)"
        "- exportedAt: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
        ''
        'Live copy is managed by DSH schedule_edit; this file is a reference.'
        ''
        '## Prompt'
        ''
        (Protect-PromptText $task.prompt)
    ) -join "`n"
    $dst = Join-Path $root 'docs\daily-task-prompt.md'
    [IO.File]::WriteAllText($dst, $doc, [Text.UTF8Encoding]::new($false))
    Write-Host "exported: $dst"
}
