---
title: Photo Fusion photo actions
---

import Since from '@site/src/components/Since';

<Since version="1.5.0" />

Photo Fusion Android 0.6.20 adaptation of the pinned LibrePhotos client.

Photo editing, deletion/restoration and sharing use independent permissions from the computer. Read-only accounts keep browsing and metadata navigation. The viewer and selection toolbar hide unavailable actions, while every offline mutation also rechecks the current computer/user capability cache before changing SQLite or adding an outbox entry. Existing queued intent is retained.

The viewer uses Photo Fusion's existing scoped sharing preview and confirmation dialog. It does not publish an owner gallery or copy an authenticated thumbnail URL. Directory-album membership remains managed by the computer. Chinese and English remain available offline.
