@echo off
title Install JobFinder
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local-ai\install.ps1" %*
echo.
pause
