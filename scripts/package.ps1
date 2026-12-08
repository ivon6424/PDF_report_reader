$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
& $PSScriptRoot\build_worker.ps1
if ($LASTEXITCODE -ne 0) { throw 'Worker packaging failed.' }
$env:ELECTRON_BUILDER_CACHE = Join-Path $projectRoot '.cache\electron-builder'
npm.cmd run package
if ($LASTEXITCODE -ne 0) { throw 'Desktop packaging failed.' }
$releaseVersion = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
Write-Host "The portable desktop app is in release\v$releaseVersion\win-unpacked."

# Disk guard. Every packaging run writes a full copy of Electron, the worker and
# the models (~800 MB), so old builds pile up silently. Warn when the agreed
# retention is exceeded. Nothing is deleted here on purpose: reclaim only after
# the new build has been verified, via scripts\cleanup-builds.ps1.
$keep = if ($env:READER_KEEP_VERSIONS) { [int]$env:READER_KEEP_VERSIONS } else { 2 }
$versionDirs = @(Get-ChildItem -LiteralPath (Join-Path $projectRoot 'release') -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^v\d+(\.\d+)+$' })
if ($versionDirs.Count -gt $keep) {
  $releaseGB = [math]::Round((($versionDirs | ForEach-Object {
    (Get-ChildItem -LiteralPath $_.FullName -Recurse -Force -File -ErrorAction SilentlyContinue |
      Measure-Object -Sum Length).Sum
  } | Measure-Object -Sum).Sum / 1GB, 2)
  Write-Warning "release\ holds $($versionDirs.Count) builds ($releaseGB GB); the agreed retention is $keep."
  Write-Host 'After verifying the new build, reclaim with:'
  Write-Host "  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\cleanup-builds.ps1 -KeepVersions $keep -IncludeTmp"
}
