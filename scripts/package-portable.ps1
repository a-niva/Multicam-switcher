# Builds the portable Windows folder of Multicam Switcher (no installer, nothing to install).
#
#   npm run package                      -> Desktop\MulticamSwitcher-portable\ + .zip next to it
#   scripts\package-portable.ps1 -OutDir D:\share\MulticamSwitcher
#
# Bundles: the Electron app, ffmpeg/ffprobe (copied from -FfmpegDir, GPL build + its LICENSE),
# embeddable Python 3.13 (downloaded from python.org, Authenticode-checked) for the Resolve bridge.
param(
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'MulticamSwitcher-portable'),
  [string]$FfmpegDir = 'C:\ffmpeg',
  [string]$PythonVersion = '3.13.2'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$vendor = Join-Path $root 'vendor'

# 1. ffmpeg / ffprobe + license
$ff = Join-Path $vendor 'ffmpeg'
New-Item -ItemType Directory -Force $ff | Out-Null
foreach ($f in 'bin\ffmpeg.exe', 'bin\ffprobe.exe', 'LICENSE', 'README.txt') {
  $src = Join-Path $FfmpegDir $f
  if (-not (Test-Path $src)) { throw "Introuvable : $src (passer -FfmpegDir)" }
  Copy-Item $src $ff -Force
}

# 2. Embeddable Python (stdlib only; multicam_build.py adds Resolve's Modules folder to sys.path itself)
$py = Join-Path $vendor 'python'
if (-not (Test-Path (Join-Path $py 'python.exe'))) {
  $zip = Join-Path $vendor "python-$PythonVersion-embed-amd64.zip"
  if (-not (Test-Path $zip)) {
    Invoke-WebRequest "https://www.python.org/ftp/python/$PythonVersion/python-$PythonVersion-embed-amd64.zip" -OutFile $zip
  }
  New-Item -ItemType Directory -Force $py | Out-Null
  Expand-Archive $zip -DestinationPath $py -Force
}
$sig = Get-AuthenticodeSignature (Join-Path $py 'python.exe')
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Python Software Foundation') {
  throw "Signature de python.exe invalide ($($sig.Status)) : supprimer vendor\python et relancer"
}

# 3. App build + Electron folder
npm run build
if ($LASTEXITCODE) { throw 'npm run build a échoué' }
npx electron-builder --win --x64
if ($LASTEXITCODE) { throw 'electron-builder a échoué' }
$unpacked = Join-Path $root 'release\win-unpacked'

# 4. Final folder + zip (only ever deletes its own previous output)
if (Test-Path $OutDir) {
  if (-not (Test-Path (Join-Path $OutDir 'Multicam Switcher.exe'))) { throw "$OutDir existe et n'est pas un ancien export : choisir un autre -OutDir" }
  Remove-Item -Recurse -Force $OutDir
}
Copy-Item $unpacked $OutDir -Recurse
Copy-Item (Join-Path $root 'packaging\LISEZMOI.txt') $OutDir
Copy-Item (Join-Path $root 'LICENSE') (Join-Path $OutDir 'LICENSE.txt')
$zipOut = "$OutDir.zip"
if (Test-Path $zipOut) { Remove-Item -Force $zipOut }
tar.exe -a -c -f $zipOut -C (Split-Path -Parent $OutDir) (Split-Path -Leaf $OutDir)
if ($LASTEXITCODE) { throw 'création du zip impossible' }

$size = (Get-ChildItem $OutDir -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
'Dossier : {0} ({1:N0} Mo)' -f $OutDir, $size
'Zip     : {0} ({1:N0} Mo)' -f $zipOut, ((Get-Item $zipOut).Length / 1MB)
