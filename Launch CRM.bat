@echo off
setlocal EnableExtensions
title Outreach CRM - Localhost Server
set "APP_DIR=%~dp0"
set "SERVER_SCRIPT=%APP_DIR%crm_server.py"
set "PY="

for /f "delims=" %%I in ('where python 2^>nul') do (
  set "PY=%%I"
  goto :run
)

for /f "delims=" %%I in ('where py 2^>nul') do (
  set "PY=%%I"
  goto :run
)

for /d %%D in ("%LocalAppData%\Programs\Python\Python*") do (
  if exist "%%~D\python.exe" (
    set "PY=%%~D\python.exe"
    goto :run
  )
)

echo Python 3 was not found on this PC. Please install Python 3 to run the local CRM server.
pause
exit /b 1

:run
"%PY%" "%SERVER_SCRIPT%"
if errorlevel 2 (
  echo.
  pause
)
exit /b 0
