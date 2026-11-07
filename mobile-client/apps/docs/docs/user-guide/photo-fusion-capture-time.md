import Since from '@site/src/components/Since';

# Photo Fusion capture time
<Since version="1.5.0" />

In photo details, use **Edit date and time**. Enter the wall clock in the computer’s timezone. An optional UTC offset identifies an instant, and is required for a repeated daylight-saving hour. The phone timezone does not change the saved input. Invalid calendar dates and skipped daylight-saving times are rejected.

The original photo/video file and filesystem dates stay unchanged. A manual override survives rescans; **Restore latest scanned capture time** removes it and uses the latest source value, which may be unknown. Already synced time snapshots can be edited offline. Changes stay queued until the computer confirms them. A conflict stays in sync review: connect, re-edit against the latest computer value, then confirm again. Editing requires the computer account’s edit permission. Saved Event membership is not silently regrouped after a date edit.
