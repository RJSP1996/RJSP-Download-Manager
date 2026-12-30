param(
    [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$HostName = "com.vektor.downloadmanager"
$HostDir = Join-Path $env:APPDATA "RJSP-Download-Manager\native-host"
New-Item -ItemType Directory -Force -Path $HostDir | Out-Null

$SrcScript = Join-Path $ProjectRoot "electron\native-host\vektor-host.cjs"
$DstScript = Join-Path $HostDir "vektor-host.cjs"
Copy-Item -Path $SrcScript -Destination $DstScript -Force

$NodePath = (Get-Command node -ErrorAction Stop).Source
$CmdPath = Join-Path $HostDir "vektor-host.cmd"
$CmdContent = "@echo off`r`n`"$NodePath`" `"$DstScript`" %*`r`n"
[System.IO.File]::WriteAllText($CmdPath, $CmdContent, [System.Text.Encoding]::ASCII)

$AllowedOrigins = @()
if ($ExtensionId -and $ExtensionId.Trim().Length -eq 32) {
    $AllowedOrigins += "chrome-extension://$($ExtensionId.Trim())/"
} else {
    $AllowedOrigins += "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"
}

$ChromeManifest = @{
    name = $HostName
    description = "RJSP Download Manager Native Messaging Host"
    path = $CmdPath
    type = "stdio"
    allowed_origins = $AllowedOrigins
} | ConvertTo-Json -Depth 4

$FirefoxManifest = @{
    name = $HostName
    description = "RJSP Download Manager Native Messaging Host"
    path = $CmdPath
    type = "stdio"
    allowed_extensions = @("rjsp-download-manager@rjsp.local")
} | ConvertTo-Json -Depth 4

$ChromeManifestPath = Join-Path $HostDir "$HostName.chrome.json"
$FirefoxManifestPath = Join-Path $HostDir "$HostName.firefox.json"
[System.IO.File]::WriteAllText($ChromeManifestPath, $ChromeManifest, [System.Text.Encoding]::UTF8)
[System.IO.File]::WriteAllText($FirefoxManifestPath, $FirefoxManifest, [System.Text.Encoding]::UTF8)

$ChromiumKeys = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
)

foreach ($RegKey in $ChromiumKeys) {
    New-Item -Path $RegKey -Force | Out-Null
    Set-ItemProperty -Path $RegKey -Name "(Default)" -Value $ChromeManifestPath
}

$FirefoxKey = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
New-Item -Path $FirefoxKey -Force | Out-Null
Set-ItemProperty -Path $FirefoxKey -Name "(Default)" -Value $FirefoxManifestPath

# Register Windows magnet: protocol association in HKCU
$MagnetKey = "HKCU:\Software\Classes\magnet"
New-Item -Path $MagnetKey -Force | Out-Null
Set-ItemProperty -Path $MagnetKey -Name "(Default)" -Value "URL:BitTorrent Magnet Link"
Set-ItemProperty -Path $MagnetKey -Name "URL Protocol" -Value ""

$ExeCandidates = @(
    (Join-Path $ProjectRoot "dist-electron\win-unpacked\RJSP Download Manager.exe"),
    (Join-Path $ProjectRoot "dist-electron\RJSP Download Manager.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\RJSP-Download-Manager\RJSP Download Manager.exe")
)
$FoundExe = $ExeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($FoundExe) {
    $CommandKey = "HKCU:\Software\Classes\magnet\shell\open\command"
    New-Item -Path $CommandKey -Force | Out-Null
    Set-ItemProperty -Path $CommandKey -Name "(Default)" -Value "`"$FoundExe`" `"%1`""
    Write-Host "Registered Windows 'magnet:' protocol handler to: $FoundExe" -ForegroundColor Green
}

Write-Host "Registered Native Messaging Host and Magnet Protocol for Chrome, Edge, Brave, and Firefox." -ForegroundColor Green
Write-Host "Host Path: $CmdPath" -ForegroundColor Cyan
if (-not $ExtensionId) {
    Write-Host "Tip: Pass -ExtensionId <32-char-id> from chrome://extensions to authorize your unpacked Chrome/Edge extension." -ForegroundColor Yellow
}

