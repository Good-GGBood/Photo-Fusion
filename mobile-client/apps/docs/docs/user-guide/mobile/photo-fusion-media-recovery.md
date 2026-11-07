---
title: Photo Fusion media recovery
---

# Photo Fusion media recovery

<Since version="1.5.0" /> Photo Fusion Android 0.6.17 adaptation.

Photos keep their immediate cached preview. If a remote image fails, use **Retry loading**. The existing authenticated API client renews a token near expiry and checks that the photo is still accessible before loading again. Temporary network errors keep your login and backup queue.

The current remote video checks access before creating its native player. A background credential refresh does not restart an already playing video. After a playback failure use **Retry loading**. Going to the background releases playback; return and choose **Resume video**. A retry asks the native player to seek to the recorded position. Paging away or closing the viewer cancels pending preparation.

The viewer uses the existing Expo SDK57 image and video components. It does not create another library or authentication service. Device-specific codecs, physical phone background backup and original-resource export require their separate checks.
