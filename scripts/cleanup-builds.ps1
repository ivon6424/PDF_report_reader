# Reclaim disk space from accumulated builds and test sandboxes.
#
# Default behaviour is a dry run: it prints the plan and changes nothing.
# Add -Apply to actually delete.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\cleanup-builds.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\cleanup-builds.ps1 -Apply
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\cleanup-builds.ps1 -KeepVersions 3 -IncludeTmp -Apply
#
# Protection rules (hard-coded on purpose):
#   * release\win-unpacked\data is the live document library shared by every
#     packaged build. It is never a deletion candidate, and the script aborts if
#     it cannot find it.
#   * A versioned build that carries its own win-unpacked\data\documents folder is
#     skipped, because deleting it would delete a private library copy.
#   * The newest -KeepVersions versioned builds are always kept.
#   * tmp\opt-* holds hand-written diagnostic scripts and is always kept.
#
# Keep this file ASCII-only: Windows PowerShell 5.1 decodes scripts without a BOM
# using the active ANSI code page.

param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [int]$KeepVersions = 2,
  [switch]$IncludeTmp,
  [switch]$EmptyTrash,
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'

function Get-DirSize {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return [int64]0 }
  return [int64]((Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue |
    Measure-Object -Sum Length).Sum)
}

$releaseDir = Join-Path $Root 'release'
$liveLibrary = Join-Path $releaseDir 'win-unpacked\data'
$liveDocuments = Join-Path $liveLibrary 'documents'

# ---- Preconditions -----------------------------------------------------------
if (-not (Test-Path -LiteralPath $liveDocuments)) {
  throw "Live library not found at $liveDocuments. Refusing to run: the data-root logic in electron\main.cjs may have changed."
}
$liveDocsBefore = (Get-ChildItem -LiteralPath $liveDocuments -Directory -Force -ErrorAction SilentlyContinue).Count

$versioned = @(Get-ChildItem -LiteralPath $releaseDir -Directory -Force |
  Where-Object { $_.Name -match '^v\d+(\.\d+)+$' })
if ($versioned.Count -eq 0) { throw "No versioned builds found under $releaseDir." }

$sorted = @($versioned | Sort-Object { [version]$_.Name.Substring(1) } -Descending)
$keep = @($sorted | Select-Object -First $KeepVersions)
$drop = @($sorted | Select-Object -Skip $KeepVersions)

foreach ($k in $keep) {
  $exe = Join-Path $k.FullName 'win-unpacked\Local Reader.exe'
  if (-not (Test-Path -LiteralPath $exe)) { throw "Kept build $($k.Name) has no Local Reader.exe. Aborting." }
}

# ---- Build the plan ----------------------------------------------------------
$plan = @()
foreach ($d in $drop) {
  $privateData = Test-Path -LiteralPath (Join-Path $d.FullName 'win-unpacked\data\documents')
  if ($privateData) {
    Write-Warning "Skipping $($d.Name): it contains its own document library."
    continue
  }
  $plan += [pscustomobject]@{ Kind = 'release-version'; Path = $d.FullName; Bytes = (Get-DirSize $d.FullName) }
}

if ($IncludeTmp) {
  $tmpDir = Join-Path $Root 'tmp'
  if (Test-Path -LiteralPath $tmpDir) {
    foreach ($d in Get-ChildItem -LiteralPath $tmpDir -Directory -Force) {
      if ($d.Name -like 'opt-*') { continue }   # diagnostic scripts, always kept
      $plan += [pscustomobject]@{ Kind = 'tmp'; Path = $d.FullName; Bytes = (Get-DirSize $d.FullName) }
    }
    foreach ($f in Get-ChildItem -LiteralPath $tmpDir -File -Force) {
      $plan += [pscustomobject]@{ Kind = 'tmp-file'; Path = $f.FullName; Bytes = [int64]$f.Length }
    }
  }
}

if ($EmptyTrash) {
  $trash = Join-Path $liveLibrary 'trash'
  if (Test-Path -LiteralPath $trash) {
    foreach ($d in Get-ChildItem -LiteralPath $trash -Force) {
      $bytes = if ($d.PSIsContainer) { Get-DirSize $d.FullName } else { [int64]$d.Length }
      $plan += [pscustomobject]@{ Kind = 'app-trash'; Path = $d.FullName; Bytes = $bytes }
    }
  }
}

$total = ($plan | Measure-Object -Sum Bytes).Sum
$byKind = $plan | Group-Object Kind | ForEach-Object {
  [pscustomobject]@{ Kind = $_.Name; Count = $_.Count; MB = [math]::Round((($_.Group | Measure-Object -Sum Bytes).Sum) / 1MB, 1) }
}

Write-Host ''
Write-Host "Keeping builds: $($keep.Name -join ', ')"
Write-Host ('Deleting {0} items, about {1:N1} GB' -f $plan.Count, ($total / 1GB))
$byKind | Sort-Object MB -Descending | Format-Table -AutoSize

if (-not $Apply) {
  Write-Host 'Dry run. Nothing was deleted. Re-run with -Apply to execute.' -ForegroundColor Yellow
  return
}

# ---- Execute -----------------------------------------------------------------
$done = 0; $freed = [int64]0; $failed = @()
foreach ($item in $plan) {
  try {
    if (Test-Path -LiteralPath $item.Path) {
      Remove-Item -LiteralPath $item.Path -Recurse -Force -Confirm:$false -ErrorAction Stop
      $freed += $item.Bytes
      $done++
    }
  } catch {
    $failed += [pscustomobject]@{ Path = $item.Path; Error = $_.Exception.Message }
  }
}

# ---- Post-checks -------------------------------------------------------------
$liveDocsAfter = (Get-ChildItem -LiteralPath $liveDocuments -Directory -Force -ErrorAction SilentlyContinue).Count
$newestExe = Join-Path $keep[0].FullName 'win-unpacked\Local Reader.exe'

Write-Host ''
Write-Host ('Deleted {0} items, freed {1:N1} GB' -f $done, ($freed / 1GB))
if ($failed.Count) { $failed | Format-Table -AutoSize; Write-Warning "$($failed.Count) item(s) could not be deleted (locked by a running app?)." }
Write-Host "Live library documents: $liveDocsBefore -> $liveDocsAfter (must match)"
Write-Host "Newest build executable present: $(Test-Path -LiteralPath $newestExe)"
Write-Host "Remaining builds: $((Get-ChildItem -LiteralPath $releaseDir -Directory | Where-Object { $_.Name -match '^v\d+(\.\d+)+$' }).Name -join ', ')"
if ($liveDocsBefore -ne $liveDocsAfter) { throw 'Live library document count changed. Investigate immediately.' }
