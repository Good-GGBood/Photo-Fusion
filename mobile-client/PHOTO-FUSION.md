# Photo Fusion Mobile 0.6.2 Android preview

Editable fork of the official LibrePhotos monorepo, pinned in PHOTO-FUSION-UPSTREAM.json.
The native desktop companion is LibrePhotos 1.4.0 Windows standalone. MIT license retained.

0.6.2 bundles complete Simplified Chinese and English UI resources using the existing
i18next/react-i18next setup. Chinese is the default; an explicit choice persists locally
and is restored before rendering. Switch from the welcome page or Profile → Settings → Language.
79 base Chinese entries reuse the pinned web translation; the fork completes and adapts
the remaining mobile UI. See `docs/fusion/ANDROID-LANGUAGES.md` in the delivery source package.

Changed mobile areas: app identity, explicit LAN HTTP configuration, a Chinese first-use
screen, login entry, an unguarded `fusion-transfer` route, DocumentPicker and incremental
SHA-256 original-file transfer. First-use screens do not require an account or SQLite mirror.
No upstream account browsing, sync database or backup implementation was replaced.

Install dependencies from this monorepo root (`npm ci`), then:

```
npm run check --workspace apps/mobile
cd apps/mobile
npx expo start
npx expo prebuild --platform android
npx expo run:android
```

Android native builds require an Android SDK/JDK environment. On macOS, Xcode and
signing are required for `expo prebuild --platform ios` / `expo run:ios` and distribution.
The repository's `../scripts/build-android.ps1` creates a standalone signed release APK
from an ASCII-path working mirror. It uses the pinned npm lockfile and Expo prebuild,
JDK 21, SDK 36, NDK 27.1.12297006 and the generated Gradle wrapper. The signing key is
persistent under `%LOCALAPPDATA%/PhotoFusion/mobile-signing` with a restricted ACL;
the password is DPAPI-protected, then passed to Gradle in process environment variables.
Preserve that key and password file for updates; neither is shipped in source or APK archives.
By default the build includes arm64-v8a and x86_64. No Expo account, hosted build service,
Metro server or Expo Go is required to run the resulting APK. Native verification results
are recorded separately; a build alone is not evidence of device compatibility.

An Expo export is a JavaScript bundle, not an APK/IPA. No official LibrePhotos Mobile
store release is claimed. See apps/docs/docs/user-guide/mobile/photo-fusion-transfer.md
for original-resource scope, retries, limits and device testing still required.
