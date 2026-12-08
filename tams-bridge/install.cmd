@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title TAMS Bridge - step 2: install

net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click install.cmd and choose "Run as administrator".
  pause
  exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org, then run install.cmd again.
  pause
  exit /b 1
)

if not exist config.env (
  echo config.env not found. Run setup-erp-login.cmd first.
  pause
  exit /b 1
)

echo.
echo [1/4] Installing the SQL Server driver...
call npm install --omit=dev --no-audit --no-fund --loglevel=error
if errorlevel 1 (
  echo npm install failed. Check the internet connection and try again.
  pause
  exit /b 1
)

echo [2/4] Protecting config.env, which holds the ERP password...
rem Only Administrators (S-1-5-32-544) and SYSTEM (S-1-5-18) may read it.
icacls config.env /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" >nul

echo [3/4] Testing the connections...
node bridge.js check
if errorlevel 1 (
  echo Fix the problem above, then run install.cmd again.
  pause
  exit /b 1
)

echo [4/4] Scheduling the bridge to check in with TAMS every 2 minutes...
for /f "delims=" %%N in ('where node') do (
  set "NODE=%%N"
  goto :havenode
)
:havenode
schtasks /Create /TN "TAMS Bridge" /SC MINUTE /MO 2 /RU SYSTEM /RL HIGHEST /TR "\"%NODE%\" \"%~dp0bridge.js\"" /F >nul
if errorlevel 1 (
  echo Could not create the scheduled task.
  pause
  exit /b 1
)
schtasks /Run /TN "TAMS Bridge" >nul

echo.
echo  Done. The bridge checks in with TAMS every 2 minutes and syncs every day at noon.
echo  Admins can press "Sync now" on the TAMS Students page at any time.
echo  It keeps working after restarts. Log file: %~dp0logs\bridge.log
echo.
pause
