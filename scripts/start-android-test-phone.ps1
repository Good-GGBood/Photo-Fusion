#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SdkRoot,
    [Parameter(Mandatory)][string]$EmulatorPath,
    [Parameter(Mandatory)][string]$AvdHome,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$AvdName,
    [Parameter(Mandatory)][string]$DataDirectory,
    [ValidateRange(5554,5682)][int]$Port=5588,
    [switch]$DiagnoseOnly
)
$ErrorActionPreference='Stop'
if ($Port % 2) { throw 'Emulator console port must be even' }
foreach ($path in @($SdkRoot,$EmulatorPath,$AvdHome,$DataDirectory)) {
    if (!(Test-Path -LiteralPath $path)) { throw "Missing test dependency: $path" }
}
$env:ANDROID_HOME=[IO.Path]::GetFullPath($SdkRoot)
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
$env:ANDROID_AVD_HOME=[IO.Path]::GetFullPath($AvdHome)
$acceleration=& $EmulatorPath -accel-check 2>&1
$accelerationCode=$LASTEXITCODE
Write-Output ($acceleration -join [Environment]::NewLine)
if ($accelerationCode -ne 0) {
    Write-Host '测试手机尚不能启动：Windows 硬件加速未就绪。' -ForegroundColor Yellow
    Write-Host '若已启用 Windows Hypervisor Platform 和虚拟化启动配置，请先保存工作并重启电脑。'
    Write-Host '此入口不会修改系统、重启电脑或继续创建卡住的软件模拟实例。'
    if ($DiagnoseOnly) { Write-Output 'DIAGNOSE_RESULT=acceleration_not_ready'; exit 0 }
    return
}
if ($DiagnoseOnly) { Write-Output 'DIAGNOSE_RESULT=acceleration_ready'; return }
$adb=Join-Path $SdkRoot 'platform-tools/adb.exe'
$devices=& $adb devices
$targetLine=@($devices | Where-Object { $_ -match ('^emulator-'+$Port+'\s+') })
if ($targetLine -match '\sdevice\s*$') { Write-Host '测试手机已经在线。'; return }
if ($targetLine) { Write-Host '已有测试实例但尚未就绪。请先关闭原测试手机窗口，再重新打开。' -ForegroundColor Yellow; return }
# No wipe, image conversion, snapshot load or software-CPU fallback.
$dataArgument='"'+([IO.Path]::GetFullPath($DataDirectory).TrimEnd([char[]]'\/'))+'"'
$process=Start-Process -FilePath $EmulatorPath -ArgumentList @('-avd',$AvdName,'-datadir',$dataArgument,'-port',"$Port",'-accel','on','-no-audio','-no-snapshot','-gpu','swiftshader','-feature','-Vulkan','-memory','1536','-cores','2') -WindowStyle Normal -PassThru
[pscustomobject]@{pid=$process.Id;serial="emulator-$Port";dataDirectory=[IO.Path]::GetFullPath($DataDirectory);runtime=$EmulatorPath;hardwareAccelerationRequired=$true;visible=$true}
