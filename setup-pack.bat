@echo off
setlocal
rem First-time pack setup for the Tempus Launcher. Double-click to run.
rem It installs the launcher's tools, starts the pack folder next to this project (..\tempus-pack), reads the
rem mods of the TempusCobblemon-3.2.2-fixed-v2 instance and builds the manifest. Nothing is uploaded.
cd /d "%~dp0"
set "INSTANCE=%APPDATA%\ModrinthApp\profiles\TempusCobblemon-3.2.2-fixed-v2"
set "LOG=%~dp0setup-pack.log"
echo Tempus pack setup > "%LOG%"

where node >nul 2>nul || (echo Node.js was not found. Install it from https://nodejs.org and run this again. & echo NO NODE >> "%LOG%" & pause & exit /b 1)
if not exist "%INSTANCE%\mods" (echo The instance folder was not found: %INSTANCE% & echo NO INSTANCE >> "%LOG%" & pause & exit /b 1)

echo [1/4] Installing the launcher's tools (a few minutes the first time) ...
call npm install --no-audit --no-fund >> "%LOG%" 2>&1 || (echo npm install failed, see setup-pack.log & pause & exit /b 1)

echo [2/4] Starting the pack folder ...
if not exist "..\tempus-pack\pack.json" call npm run pack -- init >> "%LOG%" 2>&1

echo [3/4] Reading the instance's mods and looking them up on Modrinth ...
call npm run pack -- import "%INSTANCE%" --files options.txt >> "%LOG%" 2>&1 || (echo The import failed, see setup-pack.log & pause & exit /b 1)

echo [4/4] Building the manifest ...
call npm run pack -- build >> "%LOG%" 2>&1 || (echo The build failed, see setup-pack.log & pause & exit /b 1)

echo DONE >> "%LOG%"
echo.
echo Done. The pack is in ..\tempus-pack. Details are in setup-pack.log.
pause
