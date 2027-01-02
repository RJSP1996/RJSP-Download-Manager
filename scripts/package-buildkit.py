#!/usr/bin/env python3
"""
RJSP Download Manager - Build Kit Packager
Author: RJSP (Rodney Jan S. Parian)

Dynamically reads the program version from package.json and packages all
source code, production assets, Windows build scripts, Electron configs,
and runtime files into a clean standalone .zip archive in public/.
"""

import glob
import hashlib
import json
import os
import time
import zipfile

WORKSPACE_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_DIR = os.path.join(WORKSPACE_ROOT, "public")
PACKAGE_JSON_PATH = os.path.join(WORKSPACE_ROOT, "package.json")


def read_app_version():
    try:
        with open(PACKAGE_JSON_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            ver = str(data.get("version", "")).strip()
            if ver:
                return ver
    except Exception:
        pass
    return "1.22.0"


APP_VERSION = read_app_version()
ZIP_NAME = f"rjsp-download-manager-v{APP_VERSION}-windows-buildkit.zip"
META_NAME = "rjsp-download-manager-windows-buildkit.json"
OUTPUT_ZIP_PATH = os.path.join(OUTPUT_DIR, ZIP_NAME)
OUTPUT_META_PATH = os.path.join(OUTPUT_DIR, META_NAME)

INCLUDED_TOP_FILES = [
    "build.bat",
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
    "electron-builder.json",
    "BUILD_WINDOWS.md",
    "index.html",
    "server.ts",
    ".env.example",
]

INCLUDED_DIRECTORIES = [
    "src",
    "server",
    "build",
    "public",
    "electron",
    "browser-extension",
    "scripts",
    "dist",
]

EXCLUDED_DIRS = {
    "node_modules",
    ".git",
    ".tmp",
    "dist-electron",
    "dist-electron-main",
    ".aistudio",
    "aistudio",
    "data",
    "__pycache__",
}

EXCLUDED_EXTS = {
    ".zip",
    ".rar",
    ".tar",
    ".gz",
}


def format_bytes(size):
    for unit in ["B", "KB", "MB", "GB"]:
        if size < 1024.0:
            return f"{size:.1f} {unit}"
        size /= 1024.0
    return f"{size:.1f} TB"


def compute_sha256(filepath):
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()


def cleanup_old_buildkits():
    patterns = [
        os.path.join(OUTPUT_DIR, "rjsp-download-manager-*-windows-buildkit.zip"),
        os.path.join(OUTPUT_DIR, "rjsp-download-manager-*-windows-buildkit.json"),
    ]
    for pattern in patterns:
        for old_path in glob.glob(pattern):
            try:
                os.remove(old_path)
            except Exception:
                pass


def package():
    icon_ico = os.path.join(WORKSPACE_ROOT, "build", "icons", "icon.ico")
    if not os.path.isfile(icon_ico):
        fallback_ico = os.path.join(OUTPUT_DIR, "favicon.ico")
        if os.path.isfile(fallback_ico):
            import shutil
            os.makedirs(os.path.dirname(icon_ico), exist_ok=True)
            shutil.copy2(fallback_ico, icon_ico)
        else:
            raise FileNotFoundError(f"Missing required Windows icon asset: {icon_ico}")

    os.makedirs(OUTPUT_DIR, exist_ok=True)
    cleanup_old_buildkits()

    print(f"Creating Windows Build Kit v{APP_VERSION}: {ZIP_NAME}...")
    file_count = 0
    total_uncompressed_bytes = 0

    with zipfile.ZipFile(OUTPUT_ZIP_PATH, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        # 1. Add top-level individual files
        for filename in INCLUDED_TOP_FILES:
            full_path = os.path.join(WORKSPACE_ROOT, filename)
            if os.path.isfile(full_path):
                zf.write(full_path, filename)
                size = os.path.getsize(full_path)
                total_uncompressed_bytes += size
                file_count += 1

        # 2. Add included directories
        for directory in INCLUDED_DIRECTORIES:
            dir_full_path = os.path.join(WORKSPACE_ROOT, directory)
            if not os.path.isdir(dir_full_path):
                continue

            for root, dirs, files in os.walk(dir_full_path):
                dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS and not d.startswith(".")]

                for f in files:
                    ext = os.path.splitext(f)[1].lower()
                    if ext in EXCLUDED_EXTS:
                        continue
                    if f.startswith("."):
                        continue
                    if f.endswith("-windows-buildkit.json"):
                        continue

                    full_path = os.path.join(root, f)
                    rel_path = os.path.relpath(full_path, WORKSPACE_ROOT)

                    zf.write(full_path, rel_path)
                    size = os.path.getsize(full_path)
                    total_uncompressed_bytes += size
                    file_count += 1

    zip_size = os.path.getsize(OUTPUT_ZIP_PATH)
    sha256_hash = compute_sha256(OUTPUT_ZIP_PATH)

    metadata = {
        "appName": "RJSP Download Manager",
        "author": "RJSP (Rodney Jan S. Parian)",
        "version": APP_VERSION,
        "fileName": ZIP_NAME,
        "fileSizeBytes": zip_size,
        "fileSizeFormatted": format_bytes(zip_size),
        "uncompressedSizeBytes": total_uncompressed_bytes,
        "uncompressedSizeFormatted": format_bytes(total_uncompressed_bytes),
        "fileCount": file_count,
        "sha256": sha256_hash,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "downloadUrl": "/api/buildkit/download",
        "staticUrl": f"/{ZIP_NAME}",
        "instructions": [
            "Extract the .zip file on any Windows 10/11 (64-bit) computer.",
            "Double-click build.bat to install required build tools and compile the native Windows application.",
            f"Your installer will be ready in dist-electron\\RJSP Download Manager-{APP_VERSION}-x64.exe.",
        ],
    }

    with open(OUTPUT_META_PATH, "w", encoding="utf-8") as mf:
        json.dump(metadata, mf, indent=2)

    print("Build Kit packaged successfully!")
    print(f"  Version: v{APP_VERSION}")
    print(f"  Files: {file_count}")
    print(f"  Archive Size: {format_bytes(zip_size)}")
    print(f"  SHA-256: {sha256_hash}")
    print(f"  Destination: {OUTPUT_ZIP_PATH}")
    print(f"  Metadata: {OUTPUT_META_PATH}")


if __name__ == "__main__":
    package()
