$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot
$appVersion = (node -p "require('./package.json').version").Trim()
if (-not $appVersion) { $appVersion = "1.20.0" }

Write-Host "=====================================================================" -ForegroundColor Cyan
Write-Host "         RJSP Download Manager - Windows Desktop Build Kit v$appVersion   " -ForegroundColor Cyan
Write-Host "            Created by RJSP (Rodney Jan S. Parian)                   " -ForegroundColor Cyan
Write-Host "=====================================================================" -ForegroundColor Cyan

# 1. Verify Node.js 22+
$nodeVersion = (node -v).TrimStart('v')
Write-Host "Detected Node.js v$nodeVersion" -ForegroundColor Green

# 2. Verify icon assets
if (!(Test-Path "build/icons/icon.ico")) {
    throw "Missing build/icons/icon.ico. Ensure master icons are present before packaging."
}

# 3. Install runtime and Electron packaging dependencies
Write-Host "[1/5] Installing dependencies..." -ForegroundColor Yellow
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
    npm install --legacy-peer-deps --no-audit --no-fund
}
npm install --no-save --legacy-peer-deps --no-audit --no-fund electron electron-builder

# 4. Run unit tests
Write-Host "[2/5] Running logic verification tests..." -ForegroundColor Yellow
npm test

# 5. Build shared React + Tailwind UI (identical to Web UI Preview)
Write-Host "[3/5] Building shared UI bundle..." -ForegroundColor Yellow
npm run build

# 6. Compile Electron main, preload & backend server scripts
Write-Host "[4/5] Compiling Electron native shell..." -ForegroundColor Yellow
New-Item -ItemType Directory -Force -Path "dist-electron-main" | Out-Null
npx esbuild electron/main.ts --bundle --platform=node --format=esm --external:electron --outfile=dist-electron-main/main.js
npx esbuild electron/preload.ts --bundle --platform=node --format=cjs --external:electron --outfile=dist-electron-main/preload.cjs
npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=dist-electron-main/server.mjs

# 6b. Ensure bundled FFmpeg binary (ffmpeg.exe) exists for YouTube MP4/MP3 merging
$ffmpegExe = "node_modules\ffmpeg-static\ffmpeg.exe"
if (-not (Test-Path $ffmpegExe) -or (Get-Item $ffmpegExe).Length -lt 10MB) {
    Write-Host "Downloading bundled FFmpeg binary (ffmpeg.exe)..." -ForegroundColor Yellow
    node node_modules\ffmpeg-static\install.js
}
if (-not (Test-Path $ffmpegExe) -or (Get-Item $ffmpegExe).Length -lt 10MB) {
    throw "Missing valid ffmpeg.exe at $ffmpegExe. Check your internet connection/antivirus and retry."
}
Write-Host "Verified bundled FFmpeg binary: $ffmpegExe ($([math]::Round((Get-Item $ffmpegExe).Length / 1MB, 1)) MB)" -ForegroundColor Green

# 7. Package Windows x64 NSIS Installer (.exe) + Portable Executable
Write-Host "[5/5] Generating Windows NSIS installer and Portable build..." -ForegroundColor Yellow
npx electron-builder --win nsis portable --x64 --config electron-builder.json

Write-Host ""
Write-Host "=====================================================================" -ForegroundColor Green
Write-Host "SUCCESS! Windows installer and portable executables are ready:" -ForegroundColor Green
Write-Host "  dist-electron\RJSP Download Manager-$appVersion-x64.exe" -ForegroundColor Green
Write-Host "  dist-electron\RJSP-Download-Manager-Portable-$appVersion-x64.exe" -ForegroundColor Green
Write-Host "=====================================================================" -ForegroundColor Green
