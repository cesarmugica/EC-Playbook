; ============================================================
;  EC-Playbook — instalador de Windows (Inno Setup 6)
;  Lo compila windows\build.ps1. Instala por usuario (sin admin).
; ============================================================
#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "dist\ecplaybook"
#endif

[Setup]
; Registro del instalador en %TEMP% (Setup Log …txt), para revisar si una actualización no termina
SetupLogging=yes
AppId={{5C1A9E27-3D64-4B8F-A0E2-EC9B00C0FFEE}
AppName=EC-Playbook
AppVersion={#AppVersion}
AppVerName=EC-Playbook {#AppVersion}
AppPublisher=Cesar Mugica
DefaultDirName={localappdata}\Programs\EC-Playbook
DefaultGroupName=EC-Playbook
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputBaseFilename=EC-Playbook-Setup-{#AppVersion}
SetupIconFile=..\src\web\img\ecplaybook.ico
UninstallDisplayIcon={app}\ecplaybook.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=force
RestartApplications=no

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
es.TaskDesktop=Crear acceso directo «EC-Playbook» en el escritorio
en.TaskDesktop=Create an "EC-Playbook" desktop shortcut
es.GroupShortcuts=Accesos directos:
en.GroupShortcuts=Shortcuts:
es.IconComment=Explicar jugadas de futbol americano
en.IconComment=Explain American football plays
es.IconData=Carpeta de datos de EC-Playbook
en.IconData=EC-Playbook data folder
es.IconUninstall=Desinstalar EC-Playbook
en.IconUninstall=Uninstall EC-Playbook
es.RunApp=Abrir EC-Playbook
en.RunApp=Open EC-Playbook

[Tasks]
Name: "desktopicon"; Description: "{cm:TaskDesktop}"; GroupDescription: "{cm:GroupShortcuts}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\EC-Playbook"; Filename: "{app}\ecplaybook.exe"; Comment: "{cm:IconComment}"
Name: "{group}\{cm:IconData}"; Filename: "{localappdata}\EC-Playbook"
Name: "{group}\{cm:IconUninstall}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\EC-Playbook"; Filename: "{app}\ecplaybook.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\ecplaybook.exe"; Description: "{cm:RunApp}"; Flags: nowait postinstall skipifsilent
; Actualización desde la app (instalador en silencio): volver a abrir EC-Playbook al terminar.
Filename: "{app}\ecplaybook.exe"; Flags: nowait; Check: WizardSilent

[InstallDelete]
; Los accesos del menú Inicio cambian de nombre según el idioma
Type: files; Name: "{group}\*.lnk"

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/IM ecplaybook.exe /F"; Flags: runhidden; RunOnceId: "StopEcTube"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var R, I: Integer;
begin
  if CurStep = ssInstall then
  begin
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM ecplaybook.exe /F', '', SW_HIDE, ewWaitUntilTerminated, R);
    { Esperar a que de verdad se cierre: si no, sus archivos siguen ocupados
      y la instalación no se completa. }
    for I := 1 to 60 do
    begin
      Exec(ExpandConstant('{cmd}'), '/C tasklist /FI "IMAGENAME eq ecplaybook.exe" /NH | find /I "ecplaybook.exe" >NUL', '', SW_HIDE, ewWaitUntilTerminated, R);
      if R <> 0 then Break;
      if I mod 10 = 0 then
        Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM ecplaybook.exe /F', '', SW_HIDE, ewWaitUntilTerminated, R);
      Sleep(500);
    end;
  end;
  { El idioma del instalador es el idioma inicial de la app (luego se cambia en la app) }
  if CurStep = ssPostInstall then
  begin
    ForceDirectories(ExpandConstant('{localappdata}\EC-Playbook'));
    SaveStringToFile(ExpandConstant('{localappdata}\EC-Playbook\language.txt'), ActiveLanguage, False);
  end;
end;
