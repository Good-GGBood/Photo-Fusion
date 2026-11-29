---
title: "📱 Mobile"
description: "Development Information regarding the LibrePhotos Mobile App."
sidebar_position: 3
last_modified_at: 2026-10-13
---

The LibrePhotos mobile app lives in [`apps/mobile/`](https://github.com/LibrePhotos/librephotos/tree/dev/apps/mobile). It is an [Expo](https://expo.dev/) (React Native, New Architecture) app for Android and iOS with an offline-first data model: a local SQLite mirror of the library, kept current by delta sync against the backend, plus camera-roll backup. The [app README](https://github.com/LibrePhotos/librephotos/tree/dev/apps/mobile#readme) is the full developer guide, and the design documents are in [`plans/mobile-v2/`](https://github.com/LibrePhotos/librephotos/tree/dev/plans/mobile-v2).

## 🔨 Setup

You need [Node.js](https://nodejs.org/) 24, which is what CI uses.

The app is an npm workspace together with the shared API client in `packages/api-client`, so install once from the repository root. The root `package-lock.json` is the only lockfile:

1. `npm ci` at the repository root
2. `cd apps/mobile`
3. `npx expo start --go` and scan the QR code with Expo Go, or build a development build with `npx expo run:android` / `npx expo run:ios`

The native `android/` and `ios/` folders are not committed. `expo prebuild` generates them from `app.json`.

## ✨ Code Standards

Every pull request that touches `apps/mobile/`, `packages/` or the root `package.json` / `package-lock.json` runs typecheck, lint and the Jest suites in CI. Run the same checks locally before pushing:

```bash
npm run check --workspace apps/mobile
```

Photo Fusion keeps the pinned Leaflet and MarkerCluster distribution scripts as
raw `.js.txt` generator inputs in `assets/maps`. Their original bytes, versions,
licenses and SHA-256 values remain in `SOURCES.json`. Before ESLint runs, the lint
command verifies all six source/license files and checks that the four embedded
strings in `map-assets.generated.ts` match. The verifier also rejects unexpected
files in the vendor directory. Use `scripts/prepare-mobile-map.py` from the Photo
Fusion repository root to regenerate the embedded assets after an intentional
vendor update. Its default generation and `--check` mode work offline from the
committed inputs, without earlier work-directory caches. `--check` never rewrites
output. To refresh pinned inputs, provide both `--leaflet-package` and
`--markercluster-archive`; versions, archive integrity and every file digest are
validated before source files are replaced. Authored application code still uses
the existing strict lint rules.

The mobile lint command rejects warnings as well as errors with
`--max-warnings 0`. Metadata reads use cancellable, account-scoped queries;
refreshing a tag editor preserves the base revision of an edited selection.

### Isolated Photo Fusion Android QA

From the outer Photo Fusion repository root on Windows, reuse the prepared
native cache for JavaScript-only QA builds:

```powershell
./scripts/build-android.ps1 -Offline -SkipPrebuild -Architectures x86_64 -IsolatedQa
```

The QA application is named **Photo Fusion Mobile QA** and has application ID
`local.photofusion.mobile.qa`. It installs alongside `local.photofusion.mobile`.
Its persistent test signing key is kept separately in
`PhotoFusion/mobile-qa-signing` under the build environment's local app-data
directory; its password is protected with Windows DPAPI. Retain these QA signing
files to update the same test installation. Use generated photos and dedicated
test accounts for device checks.

The offline command requires the existing SDK, JDK, dependencies and Gradle
artifacts in the selected tools directory. `-SkipPrebuild` is for changes that
keep the generated native project compatible. QA builds reuse the committed
license inventory; dependency changes require refreshing that inventory before
building. The init script checks the base application ID and adds the QA suffix
before Android variants are finalized, and the builder verifies the resulting
package identity.

The shared API client has its own checks:

```bash
npm run test --workspace packages/api-client
```

## 🌐 Translations

English strings live in `apps/mobile/src/i18n/locales/en.ts`. Other languages fall back to English until translations are added.
