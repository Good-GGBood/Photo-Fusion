# Photo Fusion gallery themes

Windows 0.66.6 and Android QA 0.6.37 keep existing theme identifiers. Selecting a Windows theme preview also selects its suggested gallery layout. Existing custom grids survive an upgrade until a preview is selected. On Android each custom theme remembers its own layout and density. The full-screen viewer keeps its neutral background.

The desktop uses [daisyUI 5.5.19](https://daisyui.com/docs/themes/) and existing virtual grid geometry. The mobile gallery reuses [FlashList 2.0.2](https://github.com/Shopify/flash-list) with app-specific date grouping, item sizes, and frames. Header and sidebar illustrations are original bundled artwork.

| Theme | Visual check |
| --- | --- |
| Celadon Gallery | White mats, landscape, three-photo lead group in the three-column phone grid |
| Apricot Journal | Taped prints, caption space, rules and postmark |
| Tide Film | Justified rows with frame numbers and perforations |
| Wisteria Sky | Moon and stars, rounded masonry and pill navigation |

## Checks

- The Windows 0.66.5 isolated application imported 21 test images and switched among all four layouts in Simplified Chinese. This exposed the selected icon inheriting the same color as its background and artwork behind the collection tray. The 0.66.6 patch gives the selected icon a contrasting foreground, reserves a strip for the illustration in tall windows and compacts the rail in short windows.
- After building `src-vite`, run `python scripts/test-photo-theme-rail.py` with Python Playwright and Chromium. Set `PHOTO_FUSION_TEST_BROWSER` to use an installed Chromium browser. This component test uses the built CSS, Vue button and rail templates, test icons, a seven-button rail and a collapsed tray. It checks foreground contrast, settings visibility and artwork placement for all four themes at 800×600, 1024×680, 1280×720 and 1728×1122. All 16 cases passed. English and Chinese preview selection and layout switching were also checked in a separate Vue harness. The desktop views, startup, fusion and cloud suites passed 41 tests.
- The Android 11 x86_64 emulator upgraded from QA 0.6.36 with 24 test photos. Sign-in, four layouts, the viewer, swiping, return navigation and preference retention after restart were checked. The ARM64 0.6.37 package has the same Hermes bytecode and an upgrade-compatible signature. A physical handset was outside this run.
- The phone contact sheet uses emulator screenshots. The Windows comparison sheet uses built styles and the layout functions in a browser component preview. No private photo library is required for these checks.
