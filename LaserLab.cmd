@echo off
setlocal
cd /d "%~dp0"
title LaserLab
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.14 or newer from https://nodejs.org/ and reopen LaserLab.
  pause
  exit /b 1
)
if /I "%~1"=="ecosystem" (
  node start.mjs ecosystem
) else (
  node start.mjs
)
if errorlevel 1 pause
