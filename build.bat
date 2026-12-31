@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "APP_VERSION=1.20.0"
if exist "package.json" (
    for /f "tokens=2 delims=:, " %%a in ('findstr /C:"\"version\"" package.json 2^>nul') do (
        set "APP_VERSION=%%~a"
        goto :version_done
    )
)
:version_done

title RJSP Download Manager - Windows Build Kit v%APP_VERSION%
color 0B

echo =====================================================================
echo           RJSP DOWNLOAD MANAGER - WINDOWS BUILD KIT v%APP_VERSION%
echo             Made by RJSP (Rodney Jan S. Parian)
echo =====================================================================
echo.
echo Working directory: %CD%
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not found in your PATH.
    echo Please install Node.js 22 or later from https://nodejs.org
    echo Then run this build.bat again.
    echo.
    pause
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm is not found in your PATH.
    echo Please reinstall Node.js 22 or later from https://nodejs.org
    echo.
    pause
    exit /b 1
)

echo [1/5] Verifying Node.js environment...
call node -v
call npm -v
echo.

echo [2/5] Installing dependencies and Electron tools...
call npm install --no-audit --no-fund
if errorlevel 1 (
    echo [INFO] Retrying npm install with --legacy-peer-deps...
    call npm install --legacy-peer-deps --no-audit --no-fund
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        echo.
        pause
        exit /b 1
    )
)

call npm install --no-save --legacy-peer-deps --no-audit --no-fund electron electron-builder
if errorlevel 1 (
    echo [ERROR] electron build tools installation failed.
    echo.
    pause
    exit /b 1
)

echo.
echo [3/5] Running logic verification tests...
call npm test
if errorlevel 1 (
    echo [WARNING] Some tests reported issues, proceeding with build...
)

echo.
echo [4/5] Compiling shared React + Tailwind production UI...
call npm run build
if errorlevel 1 (
    echo [ERROR] Production UI build failed.
    echo.
    pause
    exit /b 1
)

echo.
echo [5/5] Compiling Electron native shell ^& packaging Windows installer (.exe)...
if not exist "dist-electron-main" mkdir "dist-electron-main"
call npx esbuild electron/main.ts --bundle --platform=node --format=esm --external:electron --outfile=dist-electron-main/main.js
if errorlevel 1 (
    echo [ERROR] Failed to compile electron/main.ts.
    echo.
    pause
    exit /b 1
)
call npx esbuild electron/preload.ts --bundle --platform=node --format=cjs --external:electron --outfile=dist-electron-main/preload.cjs
if errorlevel 1 (
    echo [ERROR] Failed to compile electron/preload.ts.
    echo.
    pause
    exit /b 1
)
call npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=dist-electron-main/server.mjs
if errorlevel 1 (
    echo [ERROR] Failed to bundle server.ts.
    echo.
    pause
    exit /b 1
)

echo Verifying bundled FFmpeg binary ^(ffmpeg.exe^)...
if not exist "node_modules\ffmpeg-static\ffmpeg.exe" (
    echo [INFO] Downloading bundled FFmpeg binary for YouTube MP4/MP3 support...
    call node node_modules\ffmpeg-static\install.js
)
if not exist "node_modules\ffmpeg-static\ffmpeg.exe" (
    echo [ERROR] node_modules\ffmpeg-static\ffmpeg.exe is missing.
    echo Please check your internet connection or antivirus and run build.bat again.
    echo.
    pause
    exit /b 1
)
for %%F in ("node_modules\ffmpeg-static\ffmpeg.exe") do (
    if %%~zF LSS 10000000 (
        echo [INFO] FFmpeg binary appears incomplete; re-downloading...
        del /f /q "node_modules\ffmpeg-static\ffmpeg.exe" >nul 2>nul
        call node node_modules\ffmpeg-static\install.js
    )
)
if not exist "node_modules\ffmpeg-static\ffmpeg.exe" (
    echo [ERROR] Failed to obtain valid ffmpeg.exe for packaging.
    echo.
    pause
    exit /b 1
)

echo Packaging NSIS Installer and Portable Executable...
call npx electron-builder --win nsis portable --x64 --config electron-builder.json
if errorlevel 1 (
    echo [ERROR] electron-builder failed. Check the logs above.
    echo.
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
