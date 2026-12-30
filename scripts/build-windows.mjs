#!/usr/bin/env node
/**
 * RJSP Download Manager - Cross-platform Windows Build Kit verification driver.
 * Author: RJSP (Rodney Jan S. Parian)
 * Version: 1.18.0
 * 
 * Steps:
 *  1. Verify required master icons exist (build/icons/icon.ico + 16..512 PNGs).
 *  2. Run shared logic unit tests.
 *  3. Compile production web UI bundle (dist/) shared 1:1 with the Windows desktop app.
 *  4. Package complete zip build kit for standalone Windows extraction & build.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
const appVersion = pkg.version || '1.18.0';

const requiredIcons = [
  'build/icons/icon.ico',
  'build/icons/icon-16.png',
  'build/icons/icon-24.png',
  'build/icons/icon-32.png',
  'build/icons/icon-48.png',
  'build/icons/icon-64.png',
  'build/icons/icon-128.png',
  'build/icons/icon-256.png',
  'build/icons/icon-512.png',
];

for (const rel of requiredIcons) {
  if (!fs.existsSync(path.resolve(rel))) {
    console.error(`Missing required icon asset: ${rel}`);
    process.exit(1);
  }
}

console.log('1/4 Running unit tests…');
execSync('npm test', { stdio: 'inherit' });

console.log('2/4 Building shared production UI bundle (dist/)…');
execSync('npm run build', { stdio: 'inherit' });

console.log('3/4 Packaging Windows Build Kit (.zip)…');
execSync('python3 scripts/package-buildkit.py', { stdio: 'inherit' });

console.log('4/4 Build Kit staged successfully.');
console.log('To generate the Windows NSIS installer (.exe) and Portable executable on Windows 10/11:');
console.log(`  1. Download and extract rjsp-download-manager-v${appVersion}-windows-buildkit.zip`);
console.log('  2. Double-click build.bat or run:');
console.log('     powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1');
