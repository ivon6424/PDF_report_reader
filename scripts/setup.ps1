$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
if (-not (Test-Path '.venv\Scripts\python.exe')) {
  python -m venv .venv
  if ($LASTEXITCODE -ne 0) { throw 'Python 3.12 or newer is required.' }
}
& '.\.venv\Scripts\python.exe' -m pip install --cache-dir .cache/pip -r backend/requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'Python dependencies could not be installed.' }
& '.\.venv\Scripts\python.exe' scripts/download_model.py
if ($LASTEXITCODE -ne 0) { throw 'Translation model download failed.' }
$env:ELECTRON_CACHE = Join-Path $projectRoot '.cache\electron'
npm.cmd install
if ($LASTEXITCODE -ne 0) { throw 'Node dependencies could not be installed.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
Write-Host 'Ready. Run the desktop launcher.'
