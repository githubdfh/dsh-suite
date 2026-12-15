# Shared helpers for the dsh-suite scripts.
#
# suite.json may contain %USERPROFILE% / %LOCALAPPDATA% style placeholders so
# the public repo carries no machine username. Expand those environment
# variables before using the values as paths.

function Expand-SuiteEnv([string]$Value) {
    if ([string]::IsNullOrEmpty($Value)) { return $Value }
    return [Environment]::ExpandEnvironmentVariables($Value)
}

function Get-Suite {
    param([Parameter(Mandatory = $true)][string]$Root)
    $suite = Get-Content -Raw -LiteralPath (Join-Path $Root 'suite.json') -Encoding UTF8 | ConvertFrom-Json
    foreach ($name in @('consolidatedRoot', 'dshRoot', 'profileDir', 'scheduleStore', 'stateFile')) {
        if ($suite.PSObject.Properties.Name -contains $name -and $suite.$name) {
            $suite.$name = Expand-SuiteEnv $suite.$name
        }
    }
    foreach ($c in $suite.components) {
        foreach ($field in @('path', 'realPath', 'accessPath')) {
            if ($c.PSObject.Properties.Name -contains $field -and $c.$field) {
                $c.$field = Expand-SuiteEnv $c.$field
            }
        }
    }
    return $suite
}
