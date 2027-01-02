# Shared helpers for the dsh-suite scripts.
#
# suite.json may contain %USERPROFILE% / %LOCALAPPDATA% style placeholders so
# the public repo carries no machine username or machine-specific directories.
#
# Additional (non-environment) placeholders resolved here:
#   %DSH_WORKSPACE%  workspace root that contains dsh/  (env DSH_WORKSPACE, else
#                    two levels above this repository)
#   %DSH_FINANCE%    optional finance workspace path     (env DSH_FINANCE; display-only
#                    placeholder when unset)
# %DSH_WORKSPACE% has a default (two levels above this repo); set the env
# vars to override it on another layout.

function Expand-SuiteEnv([string]$Value) {
    if ([string]::IsNullOrEmpty($Value)) { return $Value }
    return [Environment]::ExpandEnvironmentVariables($Value)
}

function Expand-SuitePlaceholders([string]$Value, [string]$Workspace, [string]$Finance) {
    if ([string]::IsNullOrEmpty($Value)) { return $Value }
    return $Value.Replace('%DSH_WORKSPACE%', $Workspace).Replace('%DSH_FINANCE%', $Finance)
}

function Get-Suite {
    param([Parameter(Mandatory = $true)][string]$Root)
    $suite = Get-Content -Raw -LiteralPath (Join-Path $Root 'suite.json') -Encoding UTF8 | ConvertFrom-Json

    $workspace = $env:DSH_WORKSPACE
    if (-not $workspace) { $workspace = Split-Path -Parent (Split-Path -Parent $Root) }
    $workspace = $workspace.Replace('\', '/')
    $finance = $env:DSH_FINANCE
    if (-not $finance) { $finance = '<finance-workspace>' }

    foreach ($name in @('consolidatedRoot', 'dshRoot', 'profileDir', 'scheduleStore', 'stateFile')) {
        if ($suite.PSObject.Properties.Name -contains $name -and $suite.$name) {
            $suite.$name = Expand-SuiteEnv (Expand-SuitePlaceholders $suite.$name $workspace $finance)
        }
    }
    foreach ($c in $suite.components) {
        foreach ($field in @('path', 'realPath', 'accessPath')) {
            if ($c.PSObject.Properties.Name -contains $field -and $c.$field) {
                $c.$field = Expand-SuiteEnv (Expand-SuitePlaceholders $c.$field $workspace $finance)
            }
        }
    }
    return $suite
}
