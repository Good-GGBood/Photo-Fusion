param([ValidateSet('build','test','check')][string]$Mode='build', [string]$ToolchainDir, [string]$TargetDir)
$ErrorActionPreference='Stop'
$projectDir=Split-Path -Parent $PSScriptRoot
if ($ToolchainDir) {
$env:RUSTUP_HOME=Join-Path $ToolchainDir 'rustup'
$env:CARGO_HOME=Join-Path $ToolchainDir 'cargo'
$env:PATH=(Join-Path $env:CARGO_HOME 'bin')+';'+$env:PATH
}
if (-not $TargetDir) { $TargetDir=Join-Path $projectDir 'work\mobile-target' }
$env:CARGO_TARGET_DIR=$TargetDir
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {throw 'Rust cargo is required; pass -ToolchainDir or add cargo to PATH.'}
$vswhere='C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
$buildTools=& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
Import-Module (Join-Path $buildTools 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $buildTools -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64' | Out-Null
Set-Location -LiteralPath (Join-Path $projectDir 'mobile-usb')
if($Mode -eq 'build') { & cargo build --release }
elseif($Mode -eq 'test') { & cargo test }
else { & cargo check }
if($LASTEXITCODE -ne 0){throw "USB $Mode failed"}
if($Mode -eq 'build') {Copy-Item -LiteralPath (Join-Path $TargetDir 'release\fusion-usb.exe') -Destination (Join-Path $projectDir 'src-tauri\resources\mobile\fusion-usb.exe') -Force}
