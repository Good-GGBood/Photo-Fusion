# Windows companion startup in Photo Fusion 0.66.7

## Diagnosis

The 0.66.6 isolated theme test folder contained the desktop executable and models but lacked the phone and smart-gallery services. The old lookup selected a separately installed LibrePhotos 1.4.0. The standalone backup command tried to load Photo Fusion's Django settings and failed with `ModuleNotFoundError` for `fusion_settings`. The message box described the failed startup step. No service database had yet been created in the affected profile. The diagnostic was in the parent service log `mobile-connect/librephotos.log`.

## Repair and scope

- The mobile service launcher and installed status now resolve only the packaged companion beside the application. Before spawning it, the launcher checks the executable, compatibility marker, settings, middleware and essential host modules. Missing or empty entries produce an actionable error and cancel background retries. A deliberate start checks the files again.
- LibrePhotos continues to own the migration, backup and retention policy. Recovery does not require deleting a database, resetting credentials, or copying files into a separate LibrePhotos installation.
- Keep the complete portable folder together. For a second isolated QA instance, provision the service tree too. Use the existing `smoke_standalone.app_environment` and `free_ports` helpers for the seven background service port settings on the isolated process. This avoids collisions with a running hotspot instance. Production network preferences remain unchanged.

## Verification

1. The repaired 0.66.6 test directory was checked against the verified portable manifest. It opened the 21-item fixture through the bundled service. The loopback readiness check returned HTTP 200 and SQLite integrity checks passed. The existing hotspot listener stayed up.
2. The Rust resolver test exercised an empty bundle, a standalone executable without the settings module, misplaced settings, a complete bundle and each missing or empty required file.
3. Run `python -B scripts/test-librephotos-backup.py --runtime "<portable folder>/librephotos"` on Windows. It uses an empty temporary photo folder and a new SQLite fixture. The bundled command created a backup before upgrading from one applied migration to 263. A restored copy kept the test record and passed SQLite integrity checks. A second startup check left the single backup intact.
4. Desktop views, startup, fusion and cloud tests passed 41 cases. The theme rail passed all 16 browser cases. The backup check uses a synthetic database and does not exercise a personal library or a physical handset.
