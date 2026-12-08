$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$env:PYINSTALLER_CONFIG_DIR = Join-Path $projectRoot '.cache\pyinstaller'
& '.\.venv\Scripts\python.exe' -m PyInstaller --noconfirm --clean --name reader-worker --onedir --console --distpath runtime --workpath build/worker --specpath build --collect-all pypdfium2 --collect-all rapidocr_onnxruntime --collect-all ctranslate2 --collect-all sentencepiece --collect-all onnxruntime backend/worker.py
if ($LASTEXITCODE -ne 0) { throw 'Worker build failed.' }
