# Disk audit for the Local Reader workspace. Read-only: it never deletes anything.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\disk-audit.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\disk-audit.ps1 -Json output\disk-audit.json
#
# Keep this file ASCII-only: Windows PowerShell 5.1 decodes scripts without a BOM
# using the active ANSI code page.

param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string]$Json = ''
)

$ErrorActionPreference = 'Stop'

function Get-DirSize {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return [pscustomobject]@{ Bytes = 0; Files = 0 } }
  $m = Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue |
       Measure-Object -Sum Length
  return [pscustomobject]@{ Bytes = [int64]($m.Sum); Files = [int]($m.Count) }
}

function To-MB { param([int64]$Bytes) return [math]::Round($Bytes / 1MB, 1) }

# 1. Top-level breakdown.
$top = @()
foreach ($item in Get-ChildItem -LiteralPath $Root -Force) {
  if ($item.PSIsContainer) {
    $s = Get-DirSize $item.FullName
  } else {
    $s = [pscustomobject]@{ Bytes = [int64]$item.Length; Files = 1 }
  }
  $top += [pscustomobject]@{
    name     = $item.Name
    kind     = if ($item.PSIsContainer) { 'dir' } else { 'file' }
    sizeMB   = To-MB $s.Bytes
    sizeGB   = [math]::Round($s.Bytes / 1GB, 2)
    files    = $s.Files
    modified = $item.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
  }
}
$top = $top | Sort-Object sizeMB -Descending

# 2. Packaged builds under release\.
$releaseDir = Join-Path $Root 'release'
$releases = @()
if (Test-Path -LiteralPath $releaseDir) {
  foreach ($d in Get-ChildItem -LiteralPath $releaseDir -Directory -Force) {
    $s = Get-DirSize $d.FullName
    $releases += [pscustomobject]@{
      name        = $d.Name
      versioned   = [bool]($d.Name -match '^v\d+(\.\d+)+$')
      sizeMB      = To-MB $s.Bytes
      hasExe      = Test-Path -LiteralPath (Join-Path $d.FullName 'win-unpacked\Local Reader.exe')
      # A "data" folder inside a versioned build would hold a private library copy.
      privateData = Test-Path -LiteralPath (Join-Path $d.FullName 'win-unpacked\data')
      modified    = $d.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
    }
  }
  $releases = $releases | Sort-Object name
}

# 3. Scratch directory under tmp\.
$tmpDir = Join-Path $Root 'tmp'
$tmpBuckets = @()
if (Test-Path -LiteralPath $tmpDir) {
  foreach ($d in Get-ChildItem -LiteralPath $tmpDir -Directory -Force) {
    $s = Get-DirSize $d.FullName
    $bucket = switch -Regex ($d.Name) {
      '^build-'            { 'packaging-staging' }
      'e2e|ui-|real-api|package-|^v0\d' { 'test-sandbox' }
      '^opt-'              { 'diagnostic-keep' }
      default              { 'test-sandbox' }
    }
    $tmpBuckets += [pscustomobject]@{
      name   = $d.Name
      bucket = $bucket
      sizeMB = To-MB $s.Bytes
      files  = $s.Files
    }
  }
}

# 4. The live library: every packaged build resolves it through electron\main.cjs.
$library = [pscustomobject]@{ path = ''; sizeMB = 0; documentsMB = 0; trashMB = 0; applicationMB = 0; exists = $false }
$legacy = Join-Path $releaseDir 'win-unpacked\data'
if (Test-Path -LiteralPath (Join-Path $legacy 'documents')) {
  $library = [pscustomobject]@{
    path          = $legacy
    exists        = $true
    sizeMB        = To-MB (Get-DirSize $legacy).Bytes
    documentsMB   = To-MB (Get-DirSize (Join-Path $legacy 'documents')).Bytes
    trashMB       = To-MB (Get-DirSize (Join-Path $legacy 'trash')).Bytes
    applicationMB = To-MB (Get-DirSize (Join-Path $legacy 'application')).Bytes
  }
}

$report = [pscustomobject]@{
  generatedAt      = (Get-Date).ToString('o')
  root             = $Root
  totalGB          = [math]::Round((($top | Measure-Object -Sum sizeMB).Sum) / 1024, 2)
  liveLibrary      = $library
  topLevel         = $top
  releases         = $releases
  releaseSummary   = [pscustomobject]@{
    versionedCount    = ($releases | Where-Object { $_.versioned }).Count
    versionedTotalGB  = [math]::Round((($releases | Where-Object { $_.versioned } | Measure-Object -Sum sizeMB).Sum) / 1024, 2)
    buildsWithOwnData = ($releases | Where-Object { $_.privateData }).Count
  }
  tmpSummary       = [pscustomobject]@{
    dirCount       = $tmpBuckets.Count
    totalGB        = [math]::Round((($tmpBuckets | Measure-Object -Sum sizeMB).Sum) / 1024, 2)
    stagingGB      = [math]::Round((($tmpBuckets | Where-Object { $_.bucket -eq 'packaging-staging' } | Measure-Object -Sum sizeMB).Sum) / 1024, 2)
    testSandboxGB  = [math]::Round((($tmpBuckets | Where-Object { $_.bucket -eq 'test-sandbox' } | Measure-Object -Sum sizeMB).Sum) / 1024, 2)
  }
  tmpDirectories   = $tmpBuckets
}

$top | Format-Table @{ n = 'Directory'; e = { $_.name } }, @{ n = 'MB'; e = { $_.sizeMB } }, @{ n = 'Files'; e = { $_.files } }, @{ n = 'Modified'; e = { $_.modified } } -AutoSize
"Total: $($report.totalGB) GB"
"Live library: $($library.path) ($($library.sizeMB) MB)"
"Release versions: $($report.releaseSummary.versionedCount) dirs, $($report.releaseSummary.versionedTotalGB) GB"
"tmp: $($report.tmpSummary.dirCount) dirs, $($report.tmpSummary.totalGB) GB (staging $($report.tmpSummary.stagingGB) GB, sandboxes $($report.tmpSummary.testSandboxGB) GB)"

if ($Json) {
  $outPath = if ([System.IO.Path]::IsPathRooted($Json)) { $Json } else { Join-Path $Root $Json }
  $dir = Split-Path -Parent $outPath
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $outPath -Encoding UTF8
  "Report written to $outPath"
}
