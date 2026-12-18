@echo off
REM VeoBridge installer for Windows (PowerShell/CMD)
REM Requirements: Node.js >= 20 from https://nodejs.org
cd /d "%~dp0"

echo --- VeoBridge installer (Windows) ---

where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is not installed. Install Node.js ^>= 20 from https://nodejs.org then re-run.
  exit /b 1
)
node --version
echo [OK] Node.js found

echo - Installing dependencies...
call npm install --no-audit --no-fund || goto :fail

echo - Building server and dashboard...
call npm run build || goto :fail

if not exist .env (
  copy .env.example .env >nul
  for /f %%k in ('node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"') do (
    powershell -Command "(Get-Content .env) -replace '^VEOBRIDGE_ENCRYPTION_KEY=$','VEOBRIDGE_ENCRYPTION_KEY=%%k' | Set-Content .env"
  )
  echo [OK] Created .env with a fresh encryption key
)

echo - Starting VeoBridge on http://localhost:8080 (Ctrl+C to stop)...
echo   Admin password will be in data\admin_password.txt after first start
call npm start
exit /b 0

:fail
echo [X] Build failed - see output above.
exit /b 1
