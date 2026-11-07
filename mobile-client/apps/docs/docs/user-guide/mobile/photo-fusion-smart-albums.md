---
sidebar_position: 6
---

# Photo Fusion rule smart albums and Events

This page documents the Photo Fusion fork, desktop 0.20.0 and Android 0.6.13. It does not describe an upstream LibrePhotos release.

Open **Albums → Rule smart albums** to view the computer's saved rule albums, their original conditions and matching photos. Create or edit conditions in the computer **Library**. Both clients read the same native rule engine and photo catalog. A changed rule, photo catalog or permission invalidates existing pagination; choose **Refresh results**.

Previously opened results are cached separately for each computer, account and album. Offline results show their saved time. They are a snapshot rather than a new calculation, and do not allow continuing an expired page. The cache retains up to 1,000 rule definitions and the first 1,000 loaded photos per album; full originals are not downloaded by this feature. The existing thumbnail disk cache is used for images that were already viewed.

**Albums → Events** displays Events generated and saved in the computer Organizing Center. The native collection remains the source of its title and membership. Hidden or trashed photos and inaccessible libraries are excluded. The app does not run another event generator or create another indexed photo directory.

Chinese and English are bundled and both screens follow the selected theme. Face synchronization and scene classification remain separate items in the Photo Fusion integration checklist. Final APK emulator checks and Windows validation are recorded separately from component tests; physical-phone background behavior is not established by those checks.

Each computer address and account uses its own SQLite mirror, durable queues and backup configuration. The first connection after upgrade retains the legacy database and its queued work, while rebuilding its disposable mirror once. Other connections seed their own database and configure backup independently. Switching back preserves the original connection’s queues. Old workers stop before switching and requests remain bound to their original destination.
