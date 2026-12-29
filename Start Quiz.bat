@echo off
title Bible Quiz: keep this open
cd /d "%~dp0"
echo.
echo  Gospel of Matthew Bible Quiz
echo  Keep this window open - closing it stops the quiz.
echo.
if exist "%~dp0runtime\node.exe" goto :bundled
where node >nul 2>nul
if errorlevel 1 goto :nonode
echo  Using the Node.js installed on this laptop.
echo.
node server.js
goto :ended
:bundled
"%~dp0runtime\node.exe" server.js
goto :ended
:nonode
echo  Node.js was not found on this laptop, so the quiz cannot start yet.
echo.
echo  What to do:
echo   1. On a laptop with internet, open https://nodejs.org
echo   2. Download the Windows ZIP of the LTS version.
echo   3. Open the ZIP and copy node.exe into the runtime folder
echo      next to Start Quiz.bat.
echo   4. Double-click Start Quiz.bat again.
echo.
:ended
echo.
pause