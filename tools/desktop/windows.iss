[Setup]
AppId=LaserLab-Emonad-Desktop
AppName=LaserLab
AppVersion=0.3.0-preview.2
AppPublisher=The Emonad Foundation
AppPublisherURL=https://foundation.emonad.lol/laserlab/
AppSupportURL=https://github.com/LordEmonad/LaserLab
AppMutex=Local\LaserLabDesktop-3ee7ce44
DefaultDirName={localappdata}\Programs\LaserLab
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
UninstallDisplayIcon={app}\LaserLab.exe
OutputDir={#Output}
OutputBaseFilename=LaserLab-Setup
SetupIconFile={#Stage}\LaserLab.ico
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
WizardSizePercent=105
CloseApplications=no
RestartApplications=no
[Files]
Source: "{#Stage}\LaserLab.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\Microsoft.Web.WebView2.*.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\WebView2Loader.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\WebView2-*.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\MicrosoftEdgeWebview2Setup.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\runtime\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs
Source: "{#Stage}\app\*"; DestDir: "{app}\app"; Excludes: "\.data\*,\.git\*,\.env*,\tmp\*"; Flags: ignoreversion recursesubdirs
[Icons]
Name: "{userdesktop}\LaserLab"; Filename: "{app}\LaserLab.exe"; WorkingDir: "{app}"
Name: "{userprograms}\LaserLab"; Filename: "{app}\LaserLab.exe"; WorkingDir: "{app}"
[Run]
Filename: "{app}\LaserLab.exe"; Description: "Launch LaserLab"; Flags: nowait postinstall skipifsilent
