[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ReleaseDir,
    [Parameter(Mandatory)][string]$OutputDir,
    [switch]$LinkResources
)
$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot

function Copy-PortableResource([string]$Source, [string]$Destination) {
    if (-not $LinkResources) {
        Copy-Item -LiteralPath $Source -Destination $Destination -Recurse -Force
        return
    }
    $item = Get-Item -LiteralPath $Source
    if ($item.PSIsContainer) {
        New-Item -ItemType Directory -Force $Destination | Out-Null
        foreach ($child in Get-ChildItem -LiteralPath $Source) {
            if ($child.Name -ne '__pycache__') {
                Copy-PortableResource $child.FullName (Join-Path $Destination $child.Name)
            }
        }
        return
    }
    $resolved = if ($item.LinkType -eq 'SymbolicLink') {
        $item.ResolveLinkTarget($true).FullName
    } else { $item.FullName }
    if (Test-Path -LiteralPath $Destination) {
        if ((Get-FileHash -LiteralPath $Destination).Hash -eq (Get-FileHash -LiteralPath $resolved).Hash) {
            return
        }
        throw "Portable resource differs from staged source: $Destination"
    }
    $linkSource = if ($resolved.StartsWith('\\?\')) { $resolved }
        elseif ($resolved.StartsWith('\\')) { '\\?\UNC\' + $resolved.Substring(2) }
        else { '\\?\' + $resolved }
    $linkDestination = if ($Destination.StartsWith('\\?\')) { $Destination }
        elseif ($Destination.StartsWith('\\')) { '\\?\UNC\' + $Destination.Substring(2) }
        else { '\\?\' + $Destination }
    try {
        New-Item -ItemType HardLink -Path $linkDestination -Value $linkSource | Out-Null
    } catch {
        throw "Could not link resource '$resolved' to '$Destination': $($_.Exception.Message)"
    }
}
$releasePath = (Resolve-Path -LiteralPath $ReleaseDir).Path
$binaryPath = Join-Path $releasePath 'photo-fusion.exe'
if (-not (Test-Path -LiteralPath $binaryPath)) { throw 'Build photo-fusion.exe first.' }
$version = (Get-Content -LiteralPath (Join-Path $projectDir 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
$packageName = "Photo-Fusion-$version-Windows-x64"
$packageDir = Join-Path $OutputDir $packageName
New-Item -ItemType Directory -Force $packageDir | Out-Null
Copy-Item -LiteralPath $binaryPath -Destination (Join-Path $packageDir 'Photo Fusion.exe') -Force
foreach ($dll in Get-ChildItem -LiteralPath $releasePath -Filter '*.dll' -File) {
    $dllSource = $dll.FullName
    if ($dll.LinkType -eq 'SymbolicLink') { $dllSource = $dll.ResolveLinkTarget($true).FullName }
    if ((Get-Item -LiteralPath $dllSource).Length -eq 0) { throw "Empty runtime DLL: $dllSource" }
    Copy-Item -LiteralPath $dllSource -Destination (Join-Path $packageDir $dll.Name) -Force
}
foreach ($resource in @('models', 'ffmpeg')) {
    $destination = Join-Path $packageDir $resource
    New-Item -ItemType Directory -Force $destination | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $projectDir "src-tauri\resources\$resource") -File |
        Where-Object { $_.Extension -ne '.part' } |
        ForEach-Object { Copy-PortableResource $_.FullName (Join-Path $destination $_.Name) }
}
$mobileSource = Join-Path $projectDir 'src-tauri\resources\mobile'
if (-not (Test-Path -LiteralPath (Join-Path $mobileSource 'fusion-usb.exe'))) { throw 'Build the USB helper with scripts/build-usb.ps1 first.' }
if (-not (Test-Path -LiteralPath (Join-Path $mobileSource 'python\python.exe'))) { throw 'Prepare the pinned USB Python runtime first.' }
Copy-PortableResource $mobileSource (Join-Path $packageDir 'mobile')
$librephotosSource = Join-Path $projectDir 'work\librephotos-build'
if (-not (Test-Path -LiteralPath (Join-Path $librephotosSource 'PHOTO-FUSION-RUNTIME.json'))) { throw 'Prepare official LibrePhotos with scripts/prepare-librephotos.py first.' }
$librephotosDestination = Join-Path $packageDir 'librephotos'
New-Item -ItemType Directory -Force $librephotosDestination | Out-Null
# Standalone creates these process-name hard links at runtime. Copying them as
# regular files duplicates the 318 MB executable eight times in the package.
$librephotosAliases = @('librephotos-captions.exe', 'librephotos-faces.exe', 'librephotos-jobs.exe', 'librephotos-metadata.exe', 'librephotos-similarity.exe', 'librephotos-tags.exe', 'librephotos-thumbnails.exe', 'librephotos-worker.exe')
Get-ChildItem -LiteralPath $librephotosSource | Where-Object { $_.Name -notin $librephotosAliases } | ForEach-Object {
    Copy-PortableResource $_.FullName (Join-Path $librephotosDestination $_.Name)
}
$licenseDir = Join-Path $packageDir 'licenses'
New-Item -ItemType Directory -Force $licenseDir | Out-Null
# Ship the app-local VC runtime so a portable build also works without the
# system-wide Visual C++ Redistributable. Use only Microsoft's redist folder.
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) { throw 'Visual Studio redist files are required for portable packaging.' }
$buildTools = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$crtFolder = Get-ChildItem -LiteralPath (Join-Path $buildTools 'VC\Redist\MSVC') -Directory |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64\Microsoft.VC143.CRT' } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $crtFolder) { throw 'Microsoft x64 VC143 runtime was not found.' }
foreach ($runtime in @('msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')) {
    Copy-Item -LiteralPath (Join-Path $crtFolder $runtime) -Destination $packageDir -Force
}
$redistNotice = Get-ChildItem -LiteralPath (Join-Path $buildTools 'Licenses') -Filter Redist.txt -Recurse -File | Select-Object -First 1
if ($redistNotice) { Copy-Item -LiteralPath $redistNotice.FullName -Destination (Join-Path $licenseDir 'Microsoft-VC-Redist.txt') -Force }
foreach ($document in @('LICENSE', 'THIRD_PARTY_NOTICES.txt', 'FUSION-SOURCES.md')) {
    Copy-Item -LiteralPath (Join-Path $projectDir $document) -Destination $licenseDir -Force
}
Copy-Item -LiteralPath (Join-Path $projectDir 'README-DESKTOP.md') -Destination (Join-Path $packageDir '使用说明.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\DESKTOP-VERIFICATION.md') -Destination (Join-Path $packageDir '验证记录.md') -Force
$usbGuideFolder=Join-Path $packageDir 'docs\fusion'
New-Item -ItemType Directory -Force $usbGuideFolder | Out-Null
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\USB-IMPORT.md') -Destination (Join-Path $usbGuideFolder 'USB-IMPORT.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\LIBREPHOTOS.md') -Destination (Join-Path $usbGuideFolder 'LIBREPHOTOS.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\DESKTOP-INTEGRATION.md') -Destination (Join-Path $usbGuideFolder 'DESKTOP-INTEGRATION.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\LOGIN-COMPAT.md') -Destination (Join-Path $usbGuideFolder 'LOGIN-COMPAT.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\TAG-SMART-ALBUMS.md') -Destination (Join-Path $usbGuideFolder 'TAG-SMART-ALBUMS.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\SIDEBAR-CLEANUP.md') -Destination (Join-Path $usbGuideFolder 'SIDEBAR-CLEANUP.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\LIBRARY-LAYOUT.md') -Destination (Join-Path $usbGuideFolder 'LIBRARY-LAYOUT.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\LOCATION-VIEWS.md') -Destination (Join-Path $usbGuideFolder 'LOCATION-VIEWS.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\NATIVE-LIBREPHOTOS.md') -Destination (Join-Path $usbGuideFolder 'NATIVE-LIBREPHOTOS.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\FILE-JOURNAL-IDENTITY.md') -Destination (Join-Path $usbGuideFolder 'FILE-JOURNAL-IDENTITY.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\ORGANIZE-THEMES.md') -Destination (Join-Path $usbGuideFolder 'ORGANIZE-THEMES.md') -Force
Copy-Item -LiteralPath (Join-Path $projectDir 'docs\fusion\ANDROID-LANGUAGES.md') -Destination (Join-Path $usbGuideFolder 'ANDROID-LANGUAGES.md') -Force
Get-ChildItem -LiteralPath (Join-Path $projectDir 'docs\fusion') -Filter 'LICENSE*' -File |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $licenseDir -Force }
$manifest = Get-ChildItem -LiteralPath $packageDir -Recurse -File | Where-Object { $_.Name -ne 'manifest.json' } | ForEach-Object {
    [pscustomobject]@{
        path = [IO.Path]::GetRelativePath($packageDir, $_.FullName).Replace('\', '/')
        bytes = $_.Length
        sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $packageDir 'manifest.json') -Encoding utf8
Write-Output "Portable application: $packageDir"
