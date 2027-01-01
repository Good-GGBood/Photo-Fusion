# Photo layouts and colors in Photo Fusion

These features are available in the Photo Fusion Android 0.6.37 QA build and the Windows 0.66.5 preview.

## Use the phone without an account

Starting in Photo Fusion Android QA 0.6.38, opening the app while signed out opens the **Photos** tab with your device library. Choose **Allow photo access** to browse the photos and videos your system lets Photo Fusion see. You can limit or revoke access in system settings. This view uses the phone's media library. It does not open a computer mirror, upload files, discover computers or start a backup while signed out. Cloud-only media may be unavailable offline.

Photo Fusion Android 0.6.76 QA keeps **Photos**, **Albums**, **Search** and **Profile** visible before and after you sign in. Open **Profile → Backup** to choose albums and review uploads. If you are signed out, this page explains how to connect. Older backup links still work. Use the gear in **Profile** to change your theme or language. **Profile → Connect** is optional. Tap **Photos** to leave the login form. There is no separate device-gallery destination. When connected, switch between **Phone** and **Library** at the top of Photos, Albums or Search. This choice applies to all three tabs. Existing backup settings continue to apply. A computer-only original requires a connection unless saved first.

Tap to open an item, swipe between items, and pinch or double tap a photo to zoom. The layout control and **Profile** let you change the view and theme without signing in.

### Preview a motion photo

On Android 0.6.73 QA, tap a photo or motion photo in the grid. The grid stays visible until a preview or the still image is ready. The photo and controls then fade in together. Press and hold to play a motion photo. If loading stalls, the viewer opens after a short wait so you can go back or retry.

Opening a photo from **Computer** brings the nearby thumbnails into the viewer in the same order as the grid. The filmstrip loads more photos as you reach either end of the timeline. A single photo opens without a filmstrip. If a cached thumbnail is missing while you drag, the app tries to fetch it from the connected computer. When the preview is unavailable, release to open the selected photo. The strip keeps your place if a sync changes the date of a photo already on screen.

Tap a thumbnail to center it. The current photo stays visible while the new preview loads. The preview covers the change of page until the photo is in place. If that preview is unavailable or takes too long, the app opens the selected photo directly. You can tap another thumbnail or start dragging without waiting.

Swipe left or right on the full-size photo to move one photo at a time. A short, quick swipe works in the phone, computer and combined libraries. Drag back before you lift your finger to stay on the current photo. When you zoom in, dragging stops at the edge of the photo. Zoom out to resume paging.

Drag the filmstrip slowly. As the center moves between two thumbnails, the two photos slide across the viewer together. Hold to pause between them, or drag back to reverse the movement. Release to settle on the closest photo when scrolling stops. You can also tap a thumbnail to center and open it. Swiping the large photo moves the strip too. The first and last photos can both sit in the center. Tap the main photo to hide or restore the controls. The available actions depend on the source and your account permissions.

In Android 0.6.75 QA, the viewer, controls and filmstrip follow the gallery theme. Hide the controls to view the photo against black.

Switch apps or lock your screen briefly. When you come back within 30 minutes, the gallery checks media access and keeps your place, including the current slide and selection, if the app is still running and the items are still accessible. If Android clears the app or your access changes, the gallery may reload. Private albums still lock.

On Android, tap the video to bring back its controls. Tap the play or pause button, or tap the timeline to jump to a different time. As you drag the slider, the clock follows your finger and the picture updates at intervals. Release to seek to the final position. A playing clip resumes and a paused clip stays paused. Swipe across the picture to turn the page. Playback stops when you leave the app. A computer video may ask you to tap to resume.

A dotted ring at the bottom left marks a motion photo. Video thumbnails show a play icon and duration. Hold anywhere on a thumbnail to select it in galleries that support multiple selection. To play a motion photo with sound, open it and hold the photo at normal zoom. The motion badge hides during playback. Release to return to the still and its badge. Sending the moving part is optional.

A computer-only clip needs a connection. On Android, local preview needs a readable embedded clip of at most 64 MiB, free cache space and a supported video codec. The app releases the temporary video when the preview closes.

### If the computer is unavailable

In Android QA 0.6.61, a connection failure pauses automatic computer searches. If the computer is slow, you can switch to **Search on phone** before the request times out. Continue typing after a connection failure to check details already synced from your computer. A failed refresh keeps the previous results for the same search. Scroll for the remaining matches and actions on smaller screens.

After checking your network and the computer's mobile connection setting, tap **Retry connection** to search for the current term. To search photos on the device, tap **Search on phone**. This carries the term into the phone gallery. New searches there stay on the phone. Switching back to the computer does not send your phone search.

### Search this phone

The full offline Android package includes the local models. The standard package supports names and dates immediately. For additional search modes it can import the verified models from the full APK through **Choose file**, without installing that APK. Alternatively download the required files on demand. The custom Chinese embeddings require a prepared HTTPS model directory or the full package. Model downloads contact the file provider and require network access.

- In **Search**, type a name or date to filter immediately. Submit an English or Chinese description to search for visual matches. Use **Text in images** and type after the prefix to find printed text.
- **Albums** includes scene suggestions, people and duplicate groups. Select a group to see its photos. In a photo, tap the magnifying glass to find similar pictures. Exact duplicates are grouped by file contents. No files are removed.
- The first analysis may take a while. Leave the tab to stop it. Completed features, including recognized text and face embeddings, stay in private app storage on the device. Only currently accessible images are searched. Revoking photo access does not erase previously cached features. Video frames are not indexed. Results may be inaccurate, especially small text and faces.
- On Android, the lock in the viewer makes an encrypted copy of a photo up to 24 MiB. **Albums → Private photos** uses the system screen lock. The original remains visible and may be backed up. Keep a separate copy of important originals. Removing app data or resetting the lock can make private copies unrecoverable.

## Scan the computer QR code

Photo Fusion Windows 0.67.1 and Android QA 0.6.46 support QR connections. In **Settings → Phone connection**, enable phone access and select a LAN or hotspot address. The computer displays a QR code when a usable address and its verification code are available. Keep both devices on the same network.

On Android, open **Profile → Connect → Scan QR code**. Point the camera at your own computer. For a screenshot, choose **From image** and select the picture in the Android file picker. Camera access is requested only for live scanning. The app reads the code locally. It contains the computer address and public verification code, without a password or login token.

Check the selected computer, enter your account and password, then tap **Sign in**. On first use, compare all five groups on the phone with the code on your computer. Cancel if they differ. Scanning a different code clears the password. If the computer address changes, scan its current code again. Automatic discovery and manual entry are still available. File delivery uses its own separate setup.

## Send photos, videos and Motion Photos

In Photo Fusion Android QA 0.6.45, touch and hold an item in **Photos** or an album. Tap more pictures or videos in the order you want and choose **Send**. You can also tap the paper plane in the viewer. Select an app on the Android share sheet and confirm the recipient in that app. WeChat and QQ appear when the installed version accepts the selection. If a target does not accept mixed media, send photos and videos separately.

When viewing one Motion Photo, tap the share icon. **Send with motion** is off by default. Select it to include the video and sound, then tap **Send** to choose an app. Closing the sheet clears the choice. Ordinary photos and videos go straight to the system chooser.

For multi-select selections containing images, the **Motion** checkbox sits next to the send button. It starts unchecked and resets after sending or changing the selection. Tap **Send** directly to share a Motion Photo as a still without the clip or its audio. Separately selected videos keep their sound. Check **Motion** before sending to include motion and any recorded sound. A receiving app may show just the still image or compress the file.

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

Tap **Map** in **Photos**. Local photos with location information appear without signing in. For a computer library, the phone needs a connection to retrieve the locations available to your account. The map itself uses local data. You can search by location name or coordinates in **Places**. Tap a group and then a thumbnail to browse photos at that location.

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

## Offline maps in Photo Fusion Android 0.6.59 QA and Windows 0.67.9

Open a map in Photos or an album. On Android, allow access to embedded photo locations when prompted. Local maps work without signing in. Tap a marker to return to the photos taken there.

Each time you open the Android album map, it zooms to the newest photo with a location. A white frame shows the latest photo at each place. A blue badge appears when a card represents more than one photo. Pinch to zoom out and see other places. Tap a group to zoom in or open its photos. Once you pan or zoom, the map stays where you put it while more photos load.

Photo Fusion uses [OpenStreetMap data](https://www.openstreetmap.org/copyright) under the ODbL. The app includes an overview of China and sample streets around West Lake in Hangzhou and parts of Nanning and Guiyang.

For detailed coverage, put **Photo-Fusion-China-20261227.mbtiles** beside the Windows executable and reopen it. On Android use **⋯ → Manage offline regions → Install China map** to import the same file. Allow an additional 2.7 GB for a local copy. The app checks the file before switching maps.

You can also make smaller packs from your computer's local map. Open **Offline maps**, search by Chinese place name or area code, then choose an overview or streets near the centre. For another neighbourhood, pan there and select the current map centre. You can pause and resume a pack. Export the finished **.pfosm** file, copy it to the other device and use **Import**. Packs can be up to 96 MiB and reveal the selected area. Photos, markers and credentials stay out of the file. Previously saved .pmtiles files stay separate and need to be recreated.

On Android, tap **⋯** in the map header to find map credits, offline regions and the full screen option. **Full screen** opens a local MapLibre view of the current area. Open an imported area with **View** before switching to the native view.

The numbers on the map count photos. Zoom in to reveal county names, smaller roads and local landmarks. If a photo marker covers several city centres, the album map gives priority to the nearest name. Tap a marker to see the photos at that location.

While you zoom, the album map scales the last view immediately. Fine details can take a moment to sharpen when you stop, especially the first time you view a dense city. Recently viewed areas can appear faster when you zoom back. Switching map packs clears those saved views.

When you zoom out, the app looks for a recent view that fills the screen. On supported devices it also prepares one small overview after a short pause. Roads and water may appear before names. If you zoom out immediately after opening the map, the edges may take a moment to fill.

On Android, pinch to zoom or double-tap the album map to zoom in. Windows also has **+** and **−** controls. During a pinch the scale bar keeps its previous reading until you lift your fingers. **Overview only** means the local map has less detail at this location. Your photo pins remain in place. To see more roads, install the China map or import a street pack for the area.

On Android, new batches of photos update the pins without reloading the map. If the map fails to draw, it retries once automatically. Tap **Reload map** if it still cannot display the area.

In the Android **Full screen** view, tap **Reset** to return to the view you opened. Going back to the album keeps the map centre and rounds the zoom to the nearest level.
