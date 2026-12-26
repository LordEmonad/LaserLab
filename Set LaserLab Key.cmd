@echo off
setlocal
cd /d "%~dp0"
title LaserLab - Fortytwo key
echo Save a dedicated Fortytwo key for this Windows account.
powershell.exe -NoLogo -NoProfile -File "%~dp0server\set-key.ps1"
if errorlevel 1 goto :end
if defined FORTYTWO_API_KEY (
  echo Environment key takes priority. Clear it before checking the saved key.
  goto :end
)
if exist "node_modules\tsx\dist\cli.mjs" call npm run check:fortytwo
:end
pause
