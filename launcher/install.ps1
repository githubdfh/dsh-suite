#Requires -Version 5.1
<#
.SYNOPSIS
  Installs the DSH Web Launcher: writes launcher.config.json and creates a
  desktop shortcut with the bundled whale icon.
.PARAMETER DshRoot
  Path of a source-built DeepSeek Harness checkout (where "pnpm dsh web"
  works). Leave empty when DSH was installed from npm instead.
.PARAMETER Npm
  Force npm mode (DSH installed via "npm install -g @deepseek-ai/dsh",
  i.e. the "dsh" command is on PATH).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1 -DshRoot D:\DSH\deepseek-harness
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1 -Npm
#>
param(
    [string]$DshRoot = '',
    [string]$ShortcutName = 'DSH Web',
    [switch]$Npm
)

$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not $Npm -and $DshRoot -eq '') {
    $DshRoot = Read-Host 'DSH source checkout path (leave empty if installed via npm)'
}

$configPath = Join-Path $dir 'launcher.config.json'
if ($Npm -or $DshRoot.Trim().Trim('"') -eq '') {
    if (-not (Get-Command dsh -ErrorAction SilentlyContinue)) {
        Write-Error 'npm mode needs the "dsh" command on PATH. Install it first: npm install -g @deepseek-ai/dsh'
        exit 1
    }
    $config = @{ mode = 'npm' } | ConvertTo-Json
    Write-Output 'mode: npm (uses the global dsh command)'
} else {
    $DshRoot = $DshRoot.Trim().Trim('"')
    if (-not (Test-Path (Join-Path $DshRoot 'package.json'))) {
        Write-Error "No package.json found under '$DshRoot'. Point -DshRoot at the DSH source checkout."
        exit 1
    }
    $config = @{ mode = 'source'; root = $DshRoot } | ConvertTo-Json
    Write-Output "mode: source (root = $DshRoot)"
}
[System.IO.File]::WriteAllText($configPath, $config, [System.Text.UTF8Encoding]::new($false))
Write-Output "wrote $configPath"

# Tray icon: bundled in the repo; fall back to downloading it from deepseek.com.
$iconPath = Join-Path $dir 'assets\dsh-whale.ico'
if (-not (Test-Path $iconPath)) {
    try {
        New-Item -ItemType Directory -Force -Path (Split-Path $iconPath) | Out-Null
        Invoke-WebRequest -Uri 'https://www.deepseek.com/favicon.ico' -OutFile $iconPath -UseBasicParsing -TimeoutSec 20
        Write-Output "icon downloaded to $iconPath"
    } catch {
        Write-Output "icon not available ($($_.Exception.Message)); shortcut will use the default icon"
        $iconPath = $null
    }
}

# Desktop shortcut -> wscript.exe start-web.vbs (hidden host)
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop "$ShortcutName.lnk"
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnkPath)
$sc.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
$sc.Arguments = '"' + (Join-Path $dir 'start-web.vbs') + '"'
$sc.WorkingDirectory = $dir
if ($iconPath) { $sc.IconLocation = $iconPath }
$sc.Description = 'Start DeepSeek Harness Web'
$sc.WindowStyle = 1
$sc.Save()
Write-Output "shortcut created at $lnkPath"
Write-Output 'done - double-click the desktop icon to start DSH Web.'
