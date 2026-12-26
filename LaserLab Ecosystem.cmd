@echo off
setlocal
cd /d "%~dp0"
call "LaserLab.cmd" ecosystem
exit /b %errorlevel%
