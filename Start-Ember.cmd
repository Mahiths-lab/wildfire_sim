@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if not errorlevel 1 (
  set "EMBER_NODE=node"
) else (
  set "EMBER_NODE=C:\Program Files\WindowsApps\OpenAI.CodexPrimaryRuntime.v26-1105-1297-0_26.1105.1297.0_x64__3k8sg7r9htsxt\dependencies\node\bin\node.exe"
)
if not exist "node_modules\vinext\dist\cli.js" (
  echo Dependencies are missing. Install Node.js and pnpm, then run pnpm install in this folder.
  pause
  exit /b 1
)
echo Opening Ember at http://127.0.0.1:5173/
echo Keep this window open while using the app. Press Ctrl+C to stop it.
"%EMBER_NODE%" scripts\run-framework.mjs dev
pause
