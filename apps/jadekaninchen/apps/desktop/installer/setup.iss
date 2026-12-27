; Jadekaninchen Windows Installer (Inno Setup 6)
; Built via: node apps/jadekaninchen/apps/desktop/scripts/build-installer.mjs

#ifndef PayloadDir
  #define PayloadDir "..\..\..\release\win-unpacked"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\..\release"
#endif
#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif
#ifndef MyAppVerName
  #define MyAppVerName "Jadekaninchen " + MyAppVersion
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "Jadekaninchen-Setup-" + MyAppVersion
#endif
#ifndef ChineseIslPath
  #define ChineseIslPath "..\..\..\..\..\desktop\installer\lang\ChineseSimplified.isl"
#endif

[Setup]
AppId=Jadekaninchen
AppName=Jadekaninchen
AppVersion={#MyAppVersion}
AppVerName={#MyAppVerName}
AppPublisher=MondChat
AppPublisherURL=https://mondchat.com
AppSupportURL=https://mondchat.com
AppUpdatesURL=https://github.com/flssr/moonchat/releases
UninstallDisplayName=Jadekaninchen
UninstallDisplayIcon={app}\Jadekaninchen.exe
DefaultDirName={autopf}\Jadekaninchen
DefaultGroupName=Jadekaninchen
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
WizardResizable=no
SetupIconFile=..\assets\icon.ico
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
CloseApplications=yes
RestartApplications=no
VersionInfoVersion={#MyAppVersion}.0
VersionInfoCompany=MondChat
VersionInfoDescription=Jadekaninchen Setup
VersionInfoProductName=Jadekaninchen
VersionInfoProductVersion={#MyAppVersion}.0
ShowLanguageDialog=auto
UsePreviousLanguage=no

[Languages]
Name: "chs"; MessagesFile: "{#ChineseIslPath}"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce
Name: "startmenuicon"; Description: "{cm:CreateQuickLaunchIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Jadekaninchen"; Filename: "{app}\Jadekaninchen.exe"; WorkingDir: "{app}"; Tasks: startmenuicon
Name: "{autodesktop}\Jadekaninchen"; Filename: "{app}\Jadekaninchen.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\Jadekaninchen.exe"; Description: "{cm:LaunchProgram,Jadekaninchen}"; Flags: nowait postinstall skipifsilent

[Registry]
Root: HKCU; Subkey: "Software\Jadekaninchen"; ValueType: string; ValueName: "InstallPath"; ValueData: "{app}"; Flags: uninsdeletekey

; Only remove application files under {app}; user home data (~/.jadekaninchen) is preserved.
[UninstallDelete]
Type: filesandordirs; Name: "{app}"
