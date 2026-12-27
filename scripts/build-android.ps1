param(
    [string]$Tools = 'D:/PhotoFusion/work/android',
    [string]$Architectures = 'arm64-v8a,x86_64',
    [switch]$SkipPrebuild,
    [switch]$Offline,
    [switch]$IsolatedQa
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$sourceRoot = Join-Path $Tools 'source'
$env:JAVA_HOME = "$Tools/jdk"
$env:ANDROID_HOME = "$Tools/sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:ANDROID_USER_HOME = "$Tools/android-user"
$env:GRADLE_USER_HOME = "$Tools/gradle"
$env:EXPO_NO_TELEMETRY = '1'
$env:NODE_ENV = 'production'
$env:CI = '1'
$env:Path = "$env:JAVA_HOME/bin;$env:Path"
if ($env:HTTPS_PROXY) {
    $networkProxy = [uri]$env:HTTPS_PROXY
    $env:JAVA_TOOL_OPTIONS = "-Dhttps.proxyHost=$($networkProxy.Host) -Dhttps.proxyPort=$($networkProxy.Port) -Dhttp.proxyHost=$($networkProxy.Host) -Dhttp.proxyPort=$($networkProxy.Port)"
}
# Windows CMake has a short command/path limit. Build a disposable ASCII-path
# mirror; the checked-in sources and the single lockfile stay authoritative.
New-Item -ItemType Directory -Force -Path $sourceRoot | Out-Null
robocopy "$repoRoot/mobile-client" $sourceRoot package.json package-lock.json LICENSE /R:1 /W:1 /NFL /NDL /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw 'Source root copy failed' }
robocopy "$repoRoot/mobile-client/apps/mobile" "$sourceRoot/apps/mobile" /E /XD node_modules android ios .expo /XF *.log /R:1 /W:1 /NFL /NDL /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw 'Mobile source copy failed' }
robocopy "$repoRoot/mobile-client/packages" "$sourceRoot/packages" /E /XD node_modules /R:1 /W:1 /NFL /NDL /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw 'API source copy failed' }
if (!(Test-Path "$sourceRoot/node_modules/expo/package.json") -or !(Test-Path "$sourceRoot/node_modules/react-native-webview/package.json")) {
    npm.cmd ci --prefix $sourceRoot --cache "$Tools/npm-cache" --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
}
node "$repoRoot/mobile-client/scripts/patch-background-task.cjs" $sourceRoot
if ($LASTEXITCODE -ne 0) { throw 'Pinned background scheduler patch failed' }
if (!$IsolatedQa) {
    node "$PSScriptRoot/collect-android-licenses.mjs" $sourceRoot
    if ($LASTEXITCODE -ne 0) { throw 'License inventory failed' }
}
Copy-Item -LiteralPath "$repoRoot/mobile-client/apps/mobile/src/features/fusion/licenses.generated.json" -Destination "$sourceRoot/apps/mobile/src/features/fusion/licenses.generated.json"
$signingFolder = if ($IsolatedQa) { 'PhotoFusion/mobile-qa-signing' } else { 'PhotoFusion/mobile-signing' }
$signingRoot = Join-Path $env:LOCALAPPDATA $signingFolder
New-Item -ItemType Directory -Force -Path $signingRoot | Out-Null
$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $signingRoot /inheritance:r /grant:r "*${currentSid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
$keyFile = Join-Path $signingRoot 'photo-fusion-mobile.jks'
$passwordFile = Join-Path $signingRoot 'password.dpapi'
if ((Test-Path $keyFile) -ne (Test-Path $passwordFile)) { throw 'Incomplete signing key. Do not overwrite existing keys.' }
if (!(Test-Path $keyFile)) {
    $password = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    $password | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $passwordFile
    $env:FUSION_KEY_PASSWORD = $password
    $distinguishedName = if ($IsolatedQa) { 'CN=Photo Fusion QA Mobile, OU=Isolated QA, O=Photo Fusion' } else { 'CN=Photo Fusion Mobile, OU=Local Development, O=Photo Fusion' }
    & "$env:JAVA_HOME/bin/keytool.exe" -genkeypair -keystore $keyFile -alias 'photo-fusion-mobile' -keyalg RSA -keysize 3072 -validity 10000 -dname $distinguishedName -storepass:env FUSION_KEY_PASSWORD -keypass:env FUSION_KEY_PASSWORD
    if ($LASTEXITCODE -ne 0) { throw 'Key generation failed' }
} else {
    $securePassword = (Get-Content -LiteralPath $passwordFile -Raw).Trim() | ConvertTo-SecureString
    $password = [System.Net.NetworkCredential]::new('', $securePassword).Password
}
$env:ORG_GRADLE_PROJECT_FUSION_STORE_FILE = $keyFile.Replace('\', '/')
$env:ORG_GRADLE_PROJECT_FUSION_STORE_PASSWORD = $password
Set-Location "$sourceRoot/apps/mobile"
if (!$SkipPrebuild) {
    npx.cmd expo prebuild --platform android --no-install
    if ($LASTEXITCODE -ne 0) { throw 'Expo prebuild failed' }
} else {
    # JS-only fixes reuse native compilation, but APK identity must still match app.json.
    $appSpec = Get-Content -LiteralPath 'app.json' -Raw | ConvertFrom-Json
    $releaseName = [string]$appSpec.expo.version
    $releaseCode = [int]$appSpec.expo.android.versionCode
    if ($releaseName -notmatch '^\d+\.\d+\.\d+$' -or $releaseCode -lt 1) { throw 'Invalid Android release identity' }
    $gradleFile = Join-Path (Get-Location) 'android/app/build.gradle'
    $gradleText = [System.IO.File]::ReadAllText($gradleFile)
    if ($gradleText -notmatch 'versionCode\s+\d+' -or $gradleText -notmatch 'versionName\s+"[^"\r\n]+"') { throw 'Android version fields not found; run prebuild' }
    $updatedText = $gradleText -replace 'versionCode\s+\d+', ('versionCode ' + $releaseCode)
    $updatedText = $updatedText -replace 'versionName\s+"[^"\r\n]+"', ('versionName "' + $releaseName + '"')
    if ($updatedText -cne $gradleText) { [System.IO.File]::WriteAllText($gradleFile, $updatedText, [System.Text.UTF8Encoding]::new($false)) }
}
'sdk.dir=' + $env:ANDROID_HOME.Replace('\', '/') | Set-Content -LiteralPath android/local.properties -Encoding ascii
$appSpec = Get-Content -LiteralPath 'app.json' -Raw | ConvertFrom-Json
$label = [string]$appSpec.expo.name
if ($IsolatedQa) { $label += ' QA' }
$escapedLabel = [System.Security.SecurityElement]::Escape($label)
node "$repoRoot/mobile-client/scripts/install-android-media.cjs" $sourceRoot
if ($LASTEXITCODE -ne 0) { throw 'Android media date integration failed' }
node "$repoRoot/mobile-client/scripts/install-android-tls.cjs" $sourceRoot
if ($LASTEXITCODE -ne 0) { throw 'Secure Android networking integration failed' }
$stringsFile = Join-Path (Get-Location) 'android/app/src/main/res/values/strings.xml'
$strings = [System.IO.File]::ReadAllText($stringsFile)
$labelPattern = '<string name="app_name">[^<]*</string>'
if ([regex]::Matches($strings, $labelPattern).Count -ne 1) { throw 'Expected one Android app_name resource' }
$newStrings = [regex]::Replace($strings, $labelPattern, ('<string name="app_name">' + $escapedLabel + '</string>'))
if ($newStrings -cne $strings) { [System.IO.File]::WriteAllText($stringsFile, $newStrings, [System.Text.UTF8Encoding]::new($false)) }
Set-Location android
try {
    $toolchainArgs = @()
    $offlineArgs = @()
    if ($Offline) { $offlineArgs = @('--offline') }
    $qaArgs = @()
    if ($IsolatedQa) { $qaArgs = @('--init-script', "$PSScriptRoot/android-isolated-qa.init.gradle", '-PphotoFusionIsolatedQa=true') }
    # On Android 11 ARM translation, SoLoader probes the x86_64 APK directory.
    # Extract the ARM-only QA libraries at install time so the loader uses nativeLibraryDir.
    if ($IsolatedQa -and $Architectures -eq 'arm64-v8a') { $qaArgs += '-Pexpo.useLegacyPackaging=true' }
    if (Test-Path "$Tools/jdk17/bin/java.exe") {
        $toolchainArgs = @("-Porg.gradle.java.installations.paths=$Tools/jdk17", '-Porg.gradle.java.installations.auto-download=false')
    }
    # Gradle 9.3.1's native file watcher crashed in gradle-fileevents.dll on this
    # Windows host. A release build needs no continuous filesystem watcher.
    & ./gradlew.bat app:assembleRelease --init-script "$PSScriptRoot/android-repositories.init.gradle" --no-daemon --no-watch-fs --console=plain --max-workers=2 @toolchainArgs @offlineArgs @qaArgs "-PreactNativeArchitectures=$Architectures" '-Dorg.gradle.jvmargs=-Xmx3072m -XX:MaxMetaspaceSize=768m' '-Dorg.gradle.parallel=false' '-Pkotlin.compiler.execution.strategy=in-process'
    if ($LASTEXITCODE -ne 0) { throw 'Android release build failed' }
    if ($IsolatedQa) {
        $metadata = Get-Content -LiteralPath 'app/build/outputs/apk/release/output-metadata.json' -Raw | ConvertFrom-Json
        if ($metadata.applicationId -ne 'local.photofusion.mobile.qa') { throw 'Isolated QA package identity does not match' }
    }
} finally {
    Remove-Item Env:ORG_GRADLE_PROJECT_FUSION_STORE_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:FUSION_KEY_PASSWORD -ErrorAction SilentlyContinue
}
