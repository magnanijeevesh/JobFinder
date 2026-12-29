@echo off
title JobFinder
cd /d "%~dp0.."
node local-ai\gui\server.mjs --open
if errorlevel 1 pause
