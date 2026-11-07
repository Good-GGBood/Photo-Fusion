[CmdletBinding()]
param([ValidateSet('start','stop','status','logs')][string]$Action = 'status', [switch]$Lan)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Test-Path -LiteralPath '.env')) { throw 'Missing .env. Follow deployment/README.md; do not put credentials in source control.' }
$composeArgs = @('compose','--env-file','.env','-f','docker-compose.immich.yml')
if ($Lan) { $composeArgs += @('-f','docker-compose.lan.yml') }
switch ($Action) {
    'start' {
        & docker @composeArgs config --quiet
        if ($LASTEXITCODE -ne 0) { throw 'Invalid Immich configuration.' }
        & docker @composeArgs up -d
    }
    'stop' { & docker @composeArgs stop }
    'status' { & docker @composeArgs ps }
    'logs' { & docker @composeArgs logs --tail 80 }
}
if ($LASTEXITCODE -ne 0) { throw "Immich $Action failed." }
