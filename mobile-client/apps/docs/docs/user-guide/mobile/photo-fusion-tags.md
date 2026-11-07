---
sidebar_position: 5
---

# Photo Fusion photo tags

This page documents the Photo Fusion fork, desktop 0.19.0 and Android 0.6.12. It does not describe an upstream LibrePhotos release.

Open a photo in the Android app, expand its information and choose **Photo tags → Edit tags**. Select existing tags, search for a tag, or enter a name. An existing exact name is reused; a new name creates a tag in the photo's computer library. Removing a tag here unlinks only this photo and keeps the tag and other photos.

After reading a photo's tags online, you can edit them offline. The app saves changes locally before syncing to the same computer and account. The computer checks the photo identity, original tags and editing permission. A successfully committed request keeps its receipt across retries and server restarts.

If tags changed on the computer, open **Profile → Sync status**. Keep the computer tags and cancel the local task, or read the latest tags and confirm a new edit. Replacing a photo or tag prevents an old offline task from being applied to the new object. Tasks from another connection hide their contents and can only be dismissed locally until you return to the original connection.

The app supports Chinese and English and follows its current theme. Global tag administration and rule-based smart albums remain separate work in the Photo Fusion integration checklist. Physical-phone background behaviour is not established by the emulator checks.
