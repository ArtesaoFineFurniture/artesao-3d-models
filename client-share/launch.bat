@echo off
setlocal
set "PATH=C:\Program Files\GitHub CLI;C:\Program Files\Git\cmd;%PATH%"
cd /d "%~dp0.."
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed yet.
  echo Double-click setup-windows.bat in the client-share folder and leave it open until it finishes.
  pause
  exit /b 1
)
node "client-share\server.mjs" %*
if errorlevel 1 (
  echo.
  echo The tool stopped. You can leave this window open if you need to ask for help.
  pause
)
