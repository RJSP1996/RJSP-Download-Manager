# RJSP Download Manager — Windows Desktop Build & Architecture Guide

**Application**: RJSP Download Manager  
**Author**: RJSP (Rodney Jan S. Parian)  
**Version**: 1.13.0  

---

## 1. Architecture Overview

RJSP Download Manager uses **one shared React + Tailwind UI codebase** rendered identically in two environments:

1. **Web UI Preview** (`server.ts` + `dist/`): Express + Vite middleware running the SQLite database (`node:sqlite` WAL mode), multi-connection HTTP/HTTPS parallel download engine, bandwidth scheduler, and BEncode `.torrent` / Magnet link client.
2. **Native Windows Desktop Application** (`electron/main.ts` + `electron/preload.ts`): Frameless native Windows `BrowserWindow` with custom charcoal title bar, tray integration, single-instance lock, `magnet://` protocol registration, multi-monitor window bounds recovery, native file dialogs, and NSIS installer generation via `electron-builder`.

---

## 2. Instant One-Click Windows Build

The standalone Windows Build Kit is packaged as a `.zip` file (`rjsp-download-manager-v1.13.0-windows-buildkit.zip`) and can be downloaded directly from the application header, dashboard, or settings page.

### Steps to build on Windows 10/11:

1. **Download & Extract**:
   Extract `rjsp-download-manager-v1.13.0-windows-buildkit.zip` to a folder on your Windows PC (e.g. `C:\RJSP-Download-Manager`).

2. **One-Click Build**:
   Double-click `build.bat` in the extracted folder.
   
   *Alternatively, in PowerShell:*
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
   ```

3. **Output**:
   The automated script compiles the production UI, bundles Electron, and packages:
   - `dist-electron\RJSP Download Manager-1.13.0-x64.exe` (NSIS setup installer with Start Menu & Desktop shortcuts)
   - `dist-electron\RJSP-Download-Manager-Portable-1.13.0-x64.exe` (Standalone portable executable)

---

## 3. Master Icons & Assets

All multi-resolution icons are included in `build/icons/`:
- `build/icons/icon.ico` (Windows multi-resolution ICO: 16x16, 24x24, 32x32, 48x48, 64x64, 128x128, 256x256)
- High-res transparent PNGs: `icon-16.png`, `icon-24.png`, `icon-32.png`, `icon-48.png`, `icon-64.png`, `icon-128.png`, `icon-256.png`, `icon-512.png`

---

## 4. Browser Extension Companion

The companion Manifest V3 browser extension and native messaging host are included in:
- `browser-extension/` (Chrome, Microsoft Edge, Brave, Opera)
- `electron/native-host/`

Load `browser-extension/` unpacked in `chrome://extensions` with Developer Mode enabled to intercept browser downloads directly into RJSP Download Manager.
