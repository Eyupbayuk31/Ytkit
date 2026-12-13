; SaveKit Windows Installer (Inno Setup 6)
; Kişisel kullanım: servis + izole motorlar + paketlenmemiş Chromium eklentisi + Görev Zamanlayıcı.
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
Name: "autostart"; Description: "Windows oturum açılışında arka planda (30sn gecikmeli) başlat"; GroupDescription: "Otomatik Başlatma:"

[Files]
Source: "dist\SaveKitService\*"; DestDir: "{app}\service"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\extension\.output\chrome-mv3\*"; DestDir: "{app}\extension"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "first_run.html"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\SaveKit Servisi Başlat"; Filename: "{app}\service\{#MyAppExeName}"; Parameters: "--tray"
Name: "{group}\SaveKit Kurulum Rehberi"; Filename: "{app}\first_run.html"
Name: "{group}\SaveKit Kaldır"; Filename: "{uninstallexe}"

[Run]
Filename: "schtasks.exe"; Parameters: "/Create /TN SaveKitLocalService /SC ONLOGON /DELAY 0000:30 /TR ""\""{app}\service\{#MyAppExeName}\"" --tray"" /RL LIMITED /F"; Flags: runhidden; Tasks: autostart
Filename: "{app}\service\{#MyAppExeName}"; Parameters: "--tray"; Flags: nowait postinstall skipifsilent; Description: "SaveKit yerel servisini başlat"
Filename: "{app}\first_run.html"; Flags: shellexec postinstall skipifsilent; Description: "Tarayıcı eklentisi yükleme ve eşleştirme rehberini aç"

[UninstallRun]
Filename: "taskkill.exe"; Parameters: "/F /IM {#MyAppExeName}"; Flags: runhidden; RunOnceId: "KillSaveKit"
Filename: "schtasks.exe"; Parameters: "/Delete /TN SaveKitLocalService /F"; Flags: runhidden; RunOnceId: "DeleteSaveKitTask"

[UninstallDelete]
; Uygulama, motorlar, loglar ve geçici dosyalar temizlenir.
; Kullanıcı indirmeleri (%USERPROFILE%\Downloads\SaveKit) ASLA silinmez.
Type: filesandordirs; Name: "{localappdata}\SaveKit\engines"
Type: filesandordirs; Name: "{localappdata}\SaveKit\logs"
Type: filesandordirs; Name: "{localappdata}\SaveKit\tmp"
Type: filesandordirs; Name: "{localappdata}\SaveKit\backups"
Type: files; Name: "{localappdata}\SaveKit\savekit.db*"
Type: files; Name: "{localappdata}\SaveKit\config.json"
Type: files; Name: "{localappdata}\SaveKit\updater_state.json"
Type: dirifempty; Name: "{localappdata}\SaveKit"
