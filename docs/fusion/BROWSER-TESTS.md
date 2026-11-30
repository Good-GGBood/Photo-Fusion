# Isolated browser tests

These tests use actual Vue SFCs, the existing frontend Vite dependencies, installed Chrome, fresh contexts and loopback fixtures. Chromium sandboxing stays enabled. Mocked Tauri IPC and generated media errors are identified in the output; they do not establish native playback or physical-device acceptance.

Reuse a runtime containing `playwright` or `playwright-core`. Set `PHOTO_FUSION_TEST_NODE_MODULES` to its **node_modules directory**. Defaults also check `work/browser-tools/node_modules` and `src-vite/node_modules`. No worker workspace or personal configuration path is hard-coded. If a runtime must be provisioned, install `playwright-core@1.65.1` under `work/browser-tools`; browser downloads are unnecessary. Optional `PHOTO_FUSION_TEST_BROWSER` selects an installed Chromium executable instead of the default Chrome channel. These tests no longer need jsdom or Vue Test Utils.

Run from the repository root:

```powershell
$env:PHOTO_FUSION_TEST_NODE_MODULES = 'C:\path\to\existing\test\node_modules'
node scripts/test-phase6-cloud-task-dom.cjs
node scripts/test-phase6-task-browser.mjs
node scripts/test-media-control-ui.mjs
node scripts/test-cloud-viewer-retry.mjs
node scripts/test-discovery-viewer-layout.mjs
```

Keep `TEMP`, `TMP`, `USERPROFILE`, `APPDATA` and `LOCALAPPDATA` in an isolated test directory. Never supply an existing browser profile. The viewer regression checks image/video remounting, live-motion mode and caption preservation, and reset on photo/account changes. Generated media-error events check component behavior, not real codecs.

The discovery viewer test mounts its real Viewer and Image components with generated SVG images and long paths. It checks four viewport widths, control bounds, navigation, keyboard close/focus return and the close button. Native events and format queries are stubbed; this is browser component coverage. The separate Windows checks are recorded in `NATIVE-GUI-ACCEPTANCE-20261130.md`.
