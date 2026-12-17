@echo off
rem Starts Desert Music Studio. The app starts the local music engine itself and opens your browser.
title Desert Music Studio
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed or not on PATH. & pause & exit /b 1)
set CADENCE_OPEN=1
node server.mjs
if errorlevel 1 pause
