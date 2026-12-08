@echo off
setlocal EnableExtensions
title TAMS Bridge - uninstall

net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click uninstall.cmd and choose "Run as administrator".
  pause
  exit /b 1
)

schtasks /Delete /TN "TAMS Bridge" /F
echo.
echo The TAMS Bridge no longer runs. You can now delete this folder.
echo The read-only ERP login (tams_reader) is left in place; to remove it, run in SSMS:
echo   DROP USER [tams_reader];   (in the ERP database)
echo   DROP LOGIN [tams_reader];  (in master)
echo.
pause
