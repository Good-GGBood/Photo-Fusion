---
title: Photo Fusion shared task history and search refresh
---

# Photo Fusion shared task history and search refresh

Photo Fusion fork release: Android 0.6.26 with Windows 0.49.0. These are fork release numbers, not upstream LibrePhotos releases.

**What's new for you:**

- **Search** has **Refresh search**. Re-run the same keyword after the computer finishes analysis, or submit your latest text with the keyboard search key. A failed refresh identifies previously loaded results; offline search reads only the mobile mirror.
- Open **Computer analysis jobs** in Profile to read the computer's existing tasks, 20 per page. Open **Task details** for progress, the task identifier and errors, 25 per page. Starting or cancelling analysis remains on the computer.
- Task types, states and controls follow the app's Chinese/English and theme settings. Diagnostic text returned by the computer remains in its original language.
- Paging retains the current batch of tasks. Refresh returns to the latest batch. Switching server or account also replaces query observers, preventing old requests from updating the current account.

**After you update:**

Install the signed APK over the previous build. Retain its app data. No additional model, index or queue is installed. Old servers remain supported; optional task metadata may be absent and older full error responses are displayed in bounded pages. Large immutable legacy JSON still has a SQLite parsing cost.

This release's evidence distinguishes shared-client/component tests, generated SQLite/WAL and native tests, actual emulator upgrades, and opening the final Windows executable. Generated test errors and solid-colour photos do not prove natural-photo relevance, physical-device background backup or full native desktop UI acceptance.

The Windows companion also stops repeatedly creating completed scene jobs for scan progress, timestamps or captions. Actual visual-source or scope/model changes still refresh scenes. Existing history is retained; one derived source generation/counter lives in the original catalog.
