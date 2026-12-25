@echo off
cd /d "%~dp0"
"%~dp0runtime\node.exe" server.js
echo.
pause