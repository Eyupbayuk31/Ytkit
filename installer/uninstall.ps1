# SaveKit Clean Uninstaller (preserves Downloads\SaveKit)
param(
    [switch]$Force
)
$ErrorActionPreference = "Continue"

Write-Host "SaveKit kaldiriliyor (indirilen medya dosyalari korunur)..."

# 1. Request graceful shutdown first, then stop remaining processes
$cfgPath = Join-Path $env:LOCALAPPDATA "SaveKit\config.json"
if (Test-Path $cfgPath) {
    try {
        $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
        $port = if ($cfg.port) { $cfg.port } else { 48721 }
        Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/api/service/shutdown" -Headers @{ "X-SaveKit-Token" = $cfg.token } -TimeoutSec 3 | Out-Null
        Start-Sleep -Seconds 2
    } catch {}
}
Get-Process -Name "SaveKitService" -ErrorAction SilentlyContinue | Stop-Process -Force

# 2. Remove autostart entries (HKCU Run key + legacy Task Scheduler) and Toast AppUserModelId
reg.exe delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "SaveKit" /f 2>$null | Out-Null
reg.exe delete "HKCU\Software\Classes\AppUserModelId\SaveKit.Downloader" /f 2>$null | Out-Null
reg.exe delete "HKCU\Software\Classes\savekit" /f 2>$null | Out-Null
schtasks.exe /Delete /TN "SaveKitLocalService" /F 2>$null | Out-Null

# 3. Remove application data, engines/runtime, panel-window profile, logs, and config (NEVER touches Downloads\SaveKit)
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
