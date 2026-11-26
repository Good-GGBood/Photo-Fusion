param(
    [Parameter(Mandatory)][ValidateSet('Prepare','Enable','Disable','Remove','Status')][string]$Action,
    [Parameter(Mandatory)][string]$ManifestPath,
    [string]$BackingRoot
)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$workBoundary=(Resolve-Path -LiteralPath (Join-Path $projectRoot 'work')).Path + '\'
$manifestFull=[IO.Path]::GetFullPath($ManifestPath)
if (-not $manifestFull.StartsWith($workBoundary,[StringComparison]::OrdinalIgnoreCase)) { throw 'Manifest must be inside this project work directory' }
$workRoot=Split-Path -Parent $manifestFull
$cursor=Get-Item -LiteralPath $workRoot -Force
while ($cursor.FullName.StartsWith($workBoundary,[StringComparison]::OrdinalIgnoreCase)) {
    if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Manifest directory traverses a reparse point' }
    $cursor=$cursor.Parent
}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if ($Action -eq 'Prepare') {
    if (Test-Path -LiteralPath $manifestFull) { throw 'Preserve an existing manifest' }
    if ((Get-Service LanmanServer).Status -ne 'Running' -or (Get-Service LanmanWorkstation).Status -ne 'Running') { throw 'SMB services must already be running' }
    if (-not $BackingRoot -or $BackingRoot -notmatch '^D:\\PhotoFusionQA-SMB-[0-9]{8}-([0-9a-f]{8})$') { throw 'Provision an explicit empty D:\PhotoFusionQA-SMB-YYYYMMDD-xxxxxxxx test directory' }
    $runId=$Matches[1]
    if ((Resolve-Path -LiteralPath $BackingRoot).Path -ne $BackingRoot -or (Get-Item -LiteralPath $BackingRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Backing directory must be ordinary and resolve exactly' }
    if (@(Get-ChildItem -LiteralPath $BackingRoot -Force).Count) { throw 'Backing directory must be empty' }
    $shareName="PhotoFusionQA_$runId"
    if (Get-SmbShare -Name $shareName -ErrorAction SilentlyContinue) { throw 'Never reuse an existing share' }
    $record=[ordered]@{runId=$runId;shareName=$shareName;localRoot=$BackingRoot;uncRoot="\\localhost\$shareName";ownerSid=$identity.User.Value;created=$false;generatedOnly=$true}
    [ordered]@{origin='photo-fusion-generated-smb-qa-v1';runId=$runId;generatedOnly=$true} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $BackingRoot '.photo-fusion-generated-qa.json') -Encoding utf8NoBOM
    $record | ConvertTo-Json | Set-Content -LiteralPath $manifestFull -Encoding utf8NoBOM
    New-SmbShare -Name $shareName -Path $BackingRoot -FullAccess $identity.Name -Temporary -Description "Photo Fusion generated acceptance $runId" -CachingMode None | Out-Null
    $record.created=$true
    $record | ConvertTo-Json | Set-Content -LiteralPath $manifestFull -Encoding utf8NoBOM
}
if ((Get-Item -LiteralPath $manifestFull -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Manifest must be an ordinary file' }
$record=Get-Content -LiteralPath $manifestFull -Raw | ConvertFrom-Json
if (-not $record.created -or -not $record.generatedOnly -or $record.runId -notmatch '^[0-9a-f]{8}$' -or $record.shareName -ne "PhotoFusionQA_$($record.runId)") { throw 'Not an owned generated share' }
if ($record.localRoot -notmatch '^D:\\PhotoFusionQA-SMB-[0-9]{8}-[0-9a-f]{8}$' -or -not $record.localRoot.EndsWith('-'+$record.runId)) { throw 'Unexpected backing directory name' }
$expected=$record.localRoot
if ((Resolve-Path -LiteralPath $expected).Path -ne $expected -or [IO.Path]::GetDirectoryName($expected) -ne 'D:\') { throw 'Unexpected resolved backing directory' }
if ((Get-Item -LiteralPath $expected).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Backing directory changed' }
if ($record.uncRoot -ne "\\localhost\$($record.shareName)" -or $identity.User.Value -ne $record.ownerSid) { throw 'Controller identity changed' }
$marker=Get-Content -LiteralPath (Join-Path $expected '.photo-fusion-generated-qa.json') -Raw | ConvertFrom-Json
if ($marker.origin -ne 'photo-fusion-generated-smb-qa-v1' -or $marker.runId -ne $record.runId -or -not $marker.generatedOnly) { throw 'Ownership marker changed' }
$share=Get-SmbShare -Name $record.shareName -ErrorAction SilentlyContinue
if ($share -and ($share.Path -ne $expected -or -not $share.Temporary -or $share.Description -ne "Photo Fusion generated acceptance $($record.runId)")) { throw 'Existing share identity differs' }
if ($Action -in 'Disable','Remove') {
    if ($Action -eq 'Disable' -and -not $share) { throw 'Expected active owned share' }
    if ($share) { Remove-SmbShare -Name $record.shareName -Force -Confirm:$false }
    if (Get-SmbShare -Name $record.shareName -ErrorAction SilentlyContinue) { throw 'Owned share was not removed' }
} elseif ($Action -eq 'Enable' -and -not $share) {
    New-SmbShare -Name $record.shareName -Path $expected -FullAccess $identity.Name -Temporary -Description "Photo Fusion generated acceptance $($record.runId)" -CachingMode None | Out-Null
}
$active=[bool](Get-SmbShare -Name $record.shareName -ErrorAction SilentlyContinue)
$reachable=Test-Path -LiteralPath $record.uncRoot
if (($Action -in 'Disable','Remove') -and ($active -or $reachable)) { throw 'Network namespace remained reachable' }
if (($Action -in 'Enable','Prepare') -and (-not $active -or -not $reachable)) { throw 'Network namespace unavailable' }
$connections=@(Get-SmbConnection | Where-Object ShareName -EQ $record.shareName | Select-Object ServerName,ShareName,Dialect,Encrypted,NumOpens)
$result=[ordered]@{action=$Action;atUtc=[DateTime]::UtcNow.ToString('o');shareName=$record.shareName;active=$active;uncReachable=$reachable;onlyOwnedTemporaryShare=$true;connections=$connections}
$eventName='share-event-'+[Guid]::NewGuid().ToString('N')+'.json'
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $workRoot $eventName) -Encoding utf8NoBOM
$result | ConvertTo-Json -Depth 6 -Compress
