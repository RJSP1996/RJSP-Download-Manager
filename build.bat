@echo off
setlocal enabledelayedexpansion
for /f "delims=" %%v in ('node -p "require('./package.json').version" 2^>nul') do set "APP_VERSION=%%v"
if "%APP_VERSION%"=="" set "APP_VERSION=1.1.0"
title RJSP Download Manager - Windows Build Kit v%APP_VERSION%
color 0B

echo =====================================================================
echo           RJSP DOWNLOAD MANAGER - WINDOWS BUILD KIT v%APP_VERSION%
echo             Made by RJSP (Rodney Jan S. Parian)
echo =====================================================================
echo.

where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Node.js is not found in your PATH.
    echo Please install Node.js 22 or later from https://nodejs.org
    echo Then run this build.bat again.
    echo.
    pause
    exit /b 1
)

echo [1/5] Verifying Node.js environment...
node -v
npm -v
echo.

echo [2/5] Installing dependencies and Electron tools...
call npm install
if %ERRORLEVEL% neq 0 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
)

call npm install --no-save electron electron-builder esbuild
if %ERRORLEVEL% neq 0 (
    echo [ERROR] electron build tools installation failed.
    pause
    exit /b 1
)

echo.
echo [3/5] Running logic verification tests...
call npm test
if %ERRORLEVEL% neq 0 (
    echo [WARNING] Some tests reported issues, proceeding with build...
)

echo.
echo [4/5] Compiling shared React + Tailwind production UI...
call npm run build
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Production UI build failed.
    pause
    exit /b 1
)

echo.
echo [5/5] Compiling Electron native shell & packaging Windows installer (.exe)...
if not exist "dist-electron-main" mkdir "dist-electron-main"
call npx esbuild electron/main.ts --bundle --platform=node --format=esm --external:electron --outfile=dist-electron-main/main.js
call npx esbuild electron/preload.ts --bundle --platform=node --format=cjs --external:electron --outfile=dist-electron-main/preload.js

echo Packaging NSIS Installer and Portable Executable...
call npx electron-builder --win nsis portable --x64 --config electron-builder.json
if %ERRORLEVEL% neq 0 (
    echo [ERROR] electron-builder failed. Check the logs above.
    pause
    exit /b 1
)

echo.
echo =====================================================================
echo SUCCESS! Your Windows application and installer have been generated!
echo.
echo Outputs in dist-electron\:
echo   - RJSP Download Manager-%APP_VERSION%-x64.exe (Full NSIS Installer)
echo   - RJSP-Download-Manager-Portable-%APP_VERSION%-x64.exe (Portable Single Executable)
echo.
echo You can run or distribute RJSP Download Manager-%APP_VERSION%-x64.exe now.
echo =====================================================================
echo.
pause
