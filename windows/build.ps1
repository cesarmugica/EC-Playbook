# ============================================================
#  EC-Playbook — genera el instalador de Windows
#  Lo corre GitHub Actions (ver .github/workflows/windows-installer.yml).
#  A mano: Python 3.12 + PyInstaller + Inno Setup 6, y:
#    powershell -ExecutionPolicy Bypass -File .\windows\build.ps1
#  Resultado: windows\out\EC-Playbook-Setup-<versión>.exe
# ============================================================
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$scriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path
$srcRoot     = Join-Path $projectRoot 'src'
$ffmpegUrl   = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'

function Invoke-Checked([string]$FilePath, [string[]]$ArgumentList = @()) {
  & $FilePath @ArgumentList
  if ($LASTEXITCODE -ne 0) { throw "$FilePath terminó con código $LASTEXITCODE" }
}

$version = (Select-String -Path (Join-Path $srcRoot 'ecplaybook_server.py') -Pattern '^APP_VERSION = "(.+)"').Matches[0].Groups[1].Value
Write-Host "EC-Playbook $version" -ForegroundColor Cyan

$distDir = Join-Path $scriptDir 'dist'
$outDir  = Join-Path $scriptDir 'out'
$appDir  = Join-Path $distDir 'ecplaybook'
$binDir  = Join-Path $appDir 'bin'
$cache   = Join-Path $scriptDir 'cache'
New-Item -ItemType Directory -Force -Path $distDir, $outDir, $cache | Out-Null

# --- FFmpeg + ffprobe ---
if (-not (Test-Path (Join-Path $cache 'ffmpeg.exe'))) {
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("ecpb-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  Write-Host 'Descargando FFmpeg...'
  Invoke-WebRequest -Uri $ffmpegUrl -OutFile (Join-Path $tmp 'a.zip')
  Expand-Archive -Path (Join-Path $tmp 'a.zip') -DestinationPath (Join-Path $tmp 'x') -Force
  foreach ($exe in 'ffmpeg.exe', 'ffprobe.exe') {
    $bin = Get-ChildItem -Path (Join-Path $tmp 'x') -Filter $exe -Recurse | Select-Object -First 1
    if (-not $bin) { throw "No se encontró $exe en el zip de FFmpeg." }
    Copy-Item $bin.FullName (Join-Path $cache $exe) -Force
  }
}

# --- Fecha de publicación (hora de Ciudad de México) ---
try { $tz = [TimeZoneInfo]::FindSystemTimeZoneById('Central Standard Time (Mexico)') } catch { $tz = [TimeZoneInfo]::Local }
$buildDate = [TimeZoneInfo]::ConvertTimeFromUtc([DateTime]::UtcNow, $tz).ToString('yyyy-MM-dd HH:mm')
Set-Content -Path (Join-Path $srcRoot 'ecplaybook_build.py') -Value "BUILD_DATE = `"$buildDate`"" -Encoding ascii

# --- Programa (PyInstaller, carpeta, sin consola) ---
Write-Host 'Compilando EC-Playbook...'
Invoke-Checked 'python' @(
  '-m', 'PyInstaller', '--clean', '--noconfirm', '--onedir', '--noconsole',
  '--name', 'ecplaybook',
  '--icon', (Join-Path $srcRoot 'web\img\ecplaybook.ico'),
  '--add-data', "$(Join-Path $srcRoot 'web');web",
  '--paths', $srcRoot,
  '--hidden-import', 'ecplaybook_build',
  '--hidden-import', 'ecplaybook_update',
  '--exclude-module', 'tkinter',
  '--distpath', $distDir,
  '--workpath', (Join-Path $scriptDir '.build'),
  '--specpath', (Join-Path $scriptDir '.build'),
  (Join-Path $srcRoot 'ecplaybook_server.py')
)
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
foreach ($exe in 'ffmpeg.exe', 'ffprobe.exe') { Copy-Item (Join-Path $cache $exe) (Join-Path $binDir $exe) -Force }

# --- Prueba del programa YA compilado: que exporte un video de verdad ---
$tmpDir = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$env:ECPLAYBOOK_HOME = Join-Path $tmpDir 'ecpb-prueba'
$env:ECPLAYBOOK_SELFTEST = Join-Path $tmpDir 'ecpb-prueba.json'
$proc = Start-Process -FilePath (Join-Path $appDir 'ecplaybook.exe') -Wait -PassThru
$result = Get-Content $env:ECPLAYBOOK_SELFTEST -Raw -Encoding UTF8
Write-Host "Prueba de exportación (código $($proc.ExitCode)): $result"
Remove-Item env:ECPLAYBOOK_SELFTEST, env:ECPLAYBOOK_HOME
if (-not ($result | ConvertFrom-Json).ok) { throw 'El programa compilado no pudo exportar el video de prueba.' }

# --- Instalador ---
$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw 'Falta Inno Setup 6.' }
Invoke-Checked $iscc @("/DAppVersion=$version", "/DSourceDir=$appDir", "/O$outDir", (Join-Path $scriptDir 'ecplaybook.iss'))
Write-Host "Listo: $outDir\EC-Playbook-Setup-$version.exe" -ForegroundColor Green
