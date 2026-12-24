@echo off
setlocal EnableExtensions
title Deploy Outreach CRM Code to Railway
cd /d "%~dp0"

echo ==========================================
echo   Deploy Outreach CRM Code to Railway
echo ==========================================
echo.
echo Note: Only code/HTML/config changes are staged.
echo Live lead data (data/crm_data.json) and .env.local are NEVER pushed by this script.
echo.

git status --short
echo.

REM Stage all tracked/untracked changes EXCEPT data/crm_data.json and .env*
git add -A -- . ":(exclude)data/crm_data.json" ":(exclude).env" ":(exclude).env.*"

REM Ensure .env.example stays allowed if modified
if exist ".env.example" git add ".env.example"

git diff --cached --quiet
if %errorlevel%==0 (
  echo No code/HTML changes to deploy. Railway is already up to date.
  echo.
  pause
  exit /b 0
)

echo Staged changes to deploy:
git diff --cached --stat
echo.

set "COMMIT_MSG="
set /p "COMMIT_MSG=Commit message (leave blank for timestamp): "
if "%COMMIT_MSG%"=="" (
  for /f %%I in ('powershell -NoProfile -Command "Get-Date -Format 'yyyy-MM-dd HH:mm'"') do set "NOW=%%I"
  set "COMMIT_MSG=Update CRM site (%NOW%)"
)

git commit -m "%COMMIT_MSG%"
if errorlevel 1 (
  echo.
  echo Commit failed. Nothing was pushed.
  pause
  exit /b 1
)

echo.
echo Pushing to GitHub (origin/main) to trigger Railway auto-deploy...
git push origin main
if errorlevel 1 (
  echo.
  echo Push failed. Check your internet connection or git login.
  pause
  exit /b 1
)

echo.
echo Done! Railway is now deploying your changes automatically.
echo Live site: https://outreach-crm-production-bc5f0747.up.railway.app
echo.
pause
exit /b 0
