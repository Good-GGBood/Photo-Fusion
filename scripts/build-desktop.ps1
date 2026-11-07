[CmdletBinding()]
param(
    [ValidateSet('build', 'dev')][string]$Mode = 'build',
    [string]$ToolchainDir,
    [string]$TargetDir,
    [string]$NativeBuildDir,
    [ValidateSet('nsis', 'msi', 'none')][string]$Bundle = 'nsis'
)
$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$desktopVersion = (Get-Content -Raw -LiteralPath (Join-Path $projectDir 'src-tauri/tauri.conf.json') | ConvertFrom-Json).version
$packageVersion = (Get-Content -Raw -LiteralPath (Join-Path $projectDir 'package.json') | ConvertFrom-Json).version
$cargoVersion = Select-String -LiteralPath (Join-Path $projectDir 'src-tauri/Cargo.toml') -Pattern '^version = "([^"]+)"$' | Select-Object -First 1
if ($packageVersion -ne $desktopVersion -or $cargoVersion.Matches.Groups[1].Value -ne $desktopVersion) {
    throw 'Desktop package, Tauri and Cargo versions must match before building.'
}
if ($ToolchainDir) {
    $env:RUSTUP_HOME = Join-Path $ToolchainDir 'rustup'
    $env:CARGO_HOME = Join-Path $ToolchainDir 'cargo'
    $env:PATH = (Join-Path $env:CARGO_HOME 'bin') + ';' + $env:PATH
    $nasm = Get-ChildItem (Join-Path $ToolchainDir 'nasm') -Filter nasm.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($nasm) { $env:PATH = $nasm.DirectoryName + ';' + $env:PATH }
}
if ($TargetDir) { $env:CARGO_TARGET_DIR = $TargetDir }
if ($NativeBuildDir) { $env:FUSION_NATIVE_BUILD_DIR = $NativeBuildDir }
else { $env:FUSION_NATIVE_BUILD_DIR = Join-Path $projectDir 'work\native-libs' }
foreach ($tool in @('node', 'pnpm', 'cargo', 'cmake')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is required; see README-DESKTOP.md." }
}
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) { throw 'Install Visual Studio C++ Build Tools first.' }
$buildTools = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $buildTools) { throw 'Visual Studio x64 C++ toolset was not found.' }
Import-Module (Join-Path $buildTools 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $buildTools -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64' | Out-Null
Set-Location -LiteralPath $projectDir
if (Test-Path -LiteralPath (Join-Path $projectDir '.git')) {
    git submodule update --init --recursive
    if ($LASTEXITCODE -ne 0) { throw 'Submodule initialization failed.' }
}
foreach ($nativeSource in @('LibRaw\libraw\libraw.h', 'libheif\CMakeLists.txt', 'libde265\CMakeLists.txt', 'libjpeg-turbo\CMakeLists.txt')) {
    if (-not (Test-Path -LiteralPath (Join-Path $projectDir "src-tauri\third_party\$nativeSource"))) { throw "Missing native source: $nativeSource" }
}
pnpm --dir src-vite install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
foreach ($file in @('tokenizer.json', 'text_model.onnx', 'vision_model.onnx', 'det_500m.onnx', 'w600k_mbf.onnx')) {
    if (-not (Test-Path -LiteralPath (Join-Path $projectDir "src-tauri\resources\models\$file"))) { throw "Missing model: $file. Run scripts/download_models.ps1 first." }
}
foreach ($file in @('ffmpeg-x86_64-pc-windows-msvc.exe', 'ffprobe-x86_64-pc-windows-msvc.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $projectDir "src-tauri\resources\ffmpeg\$file"))) { throw "Missing media helper: $file. Run scripts/download_ffmpeg_sidecar.ps1 first." }
}
$tauriArgs = @($Mode)
if (-not (Test-Path -LiteralPath (Join-Path $projectDir 'src-tauri\resources\librephotos\librephotos.exe'))) {
    throw 'Run python scripts/prepare-librephotos.py to prepare the pinned official Windows companion first.'
}
& python (Join-Path $PSScriptRoot 'prepare-librephotos-compat.py')
if ($LASTEXITCODE -ne 0) {throw 'LibrePhotos compatibility preparation failed.'}
& python (Join-Path $PSScriptRoot 'stage-librephotos.py')
if ($LASTEXITCODE -ne 0) {throw 'LibrePhotos build staging failed.'}
$usbBuildArgs=@('-NoProfile','-ExecutionPolicy','Bypass','-File',(Join-Path $PSScriptRoot 'build-usb.ps1'),'-Mode','build')
if ($ToolchainDir) { $usbBuildArgs+=@('-ToolchainDir',$ToolchainDir) }
# Isolate the helper's Cargo target and VS environment from the desktop build.
& (Get-Process -Id $PID).Path @usbBuildArgs
if ($LASTEXITCODE -ne 0) {throw 'USB helper build failed.'}
if ($Mode -eq 'build') {
    if ($Bundle -eq 'none') { $tauriArgs += '--no-bundle' }
    else { $tauriArgs += @('--bundles', $Bundle) }
}
& node 'src-vite/node_modules/@tauri-apps/cli/tauri.js' @tauriArgs
if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }
