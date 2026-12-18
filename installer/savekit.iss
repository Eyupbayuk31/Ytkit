; SaveKit Windows Installer (Inno Setup 6)
; Kişisel kullanım: servis + izole motorlar + paketlenmemiş Chromium eklentisi.
; Kaldırıcı indirilen medya dosyaları hariç her şeyi temizler.

#define MyAppName "SaveKit"
#define MyAppVersion "0.1.0"
#define MyAppPublisher "SaveKit Local"
#define MyAppExeName "SaveKitService.exe"

[Setup]
AppId={{8D6B2A14-94C3-4C5E-A95B-5572F1E10A41}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\SaveKit\app
DefaultGroupName={#MyAppName}
PrivilegesRequired=lowest
OutputDir=output
OutputBaseFilename=SaveKit-Setup-{#MyAppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes

[Languages]
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"

[Tasks]
Name: "autostart"; Description: "Windows oturum açılışında arka planda (20sn gecikmeli) başlat"; GroupDescription: "Otomatik Başlatma:"
Name: "desktopicon"; Description: "Masaüstü kısayolu oluştur"; GroupDescription: "Kısayollar:"

[Files]
Source: "dist\SaveKitService\*"; DestDir: "{app}\service"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\extension\.output\chrome-mv3\*"; DestDir: "{app}\extension"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "first_run.html"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\SaveKit"; Filename: "{app}\service\{#MyAppExeName}"; Parameters: "--tray --open-panel"
Name: "{group}\SaveKit Kurulum Rehberi"; Filename: "{app}\first_run.html"
Name: "{group}\SaveKit Kaldır"; Filename: "{uninstallexe}"
Name: "{autodesktop}\SaveKit"; Filename: "{app}\service\{#MyAppExeName}"; Parameters: "--tray --open-panel"; Tasks: desktopicon

[Run]
Filename: "{app}\service\{#MyAppExeName}"; Parameters: "--tray --background"; Flags: nowait; Check: WizardSilent
Filename: "{app}\service\{#MyAppExeName}"; Parameters: "--tray --open-panel"; Flags: nowait postinstall skipifsilent; Description: "SaveKit uygulamasını başlat"
Filename: "{app}\first_run.html"; Flags: shellexec postinstall skipifsilent; Description: "Tarayıcı eklentisi yükleme ve eşleştirme rehberini aç"

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -NonInteractive -WindowStyle Hidden -Command ""$cfgPath = Join-Path $env:LOCALAPPDATA 'SaveKit\config.json'; if (Test-Path $cfgPath) {{ try {{ $c = Get-Content $cfgPath -Raw | ConvertFrom-Json; Invoke-RestMethod -Method Post -Uri ('http://127.0.0.1:' + $(if ($c.port) {{ $c.port } else {{ 48721 }) + '/api/service/shutdown') -Headers @{{'X-SaveKit-Token'=$c.token} -TimeoutSec 3 | Out-Null } catch {{} }; Start-Sleep -Seconds 2"""; Flags: runhidden; RunOnceId: "GracefulStopSaveKit"
Filename: "taskkill.exe"; Parameters: "/F /IM {#MyAppExeName}"; Flags: runhidden; RunOnceId: "KillSaveKit"
Filename: "schtasks.exe"; Parameters: "/Delete /TN SaveKitLocalService /F"; Flags: runhidden; RunOnceId: "DeleteSaveKitTask"
Filename: "reg.exe"; Parameters: "delete HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v SaveKit /f"; Flags: runhidden; RunOnceId: "DeleteSaveKitRunKey"
Filename: "reg.exe"; Parameters: "delete HKCU\Software\Classes\AppUserModelId\SaveKit.Downloader /f"; Flags: runhidden; RunOnceId: "DeleteSaveKitAumid"
Filename: "reg.exe"; Parameters: "delete HKCU\Software\Classes\savekit /f"; Flags: runhidden; RunOnceId: "DeleteSaveKitUriScheme"

[UninstallDelete]
; Uygulama, motorlar, loglar ve geçici dosyalar temizlenir.
; Kullanıcı indirmeleri (%USERPROFILE%\Downloads\SaveKit) ASLA silinmez.
Type: filesandordirs; Name: "{localappdata}\SaveKit\engines"
Type: filesandordirs; Name: "{localappdata}\SaveKit\logs"
Type: filesandordirs; Name: "{localappdata}\SaveKit\tmp"
Type: filesandordirs; Name: "{localappdata}\SaveKit\backups"
Type: filesandordirs; Name: "{localappdata}\SaveKit\panel-window"
Type: files; Name: "{localappdata}\SaveKit\savekit.db*"
Type: files; Name: "{localappdata}\SaveKit\config.json"
Type: files; Name: "{localappdata}\SaveKit\updater_state.json"
Type: files; Name: "{localappdata}\SaveKit\install_prefs.json"
Type: dirifempty; Name: "{localappdata}\SaveKit"

[Code]
procedure GracefulShutdownExisting();
var
  ResultCode: Integer;
  PsCmd: String;
begin
  PsCmd := '-NoProfile -NonInteractive -WindowStyle Hidden -Command "' +
    '$cfgPath = Join-Path $env:LOCALAPPDATA ''SaveKit\config.json''; ' +
    'if (Test-Path $cfgPath) { try { $c = Get-Content $cfgPath -Raw | ConvertFrom-Json; ' +
    '$port = if ($c.port) { $c.port } else { 48721 }; ' +
    'Invoke-RestMethod -Method Post -Uri (''http://127.0.0.1:'' + $port + ''/api/service/shutdown'') -Headers @{''X-SaveKit-Token''=$c.token} -TimeoutSec 3 | Out-Null } catch {} }; ' +
    '$end = (Get-Date).AddSeconds(10); while ((Get-Date) -lt $end) { if (-not (Get-Process -Name SaveKitService -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 300 }"';
  Exec('powershell.exe', PsCmd, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM {#MyAppExeName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  GracefulShutdownExisting();
  Result := '';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  DataDir, PrefsPath: String;
begin
  if CurStep = ssPostInstall then
  begin
    if not FileExists(ExpandConstant('{localappdata}\SaveKit\config.json')) and
       not FileExists(ExpandConstant('{localappdata}\SaveKit\savekit.db')) and
       not WizardIsTaskSelected('autostart') then
    begin
      DataDir := ExpandConstant('{localappdata}\SaveKit');
      ForceDirectories(DataDir);
      PrefsPath := DataDir + '\install_prefs.json';
      SaveStringToFile(PrefsPath, '{"autoStart": false}', False);
    end;
  end;
end;
