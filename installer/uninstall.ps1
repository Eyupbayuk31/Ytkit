# SaveKit Clean Uninstaller (preserves Downloads\SaveKit)
param(
    [switch]$Force
)
$ErrorActionPreference = "Continue"

Write-Host "SaveKit kaldiriliyor (indirilen medya dosyalari korunur)..."

# 1. Stop running service processes
Get-Process -Name "SaveKitService" -ErrorAction SilentlyContinue | Stop-Process -Force

# 2. Remove Task Scheduler autostart entry
schtasks.exe /Delete /TN "SaveKitLocalService" /F 2>$null | Out-Null

# 3. Remove application data, engines, logs, and config (NEVER touches Downloads\SaveKit)
$dataRoot = Join-Path $env:LOCALAPPDATA "SaveKit"
if (Test-Path $dataRoot) {
    if ($Force) {
        Remove-Item -Path $dataRoot -Recurse -Force
        Write-Host "Temizlendi: $dataRoot"
    } else {
        Write-Host "Onay olmadan veri dizini silinmedi. Silmek icin -Force parametresi ile calistirin: $dataRoot"
    }
}

Write-Host "Tamamlandi. Indirilen dosyalariniz ($env:USERPROFILE\Downloads\SaveKit) korundu."
