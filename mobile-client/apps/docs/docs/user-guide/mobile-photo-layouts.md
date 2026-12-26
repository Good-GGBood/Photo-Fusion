# Photo layouts and colors in Photo Fusion

These features are available in the Photo Fusion Android 0.6.37 QA build and the Windows 0.66.5 preview.

## Use the phone without an account

Starting in Photo Fusion Android QA 0.6.38, opening the app while signed out opens the **Photos** tab with your device library. Choose **Allow photo access** to browse the photos and videos your system lets Photo Fusion see. You can limit or revoke access in system settings. This view uses the phone's media library. It does not open a computer mirror, upload files, discover computers or start a backup while signed out. Cloud-only media may be unavailable offline.

Switch between **Photos** and **Albums**. Search the current collection by filename or date (for example, 2026-11). Tap to open an item, swipe between items, and pinch or double tap a photo to zoom. The layout control and **Profile** let you change the view and theme without signing in.

In Photo Fusion Android QA 0.6.39, the **Photos** tab starts with **All photos**, the item count, layout and search controls. Choose **Profile → Connect** to sign in when you need computer albums, synced edits, maps or backups. Return to **On this phone** to cancel the login. Existing sessions still open the computer gallery. **Profile → On this phone** also opens the device view while signed in. This shortcut keeps your account and its sync settings active. Choose **Profile → Back to library** to return. Log out from the computer gallery's **Profile** for local-only use.

## Send photos to another Android app

In Photo Fusion Android QA 0.6.44, touch and hold a picture, tap any others you want and choose **Send**. You can also tap the paper plane while viewing one picture. Pick an app from the Android share sheet, then choose the recipient and confirm in that app. WeChat and QQ appear if the installed version accepts the selection. The receiving app may limit how many pictures it accepts or compress them.

Device photos work without signing in. Computer photos require the account's sharing permission and a connection for originals that are only on the computer. **Send** hands off copies of the original images, including any embedded location data. The separate link sharing action remains available for authorized accounts.

Send up to 100 supported still images totaling at most 512 MiB per batch, subject to free space. Videos are excluded. If any photo cannot be prepared, the whole batch stops before the chooser opens. You can cancel during preparation or dismiss the chooser. Temporary files are private to the app and scheduled for cleanup after an hour, with overdue files removed on the next launch.

The Android implementation uses the [system share sheet](https://developer.android.com/training/sharing/send) with single or multiple read-only URIs from the file provider bundled with Expo SDK 57 (expo-file-system 57.0.7).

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
