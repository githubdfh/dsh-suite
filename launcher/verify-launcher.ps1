#Requires -Version 5.1
<#
.SYNOPSIS
  Read-only compatibility check for the installed DSH Win Quick Launcher.

.DESCRIPTION
  Verifies the pieces that tend to break when @deepseek-ai/dsh changes:
  Node engine, installed CLI, fixed port/config, hidden launcher, token
  redaction, close-time update hook, update channel, UI patch anchors, the
  workspace bundle (must stay unpatched), scheduled task, and the running
  instance. It never writes files or changes the profile.

  Exit code: 0 when no FAIL, 1 otherwise.
#>
[CmdletBinding()]
param(
    [ValidateSet('newest', 'alpha', 'latest', 'next')]
    [string]$Channel = 'newest',

    [int]$Port = 3081
)

$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
try {
    $ownItem = Get-Item -LiteralPath $dir -Force -ErrorAction Stop
    if ($ownItem.LinkType -eq 'Junction' -and $ownItem.Target) { $dir = @($ownItem.Target)[0] }
} catch {}
if ($PSVersionTable.PSEdition -eq 'Core') {
    $childShell = Join-Path $PSHOME 'pwsh.exe'
} else {
    $childShell = 'powershell.exe'
}
$pass = 0
$warn = 0
$fail = 0

function Add-Result {
    param(
        [string]$Name,
        [ValidateSet('PASS', 'WARN', 'FAIL', 'INFO')]
        [string]$Status,
        [string]$Detail = ''
    )
    $line = "[$Status] $Name"
    if ($Detail -ne '') {
        $line += " - $Detail"
    }
    Write-Host $line
    switch ($Status) {
        'PASS' { $script:pass++ }
        'WARN' { $script:warn++ }
        'FAIL' { $script:fail++ }
    }
}

function Read-Utf8Text {
    param([string]$Path)
    return [IO.File]::ReadAllText($Path, [Text.UTF8Encoding]::new($false))
}

Write-Host "DSH Win Quick Launcher compatibility check"
Write-Host "directory: $dir"
Write-Host "channel:   $Channel"
Write-Host "port:      $Port"
Write-Host ''

# 1. Node
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Add-Result 'Node.js' 'FAIL' 'node was not found on PATH'
} else {
    $nodeVersionText = (& node -v 2>$null).Trim()
    Add-Result 'Node.js' 'PASS' $nodeVersionText
}

# 2. npm and installed package
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npm) {
    $npm = Get-Command npm -ErrorAction SilentlyContinue
}
$npmRoot = $null
if (-not $npm) {
    Add-Result 'npm' 'FAIL' 'npm was not found on PATH'
} else {
    $npmRootRaw = & $npm.Source root -g 2>$null
    $npmRoot = @($npmRootRaw | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1)
    if ($npmRoot.Count -eq 0) {
        Add-Result 'global npm root' 'FAIL' 'npm root -g returned no path'
        $npmRoot = $null
    } else {
        $npmRoot = $npmRoot[0].Trim()
        Add-Result 'global npm root' 'PASS' $npmRoot
    }
}

$installed = $null
if ($npmRoot) {
    $packagePath = Join-Path $npmRoot '@deepseek-ai\dsh\package.json'
    if (Test-Path -LiteralPath $packagePath) {
        $installed = (Get-Content -Raw -LiteralPath $packagePath | ConvertFrom-Json).version
        Add-Result 'installed @deepseek-ai/dsh' 'PASS' $installed
    } else {
        Add-Result 'installed @deepseek-ai/dsh' 'FAIL' 'global package was not found'
    }

    $cliVersion = $null
    $dsh = Get-Command dsh.cmd -ErrorAction SilentlyContinue
    if (-not $dsh) {
        $dsh = Get-Command dsh -ErrorAction SilentlyContinue
    }
    if ($dsh) {
        $cliVersion = (& dsh --version 2>$null).Trim()
        if ($cliVersion -eq $installed) {
            Add-Result 'dsh --version' 'PASS' $cliVersion
        } else {
            Add-Result 'dsh --version' 'FAIL' "CLI says '$cliVersion', package says '$installed'"
        }
    } else {
        Add-Result 'dsh command' 'FAIL' 'dsh was not found on PATH'
    }
}

# 2b. dynamic release selection. `newest` considers every current npm dist-tag
# and includes prereleases; never assume npm's `latest` tag is the highest.
$resolverPath = Join-Path $dir 'resolve-dsh-release.mjs'
if (-not (Test-Path -LiteralPath $resolverPath)) {
    Add-Result 'release resolver' 'FAIL' 'resolve-dsh-release.mjs is missing'
} elseif (-not $node -or -not $npmRoot) {
    Add-Result 'release selection' 'WARN' 'node/npm root unavailable; cannot resolve the target release'
} else {
    $dshRootForRelease = Join-Path $npmRoot '@deepseek-ai\dsh'
    $releaseLines = @(& $node.Source $resolverPath --channel $Channel --dsh-root $dshRootForRelease --json 2>&1 | ForEach-Object { "$_" })
    $releaseCode = $LASTEXITCODE
    if ($releaseCode -ne 0) {
        $releaseDetail = (($releaseLines -join ' ') -replace '\s+', ' ').Trim()
        Add-Result 'release selection' 'WARN' "could not resolve $Channel from npm (exit $releaseCode): $releaseDetail"
    } else {
        try {
            $release = ($releaseLines -join "`n") | ConvertFrom-Json -ErrorAction Stop
            $releaseTags = @($release.matchedTags) -join ','
            if (-not $releaseTags) { $releaseTags = 'versions-fallback' }
            Add-Result 'release selection' 'INFO' "channel=$Channel target=$($release.target) via tags=[$releaseTags]"
            if ($release.enginesNode) {
                if ($release.nodeSatisfies -eq $true) {
                    Add-Result 'channel Node engine' 'PASS' "Node $($release.nodeVersion) satisfies $($release.enginesNode) for target $($release.target)"
                } else {
                    Add-Result 'channel Node engine' 'FAIL' "Node $($release.nodeVersion) does not satisfy $($release.enginesNode) for target $($release.target); upgrade Node before this update"
                }
            } else {
                Add-Result 'channel Node engine' 'PASS' "target $($release.target) declares no Node engine constraint"
            }
        } catch {
            Add-Result 'release selection' 'WARN' "resolver output unreadable: $($_.Exception.Message)"
        }
    }
}

# 3. launcher config and fixed port
$configPath = Join-Path $dir 'launcher.config.json'
$configPort = $null
if (-not (Test-Path -LiteralPath $configPath)) {
    Add-Result 'launcher.config.json' 'FAIL' 'file is missing'
} else {
    try {
        $config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
        $launcherArgs = @($config.args)
        $portIndex = [array]::IndexOf($launcherArgs, '--port')
        if ($portIndex -ge 0 -and $portIndex + 1 -lt $launcherArgs.Count) {
            $configPort = [int]$launcherArgs[$portIndex + 1]
        }
        if ($config.mode -ne 'npm') {
            Add-Result 'launcher mode' 'FAIL' "expected npm, got '$($config.mode)'"
        } else {
            Add-Result 'launcher mode' 'PASS' 'npm'
        }
        if ($configPort -eq 0) {
            Add-Result 'fixed port' 'FAIL' 'port 0 resets localStorage; use a fixed port'
        } elseif ($configPort -ne $Port) {
            Add-Result 'fixed port' 'WARN' "config uses $configPort, checker expects $Port"
        } else {
            Add-Result 'fixed port' 'PASS' "$configPort"
        }
    } catch {
        Add-Result 'launcher.config.json' 'FAIL' $_.Exception.Message
    }
}

# 4. Edge
$pf = $env:ProgramFiles
$pfx = ${env:ProgramFiles(x86)}
$edgeCandidates = @(
    (Join-Path $pfx 'Microsoft\Edge\Application\msedge.exe'),
    (Join-Path $pf 'Microsoft\Edge\Application\msedge.exe')
)
$edge = $edgeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if ($edge) {
    Add-Result 'Microsoft Edge' 'PASS' $edge
} else {
    Add-Result 'Microsoft Edge' 'FAIL' 'msedge.exe was not found'
}

# 5. launcher.cjs
$launcherPath = Join-Path $dir 'launcher.cjs'
if (-not (Test-Path -LiteralPath $launcherPath)) {
    Add-Result 'launcher.cjs' 'FAIL' 'file is missing'
} else {
    node --check $launcherPath 2>$null
    if ($LASTEXITCODE -eq 0) {
        Add-Result 'launcher.cjs syntax' 'PASS'
    } else {
        Add-Result 'launcher.cjs syntax' 'FAIL' 'node --check failed'
    }

    $launcherText = Read-Utf8Text $launcherPath
    if ($launcherText.Contains('redactUrl(url)') -and -not $launcherText.Contains("log('got url: ' + url)")) {
        Add-Result 'token redaction' 'PASS' 'startup URL goes through redactUrl()'
    } else {
        Add-Result 'token redaction' 'FAIL' 'startup URL is not fully redacted'
    }
    if ($launcherText.Contains('update check spawned after close')) {
        Add-Result 'close-time update hook' 'PASS'
    } else {
        Add-Result 'close-time update hook' 'FAIL' 'hook is missing'
    }
    if ($launcherText.Contains("'--no-open'")) {
        Add-Result '--no-open flag' 'PASS'
    } else {
        Add-Result '--no-open flag' 'WARN' 'launcher may let DSH open its own browser'
    }
    if ($launcherText.Contains("'--start-maximized'")) {
        Add-Result 'start-maximized flag' 'PASS' 'turn navigator rail gets the width it needs'
    } else {
        Add-Result 'start-maximized flag' 'FAIL' 'window may open below the 900px rail threshold'
    }
}

# 6. update wrapper channel
$wrapperPath = Join-Path $dir 'update-dsh.vbs'
if (-not (Test-Path -LiteralPath $wrapperPath)) {
    Add-Result 'update-dsh.vbs' 'FAIL' 'file is missing'
} else {
    $wrapperText = Read-Utf8Text $wrapperPath
    if ($wrapperText -match "-Channel\s+$([regex]::Escape($Channel))") {
        Add-Result 'update channel' 'PASS' $Channel
    } else {
        Add-Result 'update channel' 'WARN' "wrapper does not name -Channel $Channel"
    }
}

# 7. layout bundle patch
$layoutPath = $null
if ($npmRoot) {
    $layoutPath = Join-Path $npmRoot '@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-client-ui-layout\lib\client.js'
}
if (-not $layoutPath -or -not (Test-Path -LiteralPath $layoutPath)) {
    Add-Result 'layout client bundle' 'FAIL' 'dsh-client-ui-layout/lib/client.js was not found'
} else {
    $layoutText = Read-Utf8Text $layoutPath
    # 锚点必须与 patch-dsh-ui.ps1 的 sidebar-default-open 保持一致；
    # 0.3.0 起 rightbar 由 null 变为 widths.rightbar。
    $layoutOld = 'viewportWidth:window.innerWidth,narrowExpanded:false,rightbar:widths.rightbar'
    $layoutNew = 'viewportWidth:window.innerWidth,narrowExpanded:true,rightbar:widths.rightbar'
    if ($layoutText.Contains($layoutNew)) {
        Add-Result 'narrow sidebar default' 'PASS' 'narrowExpanded is patched to true'
    } elseif ($layoutText.Contains($layoutOld)) {
        Add-Result 'narrow sidebar default' 'FAIL' 'bundle is unpatched; run patch-dsh-ui.ps1'
    } else {
        Add-Result 'narrow sidebar default' 'FAIL' 'anchor not found; adapt the patch for this release'
    }
    node --check $layoutPath 2>$null
    if ($LASTEXITCODE -eq 0) {
        Add-Result 'layout bundle syntax' 'PASS'
    } else {
        Add-Result 'layout bundle syntax' 'FAIL' 'node --check failed; restore the original bundle'
    }
}

# 8. workspace bundle must stay unpatched
$workspacePath = $null
if ($npmRoot) {
    $workspacePath = Join-Path $npmRoot '@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-client-ui-workspace\lib\client.js'
}
if (-not $workspacePath -or -not (Test-Path -LiteralPath $workspacePath)) {
    Add-Result 'workspace client bundle' 'WARN' 'file was not found'
} else {
    $workspaceText = Read-Utf8Text $workspacePath
    if ($workspaceText.Contains('view.groupExpansion[g.key]')) {
        Add-Result 'workspace bundle untouched' 'FAIL' 'the old broken groupExpansion patch is present'
    } else {
        Add-Result 'workspace bundle untouched' 'PASS'
    }
    node --check $workspacePath 2>$null
    if ($LASTEXITCODE -eq 0) {
        Add-Result 'workspace bundle syntax' 'PASS'
    } else {
        Add-Result 'workspace bundle syntax' 'FAIL' 'node --check failed; restore the original bundle'
    }
}

# 8b. compaction preset patch (external link plugin, synced by update-dsh.ps1)
$compDir = Join-Path (Split-Path -Parent $dir) 'dsh-compaction-custom'
$compBuilder = Join-Path $compDir 'build-preset-patch.mjs'
$compPatch = Join-Path $compDir 'cordis.patch.yml'
if (-not (Test-Path -LiteralPath $compBuilder)) {
    Add-Result 'compaction preset plugin' 'INFO' 'not installed; update sync hook will skip'
} else {
    $installedVersion = $null
    if ($npmRoot) {
        $dshPkg = Join-Path $npmRoot '@deepseek-ai\dsh\package.json'
        if (Test-Path -LiteralPath $dshPkg) {
            $installedVersion = (Get-Content -Raw -LiteralPath $dshPkg | ConvertFrom-Json).version
        }
    }
    if (-not (Test-Path -LiteralPath $compPatch)) {
        Add-Result 'compaction preset patch' 'FAIL' 'cordis.patch.yml missing; run node build-preset-patch.mjs'
    } else {
        $compHead = Get-Content -LiteralPath $compPatch -TotalCount 6
        $stampMatch = $compHead | Select-String -Pattern '^# Source DSH version:\s*(\S+)' | Select-Object -First 1
        $stamp = if ($stampMatch) { $stampMatch.Matches[0].Groups[1].Value } else { $null }
        if ($stamp -and $installedVersion -and $stamp -eq $installedVersion) {
            Add-Result 'compaction patch freshness' 'PASS' "generated for $stamp"
        } else {
            Add-Result 'compaction patch freshness' 'FAIL' "stamp=$stamp installed=$installedVersion; run node build-preset-patch.mjs"
        }
        $presetDir = $null
        if ($npmRoot) {
            $presetDir = Join-Path $npmRoot '@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-web-app\presets'
        }
        if ($presetDir -and (Test-Path -LiteralPath $presetDir)) {
            $shipped = @(Get-ChildItem -LiteralPath $presetDir -Filter '*.patch.yml' |
                ForEach-Object { 'preset-' + $_.BaseName.Replace('.patch', '') })
            $patchText = Read-Utf8Text $compPatch
            $missing = @($shipped | Where-Object { $patchText -notmatch "(?m)^- id: $([regex]::Escape($_))$" })
            if ($missing.Count -eq 0) {
                Add-Result 'compaction preset coverage' 'PASS' "$($shipped.Count) presets overridden"
            } else {
                Add-Result 'compaction preset coverage' 'FAIL' ('missing: ' + ($missing -join ', '))
            }
        }
        if (Get-Command node -ErrorAction SilentlyContinue) {
            Push-Location $compDir
            $null = node check-patch.mjs 2>&1
            $checkCode = $LASTEXITCODE
            Pop-Location
            if ($checkCode -eq 0) {
                Add-Result 'compaction patch structure' 'PASS' 'check-patch.mjs'
            } else {
                Add-Result 'compaction patch structure' 'FAIL' 'check-patch.mjs failed'
            }
        }
    }
}

# 8c. compatibility gate (pre-update plugin requirement check)
$gateScript = Join-Path $dir 'compat-gate.ps1'
$gateEvaluator = Join-Path $dir 'check-engines.mjs'
$gatePolicy = Join-Path $dir 'compat-policy.json'
$gateDecision = Join-Path $dir 'update-blocked.json'
if (-not (Test-Path -LiteralPath $gateScript) -or -not (Test-Path -LiteralPath $gateEvaluator)) {
    Add-Result 'compat gate files' 'FAIL' 'compat-gate.ps1 / check-engines.mjs missing'
} else {
    Add-Result 'compat gate files' 'PASS' 'gate + evaluator + policy present'
    $policyOk = $false
    if (Test-Path -LiteralPath $gatePolicy) {
        try {
            $gatePolicyObj = Get-Content -Raw -LiteralPath $gatePolicy -Encoding UTF8 | ConvertFrom-Json
            $policyOk = $gatePolicyObj.default -in @('block', 'allow-disable', 'ignore')
        } catch { $policyOk = $false }
    }
    if ($policyOk) {
        Add-Result 'compat policy' 'PASS' "default=$($gatePolicyObj.default)"
    } else {
        Add-Result 'compat policy' 'FAIL' 'compat-policy.json missing or invalid'
    }
    if (-not $installedVersion -and $npmRoot) {
        $dshPkg2 = Join-Path $npmRoot '@deepseek-ai\dsh\package.json'
        if (Test-Path -LiteralPath $dshPkg2) {
            $installedVersion = (Get-Content -Raw -LiteralPath $dshPkg2 | ConvertFrom-Json).version
        }
    }
    if ($installedVersion) {
        $gateOut = & $childShell -NoProfile -ExecutionPolicy Bypass -File $gateScript -TargetVersion $installedVersion -ReportOnly 2>&1
        $gateCode = $LASTEXITCODE
        if ($gateCode -eq 0) {
            Add-Result 'compat gate dry-run' 'PASS' "current version $installedVersion keeps all block-policy plugins loadable"
        } elseif ($gateCode -eq 4) {
            Add-Result 'compat gate dry-run' 'WARN' "gate would block the CURRENT version; check policy/manifests"
        } else {
            Add-Result 'compat gate dry-run' 'FAIL' "gate error exit $gateCode`: $(@($gateOut) -join ' | ')"
        }
    }
    if (Test-Path -LiteralPath $gateDecision) {
        try {
            $pending = Get-Content -Raw -LiteralPath $gateDecision -Encoding UTF8 | ConvertFrom-Json
            Add-Result 'pending update decision' 'WARN' "update to $($pending.target) blocked since $($pending.blockedAt); awaiting daily assessment"
        } catch {
            Add-Result 'pending update decision' 'WARN' 'update-blocked.json present but unreadable'
        }
    }
}

# 8d. plugin update automation (registry plugins upgraded by the updater when DSH is closed)
$pluginUpdater = Join-Path $dir 'update-plugins.ps1'
$pluginPlanner = Join-Path $dir 'plan-plugin-updates.mjs'
$pluginPolicy = Join-Path $dir 'plugin-update-policy.json'
if (-not (Test-Path -LiteralPath $pluginUpdater) -or -not (Test-Path -LiteralPath $pluginPlanner)) {
    Add-Result 'plugin update files' 'WARN' 'update-plugins.ps1 / plan-plugin-updates.mjs missing (optional feature)'
} else {
    Add-Result 'plugin update files' 'PASS' 'update-plugins.ps1 + plan-plugin-updates.mjs present'
    if (Test-Path -LiteralPath $pluginPolicy) {
        try {
            $pp = Get-Content -Raw -LiteralPath $pluginPolicy -Encoding UTF8 | ConvertFrom-Json
            $auto = @($pp.plugins.PSObject.Properties | Where-Object { $_.Value -eq 'auto' -or ($_.Value -and $_.Value.mode -eq 'auto') } | ForEach-Object { $_.Name })
            if ($auto.Count -gt 0) {
                Add-Result 'plugin update policy' 'PASS' ("auto: " + ($auto -join ', '))
            } else {
                Add-Result 'plugin update policy' 'WARN' 'no plugin listed as auto'
            }
        } catch {
            Add-Result 'plugin update policy' 'FAIL' 'plugin-update-policy.json unreadable'
        }
    } else {
        Add-Result 'plugin update policy' 'WARN' 'plugin-update-policy.json missing; plugin updates off'
    }
    # Regression tests for the loader-faithful semver evaluation used by the gate/planner.
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $etest = Join-Path $dir 'check-engines.test.mjs'
        if (Test-Path -LiteralPath $etest) {
            & node $etest *> $null
            if ($LASTEXITCODE -eq 0) {
                Add-Result 'engines evaluator tests' 'PASS' 'check-engines.test.mjs'
            } else {
                Add-Result 'engines evaluator tests' 'FAIL' 'check-engines.test.mjs failed'
            }
        }
        $rtest = Join-Path $dir 'resolve-dsh-release.test.mjs'
        if (Test-Path -LiteralPath $rtest) {
            & node $rtest *> $null
            if ($LASTEXITCODE -eq 0) {
                Add-Result 'release resolver tests' 'PASS' 'resolve-dsh-release.test.mjs'
            } else {
                Add-Result 'release resolver tests' 'FAIL' 'resolve-dsh-release.test.mjs failed'
            }
        }
        $ptest = Join-Path $dir 'plan-plugin-updates.test.mjs'
        if (Test-Path -LiteralPath $ptest) {
            & node $ptest *> $null
            if ($LASTEXITCODE -eq 0) {
                Add-Result 'plugin update planner tests' 'PASS' 'plan-plugin-updates.test.mjs'
            } else {
                Add-Result 'plugin update planner tests' 'FAIL' 'plan-plugin-updates.test.mjs failed'
            }
        }
        $gtest = Join-Path $dir 'compat-gate.test.mjs'
        if (Test-Path -LiteralPath $gtest) {
            & node $gtest *> $null
            if ($LASTEXITCODE -eq 0) {
                Add-Result 'compat gate update-rescue tests' 'PASS' 'compat-gate.test.mjs'
            } else {
                Add-Result 'compat gate update-rescue tests' 'FAIL' 'compat-gate.test.mjs failed'
            }
        }
        $utest = Join-Path $dir 'update-dsh-preplan.test.mjs'
        if (Test-Path -LiteralPath $utest) {
            & node $utest *> $null
            if ($LASTEXITCODE -eq 0) {
                Add-Result 'updater preplan wiring tests' 'PASS' 'update-dsh-preplan.test.mjs'
            } else {
                Add-Result 'updater preplan wiring tests' 'FAIL' 'update-dsh-preplan.test.mjs failed'
            }
        }
    }
}

# 9. scheduled task
$taskOutput = schtasks /Query /TN "DSH Harness Auto Update" 2>&1
if ($LASTEXITCODE -eq 0) {
    Add-Result 'scheduled update task' 'PASS' 'DSH Harness Auto Update exists'
} else {
    Add-Result 'scheduled update task' 'WARN' 'task was not found'
}

# 10. running instance and port
$listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $listener) {
    Add-Result 'running DSH' 'WARN' "nothing is listening on $Port"
} else {
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction SilentlyContinue
    if ($owner -and $owner.CommandLine -match '@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js') {
        Add-Result 'running DSH' 'PASS' "PID $($listener.OwningProcess) on $Port"
    } else {
        Add-Result 'running DSH' 'WARN' "port $Port is owned by PID $($listener.OwningProcess), not a DSH CLI"
    }
}

# 11. logs and token leakage
$updateLog = Join-Path $dir 'update.log'
if (Test-Path -LiteralPath $updateLog) {
    $lastUpdate = Get-Content -LiteralPath $updateLog -Tail 1
    Add-Result 'update.log' 'PASS' $lastUpdate
} else {
    Add-Result 'update.log' 'WARN' 'no update log yet'
}

$launcherLog = Join-Path $env:TEMP 'dsh-web-launcher.log'
if (Test-Path -LiteralPath $launcherLog) {
    $leaks = Select-String -Path $launcherLog -Pattern 'token=(?!\*\*\*)' -ErrorAction SilentlyContinue
    if ($leaks) {
        Add-Result 'launcher log token leak' 'WARN' "$($leaks.Count) historical line(s) contain a full token"
    } else {
        Add-Result 'launcher log token leak' 'PASS'
    }
} else {
    Add-Result 'launcher log' 'WARN' 'no launcher log yet'
}

Write-Host ''
Write-Host "summary: PASS=$pass WARN=$warn FAIL=$fail"
if ($fail -gt 0) { exit 1 }
exit 0
