---
title: Photo Fusion backup access and settings
---

import Since from '@site/src/components/Since';

<Since version="1.5.0" />

Photo Fusion Android 0.6.21 uses the computer's upload permission. A read-only account can browse its library; backup is paused while selected albums and queued originals remain intact. You can turn existing backup off and keep local Wi-Fi/charging preferences.

Foreground, manual and headless background runs use the same durable queue. The app verifies the account with the current computer before sending originals. Connection, permission and backup-toggle changes cancel that upload. Checks at asynchronous boundaries reject late file reads and progress callbacks. Pausing does not charge failed attempts; a later authorized run uses server-confirmed offsets. Bytes already transmitted cannot be recalled, and the computer continues to authorize each chunk and completion request.

Manage mobile accounts, passwords and allowed libraries in Photo Fusion on the computer under Settings → Mobile connection. Manage AI models and analysis in the computer's Smart library → Jobs. The phone's Settings page explains those locations; Profile → Computer analysis jobs shows read-only jobs for allowed libraries. Theme, language, thumbnail cache, backup preferences and local reminders remain on the phone.

Emulator and component checks do not establish physical-device background or battery-policy behavior. See the versioned verification report for the actual scope.
