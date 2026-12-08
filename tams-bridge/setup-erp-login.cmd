@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title TAMS Bridge - step 1: ERP login

net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click setup-erp-login.cmd and choose "Run as administrator".
  pause
  exit /b 1
)

where sqlcmd >nul 2>&1
if errorlevel 1 (
  echo sqlcmd was not found. Run this on the machine where the ERP's SQL Server is installed.
  pause
  exit /b 1
)

echo.
echo  This creates a read-only login called tams_reader in the ERP database.
echo  It does not restart SQL Server and does not change anything the ERP uses.
echo.

set "SQLSERVER="
set /p "SQLSERVER=SQL Server name (press Enter for localhost): "
if "%SQLSERVER%"=="" set "SQLSERVER=localhost"

set "ERPDB="
set /p "ERPDB=ERP database name (for example dbkaiboidb): "
if "%ERPDB%"=="" (
  echo A database name is required.
  pause
  exit /b 1
)

rem A random 24-character password (letters and digits) that nobody needs to remember.
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "$c=[char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; (-join (1..21 | ForEach-Object { $c | Get-Random })) + 'Aa9'"`) do set "PASS=%%P"
if "%PASS%"=="" (
  echo Could not generate a password.
  pause
  exit /b 1
)

echo.
echo Creating the login...
sqlcmd -S "%SQLSERVER%" -E -b -i "%~dp0erp-reader-setup.sql" -v ErpDb="%ERPDB%" TamsPassword="%PASS%"
if errorlevel 1 (
  echo.
  echo Setting up the login failed. See the message above.
  pause
  exit /b 1
)

if not exist config.env copy /y config.example.env config.env >nul
powershell -NoProfile -Command "$t = Get-Content 'config.env'; $t = $t -replace '^ERP_DB_SERVER=.*','ERP_DB_SERVER=%SQLSERVER%' -replace '^ERP_DB_NAME=.*','ERP_DB_NAME=%ERPDB%' -replace '^ERP_DB_USER=.*','ERP_DB_USER=tams_reader' -replace '^ERP_DB_PASSWORD=.*','ERP_DB_PASSWORD=%PASS%'; Set-Content 'config.env' $t"

echo.
echo  Done. The ERP login is ready and its details are saved in config.env.
echo.
echo  Next: open config.env in Notepad, fill in TAMS_URL and BRIDGE_KEY,
echo  then right-click install.cmd and choose "Run as administrator".
echo.
pause
