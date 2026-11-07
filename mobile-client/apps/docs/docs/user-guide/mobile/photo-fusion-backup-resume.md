---
title: Photo Fusion backup recovery
---

# Photo Fusion backup recovery

<Since version="1.5.0" /> Photo Fusion Android 0.6.18 with desktop 0.28.0.

Select albums in **Backup** or use **Back up now**. Selected videos are queued too; their originals are read and checked only after backup and network/power conditions allow it. Unselected and excluded albums remain outside the backup selection.

The desktop confirms blocks up to 2 MiB and remembers the received position. Reopen an interrupted app or restore the computer service to resume the same original with the same account and upload library. An unconfirmed block can be sent again. **Retry failed uploads** starts another attempt immediately; existing scheduled retries still apply. Android force stop requires reopening the app.

The original checksum is checked before transmission and again before completion. A changed source, revoked access or changed destination cannot reuse a different upload. The existing uploader validates and imports the original into the desktop library. Recovering a lost completion response does not create another original. If completion cannot be safely recovered, inspect the task on the computer before retrying.

This is a Photo Fusion adapter, not a TUS server. Older LibrePhotos servers without the adapter retain whole-file uploads. Physical phone background restrictions and original-resource export require separate verification.
