@echo off
setlocal
cd /d "%~dp0"
title LaserLab Phone
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.14 or newer and open LaserLab.cmd first.
  pause
  exit /b 1
)
node phone.mjs
if errorlevel 1 (
  pause
  exit /b 1
)
