#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SdkRoot,
    [Parameter(Mandatory)][string]$EmulatorPath,
    [Parameter(Mandatory)][string]$AvdHome,
    [Parameter(Mandatory)][string]$AvdName,
    [Parameter(Mandatory)][string]$DataDirectory,
    [int]$Port=5588,
    [string]$WorkDirectory=(Join-Path (Split-Path $PSScriptRoot -Parent) 'work/android-test-phone'),
    [string]$PythonPath='C:\Program Files\Python312\pythonw.exe',
    [switch]$DiagnoseOnly
)
$ErrorActionPreference='Stop'
$helper=Join-Path $PSScriptRoot 'start-android-test-phone.py'
$arguments=@('-B',$helper,'--sdk',$SdkRoot,'--emulator',$EmulatorPath,'--avd-home',$AvdHome,'--avd-name',$AvdName,'--data',$DataDirectory,'--work',$WorkDirectory,'--port',"$Port")
if ($DiagnoseOnly) {
    $consolePython=Join-Path (Split-Path $PythonPath -Parent) 'python.exe'
    & $consolePython @arguments --diagnose-only --no-dialog
    if ($LASTEXITCODE -ne 0) { throw 'Test-phone diagnostic failed' }
    $state=Get-Content -LiteralPath (Join-Path $WorkDirectory 'launcher-preflight.json') -Raw | ConvertFrom-Json
    Write-Output $state.acceleration
    Write-Output ('DIAGNOSE_RESULT='+$(if ($state.hardwareAccelerationReady) {'acceleration_ready'} else {'acceleration_not_ready'}))
    return
}
if (!(Test-Path -LiteralPath $PythonPath)) { throw 'Python windowless runtime not found' }
$startInfo=[Diagnostics.ProcessStartInfo]::new()
$startInfo.FileName=$PythonPath
$startInfo.UseShellExecute=$false
$startInfo.CreateNoWindow=$true
foreach ($argument in $arguments) { $startInfo.ArgumentList.Add($argument) }
$child=[Diagnostics.Process]::Start($startInfo)
[pscustomobject]@{launcherPid=$child.Id;interactiveConsole=$false;workDirectory=$WorkDirectory}
