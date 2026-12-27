# Photo layouts and colors in Photo Fusion

These features are available in the Photo Fusion Android 0.6.37 QA build and the Windows 0.66.5 preview.

## Use the phone without an account

Starting in Photo Fusion Android QA 0.6.38, opening the app while signed out opens the **Photos** tab with your device library. Choose **Allow photo access** to browse the photos and videos your system lets Photo Fusion see. You can limit or revoke access in system settings. This view uses the phone's media library. It does not open a computer mirror, upload files, discover computers or start a backup while signed out. Cloud-only media may be unavailable offline.

Switch between **Photos** and **Albums**. Search the current collection by filename or date (for example, 2026-11). Tap to open an item, swipe between items, and pinch or double tap a photo to zoom. The layout control and **Profile** let you change the view and theme without signing in.

In Photo Fusion Android QA 0.6.39, the **Photos** tab starts with **All photos**, the item count, layout and search controls. Choose **Profile → Connect** to sign in when you need computer albums, synced edits or backups. Return to **On this phone** to cancel the login. Existing sessions still open the computer gallery. **Profile → On this phone** also opens the device view while signed in. This shortcut keeps your account and its sync settings active. Choose **Profile → Back to library** to return. Log out from the computer gallery's **Profile** for local-only use.

## Scan the computer QR code

Photo Fusion Windows 0.67.1 and Android QA 0.6.46 support QR connections. In **Settings → Phone connection**, enable phone access and select a LAN or hotspot address. The computer displays a QR code when a usable address and its verification code are available. Keep both devices on the same network.

On Android, open **Profile → Connect → Scan QR code**. Point the camera at your own computer. For a screenshot, choose **From image** and select the picture in the Android file picker. Camera access is requested only for live scanning. The app reads the code locally. It contains the computer address and public verification code, without a password or login token.

Check the selected computer, enter your account and password, then tap **Sign in**. On first use, compare all five groups on the phone with the code on your computer. Cancel if they differ. Scanning a different code clears the password. If the computer address changes, scan its current code again. Automatic discovery and manual entry are still available. File delivery uses its own separate setup.

## Send photos, videos and Motion Photos

In Photo Fusion Android QA 0.6.45, touch and hold an item in **Photos** or an album. Tap more pictures or videos in the order you want and choose **Send**. You can also tap the paper plane in the viewer. Select an app on the Android share sheet and confirm the recipient in that app. WeChat and QQ appear when the installed version accepts the selection. If a target does not accept mixed media, send photos and videos separately.

For selections containing images, the **Motion** checkbox sits next to the send button. It starts unchecked and resets after sending or changing the selection. Tap **Send** directly to share a Motion Photo as a still without the clip or its audio. Separately selected videos keep their sound. Check **Motion** before sending to include motion and any recorded sound. A receiving app may show just the still image or compress the file.

The app recognizes embedded JPEG motion clips and HEIC or AVIF motion video boxes. It preserves supported embedded Motion Photos when motion is enabled. For a computer photo explicitly paired with a clip, it combines a JPEG and MP4 as one Android Motion Photo. Other compatible pairs are handed off as separate files. Independently listed device photos and videos are not paired by filename. Select both files to send both.

Device media works without signing in. Computer originals require a connection and sharing permission. **Send** shares file copies that may include embedded location data. Private link sharing remains separate. Select up to 100 items with at most 512 MiB of input media, subject to free space. The receiving app may impose lower limits. If preparation fails, the chooser stays closed. You can cancel during preparation or dismiss the chooser. The app schedules private temporary files for cleanup after one hour and removes overdue files the next time it runs.

This build uses the [Android share sheet](https://developer.android.com/training/sharing/send), the [Motion Photo 1.0 format](https://developer.android.com/media/platform/motion-photo-format) and the file provider bundled with Expo SDK 57 (expo-file-system 57.0.7).

## Browse photos

In Photo Fusion Android QA 0.6.41, tap the layout icon beside **Photos**. Choose **Sort by date taken** or **Sort by date added**, then **Ascending** (oldest first) or **Descending** (newest first). Tap outside to close. The timeline and device library remember their sort choices separately. Day headings and swipes in the viewer follow the selected order. In an album, **Album order** restores the original sequence.

**Filter** shows only photos, videos or, for a connected library, favorites. Choose **All items** to clear the filter. A dot on the layout icon indicates an active filter. Reopening the app clears filters. These choices only change the display.

The computer library uses the date the item was added to that library. Android uses the time the system indexed the item. Older local mirror entries fall back to their creation date until the next scan supplies the added date. Use **Sort by date added** to include computer photos without a capture date.

In Android QA 0.6.42, the sorting, **View** and **Filter** menus open as compact panels. They expand for larger system text sizes and allow scrolling on short screens. Open **View** to change the layout. Choose **Tiles** for a compact square grid or **Cards** for file names and capture information. **Justified** fits photos into rows using their proportions. **Masonry** combines tall and wide photos in columns. Use **Thumbnail size** to change density. The app remembers these choices and applies them to albums and filtered grids too.

File names are supplied by Photo Fusion during sync. Photos saved before the upgrade may show the location or media type until their metadata next syncs. In Android QA 0.6.43, the connected **Photos** tab no longer has a shortcut row below the title. Tap any photo to open the viewer with its thumbnail strip. Tap the image to show hidden controls.

## Find photos on the map

Tap **Map** in **Photos**. Only photos with coordinates that the computer makes available to this account appear. The map uses Leaflet and requests map tiles from OpenStreetMap over the internet. The selected area determines which tiles are requested. A bundled [Natural Earth land overview](https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/) provides broad geographic context while online tiles load or when a hotspot has no internet. At close zoom, street details require internet access. The phone still needs access to the computer to fetch the photo locations. The app does not need live phone location permission. Use **Places** to search the location names or coordinates and browse the photo groups even when the background tiles fail. Tap a group and then a thumbnail to browse within that location.

## Choose a theme

Open **Profile → Settings → Theme** on the phone or **Settings → General → Appearance** on Windows. Each illustrated option pairs a layout with a distinct way of framing your photos.

| Theme | Photo view |
| --- | --- |
| Celadon Gallery | Framed tiles. In a three-column phone grid, the first three images form a large print with two smaller companions. |
| Apricot Journal | Paper prints with tape and captions. |
| Tide Film | Justified rows with numbered frames and film perforations. |
| Wisteria Sky | Rounded masonry columns with a moonlit header. |

On the phone each theme remembers its own layout and density. System, Light and Dark keep the original shared layout. Day counts reflect the photos loaded so far. On Windows, choosing a theme preview applies its suggested grid. You can then change the grid in settings. If you already had a custom theme selected before updating, click its preview again to apply the new layout.

These decorations only affect browsing. The viewer keeps a neutral black background for photo inspection and the originals stay unchanged.

## Photo maps in Android 0.6.50 QA and Windows 0.67.3

Open the map in Photos or an album. On Android, allow access to embedded photo locations when prompted. Local maps work without signing in. Photos need location information to appear as pins.

Open **Offline maps** on the map and search by Chinese place name or area code. Choose a regional overview for broad coverage, or centre streets for detail near the listed centre. You can also pan to a different location and download the streets around the current map centre. The initial map includes a broad overview of China and a detailed sample around West Lake in Hangzhou.

Confirm a download while online. Returning to the manager lets you resume, update or remove a pack. Downloads connect directly to Protomaps, which can infer the area and see your IP address. Existing packs remain usable during updates.

To move maps between devices, export a pack, copy the .pmtiles file and import it on the other device. Use an intact Photo Fusion export of at most 96 MiB. The app does not automatically sync these files. A map pack contains map tiles and area information, without photos, photo markers or account credentials.

On Android, **Native map** opens the local MapLibre viewer for the current area. Open a downloaded area with **View** before switching to the native view. Tap a marker to return to the gallery. The previous AMap integration and its key prompts have been removed. Existing Protomaps nearby tiles remain in the embedded map.
