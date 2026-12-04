# Installs missing tools, then starts Claude Code on crewmap-prompt.md. Window stays open on errors.
Set-Location (Join-Path $PSScriptRoot '..\..')
New-Item -ItemType Directory -Force .launch | Out-Null
Start-Transcript -Path .launch\launch.log -Force | Out-Null

if (-not $env:ANDROID_HOME -and (Test-Path "$env:LOCALAPPDATA\Android\Sdk")) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
if (-not $env:JAVA_HOME -and (Test-Path 'C:\Program Files\Android\Android Studio\jbr')) { $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' }

# New installs only reach new processes; re-read PATH from the registry.
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ";$HOME\.local\bin"
  if ($env:ANDROID_HOME) { $env:Path += ";$env:ANDROID_HOME\platform-tools" }
  if ($env:JAVA_HOME) { $env:Path += ";$env:JAVA_HOME\bin" }
}
function Have($c) { [bool](Get-Command $c -ErrorAction SilentlyContinue) }
Refresh-Path

if (-not (Have git)) { winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements; Refresh-Path }
if (-not (Have gh))  { winget install --id GitHub.cli -e --accept-source-agreements --accept-package-agreements; Refresh-Path }
# Child process: the installer may call exit, which would close this window.
if (-not (Have claude)) { powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"; Refresh-Path }

# Repo toolchain (portable adb, node, pnpm, maestro under .tools/) first on PATH.
. .\tools\env.ps1

foreach ($t in 'git','gh','claude','node','pnpm','java','adb','maestro') { "--- {0}: {1}" -f $t, (Get-Command $t -ErrorAction SilentlyContinue).Source }
if (Have adb) { adb devices -l }

if (-not (Have claude)) { Write-Host "Claude Code is not installed. Tell Claude in chat."; Stop-Transcript | Out-Null; return }

gh auth status 2>&1 | Out-Host
if ($LASTEXITCODE -ne 0) { gh auth login --web --git-protocol https }
"starting claude"
Stop-Transcript | Out-Null
claude "@crewmap-prompt.md Proceed with this prompt."
