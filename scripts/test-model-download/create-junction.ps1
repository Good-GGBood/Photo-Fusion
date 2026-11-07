param([Parameter(Mandatory=$true)][string]$Link,[Parameter(Mandatory=$true)][string]$Target)
$ErrorActionPreference='Stop'
$projectDir=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$qaRoot=[IO.Path]::GetFullPath((Join-Path $projectDir 'work/integration-phase15'))+[IO.Path]::DirectorySeparatorChar
$qaLink=[IO.Path]::GetFullPath($Link)
$qaTarget=[IO.Path]::GetFullPath($Target)
if (-not $qaLink.StartsWith($qaRoot,[StringComparison]::OrdinalIgnoreCase) -or -not $qaTarget.StartsWith($qaRoot,[StringComparison]::OrdinalIgnoreCase)) {throw 'Both generated junction paths must remain under phase15 work.'}
New-Item -ItemType Junction -Path $qaLink -Target $qaTarget | Out-Null
