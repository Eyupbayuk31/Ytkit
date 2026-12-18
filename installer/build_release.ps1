# SaveKit Release Build Script (Extension + Dashboard + PyInstaller + Inno Setup)
$ErrorActionPreference = "Stop"

function Set-SaveKitReleaseSignature([string]$Path) {
    if (-not $env:SAVEKIT_SIGNING_THUMBPRINT) { return }
    $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$env:SAVEKIT_SIGNING_THUMBPRINT"
    $result = Set-AuthenticodeSignature -LiteralPath $Path -Certificate $cert -HashAlgorithm SHA256
    if ($result.Status -ne 'Valid') { throw "Invalid release signature on $Path" }
}

$Root = Split-Path -Parent $PSScriptRoot
Write-Host "[1/4] Building Chromium MV3 extension..."
Push-Location "$Root\extension"
npm.cmd run build
Pop-Location

Write-Host "[2/4] Building React + Motion dashboard..."
Push-Location "$Root\dashboard"
npm.cmd run build
Pop-Location

Write-Host "[3/4] Packaging SaveKitService.exe via PyInstaller..."
Push-Location "$Root\installer"
$py = "$Root\service\.venv\Scripts\python.exe"
$pip = "$Root\service\.venv\Scripts\pip.exe"
& $py -c "import PyInstaller" 2>$null
if ($LASTEXITCODE -ne 0) {
    & $pip install pyinstaller
}
& $py -m PyInstaller --noconfirm --clean "$PSScriptRoot\savekit_service.spec"
if ($LASTEXITCODE) { throw "PyInstaller failed" }
Set-SaveKitReleaseSignature "$PSScriptRoot\dist\SaveKitService\SaveKitService.exe"
Pop-Location

Write-Host "[4/4] Compiling Inno Setup installer (if ISCC.exe is available)..."
$iscc = Get-Command ISCC.exe -ErrorAction SilentlyContinue
if (-not $iscc) {
    $defaultIscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
    if (Test-Path $defaultIscc) { $iscc = $defaultIscc }
}
if ($iscc) {
    & $iscc "$PSScriptRoot\savekit.iss"
    if ($LASTEXITCODE) { throw "Inno Setup failed" }
    $version = (Select-String -Path "$PSScriptRoot\savekit.iss" -Pattern '^#define MyAppVersion "(.+)"').Matches[0].Groups[1].Value
    Set-SaveKitReleaseSignature "$PSScriptRoot\output\SaveKit-Setup-$version.exe"
    Write-Host "Installer created in $PSScriptRoot\output"
} else {
    Write-Host "Inno Setup (ISCC.exe) bulunamadi; PyInstaller ciktilari installer\dist\SaveKitService icinde hazir."
}
