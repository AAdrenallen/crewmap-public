# One click: build the preview APK from the current commit and publish it (docs/RELEASE.md runbook). Stops on the first error.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')
New-Item -ItemType Directory -Force .launch, .cache | Out-Null
Start-Transcript -Path .launch\publish.log -Force | Out-Null
function Run($what, [scriptblock]$cmd) { Write-Host "`n=== $what"; & $cmd; if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" } }
$gradleLog = Join-Path (Get-Location) '.cache\publish-gradle.log'
try {
  . .\tools\env.ps1
  if (git status --porcelain --untracked-files=no) { throw 'Uncommitted changes: commit them first so the preview matches a commit.' }
  $bash = 'C:\Program Files\Git\bin\bash.exe'
  Run 'install' { pnpm install --frozen-lockfile }
  $env:APP_VARIANT = 'preview'
  # Native config changed since the last preview (app.config.ts, package.json), so prebuild again.
  Push-Location apps\mobile
  Run 'prebuild' { npx expo prebuild --platform android --no-install }
  Push-Location android
  $env:CMAKE_BUILD_PARALLEL_LEVEL = '4'
  Run 'stop gradle daemons' { .\gradlew.bat --stop }
  try {
    Run 'build APK' { .\gradlew.bat :app:assembleRelease --max-workers=3 2>&1 | Tee-Object -FilePath $gradleLog }
  } catch {
    Write-Host "`n--- last 40 lines of $gradleLog"
    Get-Content $gradleLog -Tail 40 | Out-Host
    throw
  }
  Pop-Location; Pop-Location
  Run 'public snapshot' { & $bash tools/publish-public.sh }
  Run 'publish preview' { & $bash tools/release/publish-preview.sh }
  Write-Host "`nDONE: https://github.com/AAdrenallen/crewmap-public/releases/download/preview/CrewMap-Preview.apk"
} catch { Write-Host "`nFAILED: $_" -ForegroundColor Red }
finally { Stop-Transcript | Out-Null }
