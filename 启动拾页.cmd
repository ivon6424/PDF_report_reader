@echo off
rem Launch the newest packaged build of Local Reader.
rem
rem This file used to hardcode a descending version list (v0.5.6, v0.5.5, ...).
rem After v0.5.7 was packaged the list was not updated, so double-clicking silently
rem started v0.5.6 and none of the newer validation or translation changes applied.
rem That reads as "the new build did not fix anything". The newest
rem release\v*\win-unpacked is now detected automatically, so packaging no longer
rem needs an edit here.
rem
rem Keep this file ASCII-only: cmd.exe reads scripts in the OEM code page and
rem misparses multi-byte comments.
setlocal
cd /d "%~dp0"

set "EXE="
set "FOUND=%TEMP%\local-reader-launch-%RANDOM%%RANDOM%.txt"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$rel = Join-Path (Get-Location) 'release'; $best = $null; foreach ($d in (Get-ChildItem -LiteralPath $rel -Directory -ErrorAction SilentlyContinue)) { if ($d.Name -match '^v\d+(\.\d+)+$' -and (Test-Path (Join-Path $d.FullName 'win-unpacked\Local Reader.exe'))) { if ((-not $best) -or ([version]$d.Name.Substring(1) -gt [version]$best.Name.Substring(1))) { $best = $d } } }; if ($best) { Join-Path $best.FullName 'win-unpacked\Local Reader.exe' }" > "%FOUND%" 2>nul
for /f "usebackq delims=" %%I in ("%FOUND%") do if not defined EXE set "EXE=%%I"
del "%FOUND%" >nul 2>nul

if defined EXE (
  echo Starting %EXE%
  rem Never pass the target as an argument: Electron treats the first non-switch
  rem argument as the app entry point and aborts with a SyntaxError when it is a
  rem PDF or a shiyue:// link. The app reads it from READER_OPEN instead.
  set "READER_OPEN=%~1"
  start "" "%EXE%"
  exit /b
)

if exist "release\win-unpacked\Local Reader.exe" (
  echo WARNING: no versioned build found, starting the unversioned release\win-unpacked app.
  set "READER_OPEN=%~1"
  start "" "release\win-unpacked\Local Reader.exe"
  exit /b
)

if not exist "dist\index.html" (
  echo No packaged build found. Run scripts\setup.ps1 first.
  pause
  exit /b 1
)
echo No packaged build found, starting in development mode.
start "" "node_modules\electron\dist\electron.exe" .
