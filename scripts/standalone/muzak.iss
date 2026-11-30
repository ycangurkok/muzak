#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\release-staging\muzak"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\release-artifacts"
#endif

[Setup]
AppId={{8F9F4F74-2D3B-4B53-B1D6-3C41B29C2E9A}
AppName=Muzak
AppVersion={#MyAppVersion}
AppPublisher=Muzak
AppPublisherURL=https://github.com/ycangurkok/muzak
DefaultDirName={localappdata}\Muzak
DefaultGroupName=Muzak
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=Muzak-Setup-win-x64
SetupIconFile={#SourceDir}\assets\muzak-icon.ico
UninstallDisplayIcon={app}\Muzak.exe
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Muzak"; Filename: "{app}\Muzak.exe"; IconFilename: "{app}\assets\muzak-icon.ico"
Name: "{autodesktop}\Muzak"; Filename: "{app}\Muzak.exe"; IconFilename: "{app}\assets\muzak-icon.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\Muzak.exe"; Description: "Launch Muzak now"; Flags: nowait postinstall skipifsilent
