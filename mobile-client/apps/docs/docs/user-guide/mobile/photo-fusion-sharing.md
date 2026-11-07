---
title: Photo Fusion sharing
---

# Photo Fusion sharing

This documents the Photo Fusion fork, desktop 0.22.0 and Android 0.6.15. It does not describe an upstream LibrePhotos release.

The computer owns the catalog and phone accounts. Enable sharing separately in **Settings → Phone connection → Account permissions**. Existing accounts have sharing disabled until explicitly enabled. Desktop browsing and sharing management need no additional LibrePhotos login.

Select photos and choose Share, or open a native album and choose Share this album. Preview before confirming. Choose an invited phone account or a link, an expiry, an optional link password, and which metadata and original downloads to allow. Metadata and original downloads default off. Native album shares follow the original album's members; selected-photo shares keep the original selection.

Open **Sharing** to browse incoming shares and manage outgoing shares. Incoming shares use a separate read-only gallery; they do not grant normal access to the source library or copy its photos into the recipient's mirror. Revocation, expired access, removed account/library permissions, hidden photos and trash close further media requests. Replacing a link never reactivates its predecessor. An expired share needs a new expiry; changing its link alone does not extend it.

Guests open the Photo Fusion share page, enter a share password or sign in as the invited phone account when required, and view the bounded gallery. The page defaults to Chinese and can switch to English. Desktop and phone viewers open this page for permitted original downloads; protected access must be verified in the browser too. Downloaded originals may contain private metadata. Video and motion previews use the computer's existing durable job queue and remove embedded metadata without changing originals. Codec coverage remains a separate integration task.

Sharing requires the computer service and reachable networking. The app does not keep incoming shares as an offline photo library. The computer cannot retract content already viewed or downloaded.

Android logout completes locally even when the computer is offline. Existing per-connection libraries and backup queues remain. A best-effort old-token revocation cannot overwrite or log out a later session. Actual physical-phone background and lock-screen acceptance remains separate from emulator checks.
