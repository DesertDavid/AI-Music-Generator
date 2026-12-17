@echo off
rem Starts Cadence. The app starts the local music engine itself and opens your browser.
title Cadence - AI Music Generator
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed or not on PATH. & pause & exit /b 1)
set CADENCE_OPEN=1
node server.mjs
if errorlevel 1 pause
