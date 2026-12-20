# Photo layouts and colors in Photo Fusion

These features are available in the Photo Fusion Android 0.6.37 QA build and the Windows 0.66.5 preview.

## Browse photos

In **Photos**, tap the layout icon beside the title. Choose **Tiles** for a compact square grid or **Cards** for file names and capture information. **Justified** fits photos into rows using their proportions. **Masonry** combines tall and wide photos in columns. Use **Thumbnail size** to change density. The app remembers these choices and applies them to albums and filtered grids too.

File names are supplied by Photo Fusion during sync. Photos saved before the upgrade may show the location or media type until their metadata next syncs. Photos without a capture date remain under the undated filter. Tap **Filmstrip** to open the first photo with the viewer's thumbnail strip. Tap the image to show hidden controls.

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
