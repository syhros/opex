<#
  Downloads the programs the Windows installer bundles into apps\desktop\vendor\, each pinned to
  one release and checked against its SHA-256:
    node\node.exe          Node.js (runs the opex server)            MIT
    ffmpeg\ffmpeg.exe ...  jellyfin-ffmpeg (tonemap_cuda, tonemapx)  GPL-3.0-or-later
    mpv\mpv.exe ...        mpv for the opex Player                   GPL-2.0-or-later
  Licence texts and source links go to vendor\licenses\.

  Usage:  pnpm --filter @opex/desktop fetch-vendor
  Bump a version: change its entry below (URL and SHA-256 together).
#>
$ErrorActionPreference = 'Stop'
# Started from PowerShell 7 (as on CI runners), Windows PowerShell inherits 7's module path and
# can't load its own built-in modules (Get-FileHash, Expand-Archive). Use its own path.
if ($PSVersionTable.PSEdition -eq 'Desktop') {
  $env:PSModulePath = @(
    (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'),
    [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')
  ) -join ';'
}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$vendor = Join-Path $PSScriptRoot '..\vendor'
$pins = @(
  @{ name = 'node'; file = 'node-v22.23.5-win-x64.zip'
     url = 'https://nodejs.org/dist/v22.23.5/node-v22.23.5-win-x64.zip'
     sha256 = '4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3'
     source = 'https://github.com/nodejs/node/tree/v22.23.5'; licence = 'MIT (plus the licences of its bundled dependencies)' },
  @{ name = 'ffmpeg'; file = 'jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip'
     url = 'https://github.com/jellyfin/jellyfin-ffmpeg/releases/download/v8.1.3-2/jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip'
     sha256 = 'b65dd5011a80b5abec08bd559489cf188217238c8e38b5bf553504c974f5694d'
     source = 'https://github.com/jellyfin/jellyfin-ffmpeg/tree/v8.1.3-2'; licence = 'GPL-3.0-or-later' },
  @{ name = 'mpv'; file = 'mpv-x86_64-20261111-git-bcde6b93cc.7z'
     url = 'https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261111/mpv-x86_64-20261111-git-bcde6b93cc.7z'
     sha256 = 'f259b5fd4b5c395617c948a4fadcdf55bba1c5282fb7c13e88626b3f71072baf'
     source = 'https://github.com/mpv-player/mpv (build: https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/20261111)'; licence = 'GPL-2.0-or-later' }
)

function Expand-Any([string]$archive, [string]$out) {
  New-Item -ItemType Directory -Force $out | Out-Null
  if ($archive.EndsWith('.zip')) { Expand-Archive -LiteralPath $archive -DestinationPath $out -Force; return }
  # Windows 10/11 tar (libarchive) reads .7z; fall back to 7-Zip.
  & tar.exe -xf $archive -C $out 2>$null
  if ($LASTEXITCODE -ne 0) {
    $7z = @("$env:ProgramFiles\7-Zip\7z.exe", "${env:ProgramFiles(x86)}\7-Zip\7z.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $7z) { throw "Could not unpack $archive (needs Windows tar with 7z support, or 7-Zip)." }
    & $7z x -y "-o$out" $archive | Out-Null
  }
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('opex-vendor-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $tmp | Out-Null
$licDir = Join-Path $vendor 'licenses'
New-Item -ItemType Directory -Force $licDir | Out-Null
$readme = @('Programs bundled with opex for Windows. opex runs them as separate programs.', '')
try {
  foreach ($p in $pins) {
    $archive = Join-Path $tmp $p.file
    Write-Output "Downloading $($p.file)"
    Invoke-WebRequest -UseBasicParsing -Headers @{ 'User-Agent' = 'opex-fetch-vendor' } $p.url -OutFile $archive
    $hash = (Get-FileHash -Algorithm SHA256 $archive).Hash.ToLower()
    if ($hash -ne $p.sha256) { throw "$($p.file): SHA-256 $hash does not match the pinned $($p.sha256)" }

    $x = Join-Path $tmp ($p.name + '-x')
    Expand-Any $archive $x
    $dest = Join-Path $vendor $p.name
    if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
    New-Item -ItemType Directory -Force $dest | Out-Null
    switch ($p.name) {
      'node' {
        $exe = Get-ChildItem $x -Recurse -Filter node.exe | Select-Object -First 1
        Copy-Item $exe.FullName $dest
        $lic = Get-ChildItem $exe.DirectoryName -Filter LICENSE | Select-Object -First 1
      }
      default {
        $exeName = if ($p.name -eq 'ffmpeg') { 'ffmpeg.exe' } else { 'mpv.exe' }
        $exe = Get-ChildItem $x -Recurse -Filter $exeName | Select-Object -First 1
        if (-not $exe) { throw "$exeName not found in $($p.file)" }
        Copy-Item (Join-Path $exe.DirectoryName '*') $dest -Recurse -Force
        $lic = Get-ChildItem $x -Recurse -Include 'LICENSE*', 'COPYING*' | Select-Object -First 1
      }
    }
    if ($lic) { Copy-Item $lic.FullName (Join-Path $licDir ("$($p.name)-" + $lic.Name)) }
    $readme += "$($p.name): $($p.file)", "  licence: $($p.licence)", "  source:  $($p.source)", "  sha256:  $($p.sha256)", ''
  }
  $readme += 'Full licence texts: https://www.gnu.org/licenses/gpl-3.0.txt, https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt'
  Set-Content -Encoding utf8 (Join-Path $licDir 'README.txt') $readme
  & (Join-Path $vendor 'ffmpeg\ffmpeg.exe') -hide_banner -version | Select-Object -First 1
  & (Join-Path $vendor 'mpv\mpv.exe') --version | Select-Object -First 1
  & (Join-Path $vendor 'node\node.exe') --version
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
