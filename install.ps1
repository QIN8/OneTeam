# OneTeam installer for Windows (PowerShell 5.1+ / PowerShell 7+)
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Profile desktop
# Optional switches: -InstallDir <path> -SkipMcp -SkipPlugin -DryRun

[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:USERPROFILE 'OneTeam'),
  [string]$RepoUrl = 'https://github.com/QIN8/OneTeam.git',
  [Alias('Profile')]
  [string]$DshProfile = 'desktop',
  [switch]$SkipMcp,
  [switch]$SkipPlugin,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
try { chcp 65001 > $null } catch { }

function Write-Info([string]$Message) { Write-Host "[OneTeam] $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "[OneTeam] $Message" -ForegroundColor Green }
function Step([string]$Message) { Write-Host ''; Write-Info $Message }

if ($env:OS -ne 'Windows_NT') {
  throw 'install.ps1 currently supports Windows only. Please install the plugin manually.'
}
if ([string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
  throw 'USERPROFILE is not set; cannot locate the default install directory.'
}
if ($DshProfile -notmatch '^[A-Za-z0-9._-]+$') {
  throw "Invalid profile name: $DshProfile"
}

$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$pluginDir = Join-Path $InstallDir 'plugin'
$installer = Join-Path $pluginDir 'mcp\install.mjs'

# ------------------------------------------------------------------ tools
$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if (-not $gitCmd) { throw 'git was not found. Install Git for Windows first: https://git-scm.com/download/win' }

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw 'Node.js was not found. Install Node.js 20 or newer: https://nodejs.org/' }
$nodeExe = $nodeCmd.Source
$nodeVersion = (& $nodeExe --version)
if ($LASTEXITCODE -ne 0 -or -not $nodeVersion) { throw 'Unable to run node --version.' }
$nodeMajor = [int](($nodeVersion.Trim() -replace '^v', '') -split '\.')[0]
if ($nodeMajor -lt 20) { throw "Node.js $nodeVersion is too old. OneTeam requires Node.js 20 or newer." }

function Find-DshCli {
  if ($env:ONETEAM_DSH_CLI -and (Test-Path -LiteralPath $env:ONETEAM_DSH_CLI)) { return $env:ONETEAM_DSH_CLI }
  $cmd = Get-Command dsh -ErrorAction SilentlyContinue
  if ($cmd) {
    if ($cmd.Path) { return $cmd.Path }
    if ($cmd.Source) { return $cmd.Source }
  }
  $candidates = @()
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd') }
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd') }
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  return $null
}

$dshCmd = $null
if (-not $SkipPlugin) {
  $dshCmd = Find-DshCli
  if (-not $dshCmd) {
    throw 'DeepSeek Harness CLI (dsh) was not found. Install/open DeepSeek Harness Desktop first, or add dsh to PATH. You can also add the plugin folder manually in the DSH plugin page.'
  }
}

# Optional MCP targets: only touch clients that appear to exist on this machine.
$mcpTargets = @()
if (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.codebuddy')) { $mcpTargets += 'codebuddy' }
elseif (Get-Command codebuddy -ErrorAction SilentlyContinue) { $mcpTargets += 'codebuddy' }
if (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.workbuddy')) { $mcpTargets += 'workbuddy' }
elseif (Get-Command workbuddy -ErrorAction SilentlyContinue) { $mcpTargets += 'workbuddy' }

# ------------------------------------------------------------------ fetch source
Step "Checking source at $InstallDir"
$hasRepo = Test-Path -LiteralPath (Join-Path $InstallDir '.git')
if ($hasRepo) {
  $origin = (& $gitCmd.Source -C $InstallDir remote get-url origin 2>$null)
  if ($LASTEXITCODE -ne 0 -or -not $origin -or $origin -notmatch 'QIN8/OneTeam(\.git)?$') {
    throw "The folder is a git repository but its origin is not QIN8/OneTeam ($origin). Use -InstallDir to choose another folder; nothing was changed."
  }
  if ($DryRun) { Write-Info "Would update existing repository: git -C `"$InstallDir`" pull --ff-only" }
  else {
    Write-Info "Updating existing repository..."
    & $gitCmd.Source -C $InstallDir pull --ff-only
    if ($LASTEXITCODE -ne 0) { throw 'git pull --ff-only failed. Resolve the git error, then rerun this installer.' }
  }
}
elseif (Test-Path -LiteralPath $InstallDir) {
  $existing = @(Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue)
  if ($existing.Count -gt 0) {
    throw "The folder already exists and is not a OneTeam git repository: $InstallDir. Nothing was changed. Choose another folder with -InstallDir (for example `$env:USERPROFILE\OneTeam-dsh)."
  }
  if ($DryRun) { Write-Info "Would clone $RepoUrl into $InstallDir" }
  else {
    Write-Info "Cloning $RepoUrl ..."
    & $gitCmd.Source clone --depth 1 $RepoUrl $InstallDir
    if ($LASTEXITCODE -ne 0) { throw 'git clone failed. Check the network connection and that the repository is reachable.' }
  }
}
else {
  if ($DryRun) { Write-Info "Would clone $RepoUrl into $InstallDir" }
  else {
    $parent = Split-Path -Parent $InstallDir
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    Write-Info "Cloning $RepoUrl ..."
    & $gitCmd.Source clone --depth 1 $RepoUrl $InstallDir
    if ($LASTEXITCODE -ne 0) { throw 'git clone failed. Check the network connection and that the repository is reachable.' }
  }
}

# ------------------------------------------------------------------ dry run
if ($DryRun) {
  Write-Host ''
  Write-Info 'Dry run - no changes were made.'
  if (-not $SkipPlugin) { Write-Info "Would install DSH plugin: & `"$dshCmd`" plugin --profile $DshProfile add `"$pluginDir`"" }
  if (-not $SkipMcp) {
    if ($mcpTargets.Count -eq 0) { Write-Info 'Would skip MCP: neither CodeBuddy nor WorkBuddy was detected.' }
    foreach ($target in $mcpTargets) { Write-Info "Would connect MCP for ${target}: & `"$nodeExe`" `"$installer`" --target $target" }
  }
  exit 0
}

$packageFile = Join-Path $pluginDir 'package.json'
if (-not (Test-Path -LiteralPath $packageFile)) { throw "Installer error: plugin package was not found at $packageFile" }
$pkg = Get-Content -LiteralPath $packageFile -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $pkg.version

# ------------------------------------------------------------------ install DSH plugin
if (-not $SkipPlugin) {
  Step "Installing OneTeam $version into DeepSeek Harness profile '$DshProfile'"
  & $dshCmd plugin --profile $DshProfile add $pluginDir
  if ($LASTEXITCODE -ne 0) { throw 'DSH plugin installation failed. Read the error output above. You can also add the plugin folder from the DSH plugin page.' }
  Write-Ok 'DSH plugin installed.'
}

# ------------------------------------------------------------------ MCP (CodeBuddy / WorkBuddy)
$mcpFailed = $false
if ($SkipMcp) {
  Write-Info 'Skipping CodeBuddy / WorkBuddy MCP integration (-SkipMcp).'
}
elseif ($mcpTargets.Count -eq 0) {
  Write-Info 'CodeBuddy / WorkBuddy not detected - skipped MCP integration.'
  Write-Info "If you install them later, run: node `"$installer`""
}
else {
  foreach ($target in $mcpTargets) {
    Step "Connecting OneTeam MCP for $target"
    & $nodeExe $installer --target $target
    if ($LASTEXITCODE -ne 0) {
      $mcpFailed = $true
      Write-Host "[OneTeam] MCP setup for $target reported an error (exit code $LASTEXITCODE)." -ForegroundColor Yellow
    }
    else { Write-Ok "MCP entry for $target is ready." }
  }
}

# ------------------------------------------------------------------ summary
Write-Host ''
Write-Host '============================== OneTeam ==============================' -ForegroundColor Cyan
if (-not $SkipPlugin) { Write-Ok "Plugin: DSH profile '$DshProfile' -> $pluginDir" }
if ($mcpTargets.Count -gt 0 -and -not $SkipMcp -and -not $mcpFailed) { Write-Ok ("MCP: " + ($mcpTargets -join ', ')) }
if ($mcpFailed) { Write-Host '[OneTeam] MCP: one or more targets failed. Fix the error above and rerun the MCP command.' -ForegroundColor Yellow }
Write-Host ''
Write-Host 'NEXT STEPS:'
Write-Host '  1. Fully quit and reopen DeepSeek Harness (DSH Desktop).'
Write-Host '  2. Look at the left sidebar: OneTeam should appear under "Plugins".'
Write-Host '     If it is listed but disabled, enable dsh-oneteam in the DSH plugin page.'
if (-not $SkipPlugin) { Write-Host '  3. In OneTeam, open the Team identity tab, then disable members whose CLI is not installed/logged in.' }
if ($mcpTargets -contains 'codebuddy') { Write-Host '  - CodeBuddy: open a new session after DSH is running with OneTeam loaded.' }
if ($mcpTargets -contains 'workbuddy') { Write-Host '  - WorkBuddy: refresh MCP settings or restart WorkBuddy after DSH is running.' }
if ($mcpTargets.Count -eq 0 -and -not $SkipMcp) { Write-Host '  - MCP was skipped because no CodeBuddy/WorkBuddy installation was detected.' }
Write-Host '  - Never share the token in %USERPROFILE%\.dsh\oneteam\bridge.json.'
Write-Host '====================================================================' -ForegroundColor Cyan
if ($mcpFailed) { exit 1 }
exit 0
