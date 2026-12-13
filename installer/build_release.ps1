# SaveKit Release Build Script (Extension + Dashboard + PyInstaller + Inno Setup)
$ErrorActionPreference = "Stop"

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
Pop-Location

Write-Host "[4/4] Compiling Inno Setup installer (if ISCC.exe is available)..."
$iscc = Get-Command ISCC.exe -ErrorAction SilentlyContinue
if (-not $iscc) {
    $defaultIscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
    if (Test-Path $defaultIscc) { $iscc = $defaultIscc }
}
if ($iscc) {
    & $iscc "$PSScriptRoot\savekit.iss"
    Write-Host "Installer created in $PSScriptRoot\output"
} else {
    Write-Host "Inno Setup (ISCC.exe) bulunamadi; PyInstaller ciktilari installer\dist\SaveKitService icinde hazir."
}
