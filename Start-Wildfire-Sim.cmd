@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22.13 or later and pnpm, then run pnpm install in this folder.
  pause
  exit /b 1
)
set "WILDFIRE_SIM_NODE=node"
if not exist "node_modules\vinext\dist\cli.js" (
  echo Dependencies are missing. Install Node.js and pnpm, then run pnpm install in this folder.
  pause
  exit /b 1
)
echo Opening Wildfire Sim at http://127.0.0.1:5173/
echo Keep this window open while using the app. Press Ctrl+C to stop it.
"%WILDFIRE_SIM_NODE%" scripts\run-framework.mjs dev
pause
