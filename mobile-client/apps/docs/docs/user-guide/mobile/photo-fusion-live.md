---
title: Photo Fusion Live Photos
---

# Photo Fusion Live Photos

This describes the Photo Fusion fork, desktop 0.26.0 and Android 0.6.16. It is not an upstream LibrePhotos release.

Open a photo in your connected library. When the computer has confirmed an embedded clip or a paired Apple video, **Play Live Photo** appears above the photo. Tap it to play once. **Back to photo**, the end of the clip, opening photo information, moving to another photo or leaving the viewer returns to the still photo. Going to the background stops the clip; returning does not start it again automatically. Chinese and English controls follow the app language.

The viewer uses the computer's authenticated embedded-media endpoint and the existing native video player. Before playing, it rechecks the photo through the existing API client, which refreshes an access token that is close to expiry; it then reads the current media credentials. It does not download the full motion JPEG to discover its video on the phone. The computer must be running and reachable. If playback fails, the still photo remains available with **Retry Live Photo**. Retry is explicit; it does not endlessly restart the clip.

Android JPEG motion clips and Apple image/MOV pairs use the same library resource contract. The separate Apple video is not a second timeline item after pairing. Newly uploaded resources are parsed by the computer's media task; older uploads can be repaired in **Smart library → Tasks** on the desktop. Missing companion resources cannot be recreated from a still JPEG. Camera codec support and physical-device export/backup coverage are separate from the viewer controls.
