<#
  opex as a desktop app on Windows: Start menu + desktop shortcuts that open opex in its own
  app window (Chrome or Edge "--app" mode: no tabs or address bar, its own taskbar icon).

  Usage:   powershell -ExecutionPolicy Bypass -File tools\windows\install-desktop-app.ps1 [-Url http://localhost:6739]
  Remove:  powershell -ExecutionPolicy Bypass -File tools\windows\install-desktop-app.ps1 -Uninstall

  On this PC the local address is fastest; other PCs on your tailnet can use the Tailscale
  HTTPS address instead (-Url https://<machine>.<tailnet>.ts.net).
#>
param(
  [string]$Url = 'http://localhost:6739',
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$name = 'opex'
$appDir = Join-Path $env:LOCALAPPDATA 'opex-desktop'
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) "$name.lnk"
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) "$name.lnk"

if ($Uninstall) {
  Remove-Item $startMenu, $desktop -ErrorAction SilentlyContinue
  Remove-Item $appDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Output 'Removed the opex shortcuts.'
  return
}

$browser = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $browser) { throw 'Chrome or Edge is needed for the opex app window.' }

# Icon: the web app's 512px icon, as a 256px PNG inside an .ico (Windows shortcuts need .ico).
New-Item -ItemType Directory -Force $appDir | Out-Null
$png = Join-Path $PSScriptRoot '..\..\apps\web\public\icon-512.png'
$ico = Join-Path $appDir 'opex.ico'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile((Resolve-Path $png))
$bmp = New-Object System.Drawing.Bitmap 256, 256
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.DrawImage($src, 0, 0, 256, 256)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose(); $src.Dispose()
$bytes = $ms.ToArray()
$fs = [System.IO.File]::Create($ico)
$w = New-Object System.IO.BinaryWriter $fs
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]1)          # ICONDIR: reserved, type=icon, count=1
$w.Write([Byte]0); $w.Write([Byte]0); $w.Write([Byte]0); $w.Write([Byte]0) # 256x256 (0 = 256), no palette
$w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]$bytes.Length); $w.Write([UInt32]22)
$w.Write($bytes)
$w.Close()

$shell = New-Object -ComObject WScript.Shell
foreach ($lnk in @($startMenu, $desktop)) {
  $s = $shell.CreateShortcut($lnk)
  $s.TargetPath = $browser
  $s.Arguments = "--app=$Url"
  $s.IconLocation = $ico
  $s.Description = 'opex: your films and TV'
  $s.Save()
}
Write-Output "Created 'opex' in the Start menu and on the desktop ($Url, via $(Split-Path $browser -Leaf))."
