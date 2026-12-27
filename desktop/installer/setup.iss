; MondChat Windows 安装包（Inno Setup 6）
; 用法（在仓库根目录）：
;   iscc /DPayloadDir=<解压后的 Release 目录> /DOutputDir=<输出目录> desktop\installer\setup.iss

#ifndef PayloadDir
  #define PayloadDir "..\build\windows\x64\runner\Release"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\dist"
#endif
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef MyAppVerName
  #define MyAppVerName "MondChat " + MyAppVersion
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "MondChat-Setup-" + MyAppVersion
#endif

[Setup]
AppId=MondChat
AppName=MondChat
AppVersion={#MyAppVersion}
AppVerName={#MyAppVerName}
AppPublisher=MondChat
AppPublisherURL=https://mondchat.com
AppSupportURL=https://mondchat.com
AppUpdatesURL=https://mondchat.com
UninstallDisplayName=MondChat
UninstallDisplayIcon={app}\MondChat.exe
DefaultDirName={autopf}\MondChat
DefaultGroupName=MondChat
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
WizardImageFile=assets\wizard-large.bmp
WizardSmallImageFile=assets\wizard-small.bmp
WizardResizable=no
SetupIconFile=assets\app_icon.ico
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
CloseApplications=yes
RestartApplications=no
VersionInfoVersion={#MyAppVersion}.0
VersionInfoCompany=MondChat
VersionInfoDescription=MondChat 安装程序
VersionInfoProductName=MondChat
VersionInfoProductVersion={#MyAppVersion}.0
ShowLanguageDialog=no
DisableWelcomePage=no

[Languages]
Name: "chs"; MessagesFile: "lang\ChineseSimplified.isl"

[Messages]
WelcomeLabel1=欢迎使用 MondChat 安装向导
WelcomeLabel2=接下来会把 MondChat 安装到你的电脑上。%n%n它是一个可以和自己、朋友以及 agent 一起聊天的客户端。%n%n点击“下一步”继续。
SelectDirDesc=MondChat 要安装到哪里？
SelectDirLabel3=安装程序会把 MondChat 放到下面的文件夹。
SelectDirBrowseLabel=要继续请点“下一步”；想换位置就点“浏览”。
SelectTasksDesc=安装时顺便做什么？
SelectTasksLabel2=勾选你想要的快捷方式，然后点“下一步”。
ReadyLabel1=准备就绪，可以开始安装了。
ReadyLabel2a=点“安装”开始；想改设置就点“上一步”。
FinishedLabel=安装完成。现在就可以打开 MondChat 开始聊天了。
UninstallAppTitle=卸载 MondChat
UninstallAppFullTitle=卸载 MondChat

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："; Flags: checkedonce
Name: "startmenuicon"; Description: "创建开始菜单快捷方式"; GroupDescription: "快捷方式："; Flags: checkedonce

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "redist\*.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "uninstaller\uninstall.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\MondChat"; Filename: "{app}\MondChat.exe"; Tasks: startmenuicon
Name: "{autodesktop}\MondChat"; Filename: "{app}\MondChat.exe"; Tasks: desktopicon
; 更新入口和主程序放一起：脚本在 {app}\updater\，从 Release 拉绿色包覆盖，不经过安装器。
Name: "{autoprograms}\更新 MondChat"; Filename: "{app}\updater\更新-MondChat.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\MondChat.exe"; Tasks: startmenuicon
Name: "{autodesktop}\更新 MondChat"; Filename: "{app}\updater\更新-MondChat.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\MondChat.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\MondChat.exe"; Description: "立即运行 MondChat"; Flags: nowait postinstall skipifsilent

[Registry]
Root: HKCU; Subkey: "Software\MondChat"; ValueType: string; ValueName: "InstallPath"; ValueData: "{app}"; Flags: uninsdeletekey

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
procedure InitializeWizard;
begin
  WizardForm.Caption := 'MondChat 安装向导';
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    RegWriteStringValue(HKCU,
      'Software\Microsoft\Windows\CurrentVersion\Uninstall\MondChat_is1',
      'UninstallString', ExpandConstant('"{app}\uninstall.exe"'));
    RegWriteStringValue(HKCU,
      'Software\Microsoft\Windows\CurrentVersion\Uninstall\MondChat_is1',
      'QuietUninstallString', ExpandConstant('"{app}\uninstall.exe" /S'));
  end;
end;
