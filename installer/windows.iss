; Builds the Windows installer from dist\netrobot. It needs no administrator.
; Uninstalling removes the program only. Your data stays in .netrobot in your home folder.
#ifndef Version
  #define Version "0.0.0"
#endif

[Setup]
AppId=NetroBot
AppName=NetroBot
AppVersion={#Version}
AppPublisher=NetroBot
DefaultDirName={localappdata}\Programs\NetroBot
DefaultGroupName=NetroBot
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
OutputDir=..\dist
OutputBaseFilename=NetroBot-Setup
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible

[Files]
Source: "..\dist\netrobot\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[InstallDelete]
; An update replaces the program as a whole, so that nothing old is left behind.
Type: filesandordirs; Name: "{app}\apps"
Type: filesandordirs; Name: "{app}\packages"
Type: filesandordirs; Name: "{app}\plugins"
Type: filesandordirs; Name: "{app}\node_modules"

[Icons]
Name: "{group}\NetroBot"; Filename: "{app}\netrobot.cmd"; WorkingDir: "{app}"
Name: "{autodesktop}\NetroBot"; Filename: "{app}\netrobot.cmd"; WorkingDir: "{app}"

[Run]
Filename: "{app}\netrobot.cmd"; Description: "Start NetroBot"; Flags: postinstall nowait shellexec skipifsilent
