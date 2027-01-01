# 开发记录

本表按提交的拓扑顺序排列，合并前的并行工作会出现日期交叉。每个节点的代码差异和详细说明可在 Git 历史中查看。早期恢复、清理和备份节点只记录工程进展，相关私人文件已剔除。旧版本验收文档里的提交号和文件校验值属于当次原始构建，不能用来校验改写后的 Git 对象。

另有独立的上游桌面快照分支 **desktop-dev**，保留该快照的第三方子模块引用。主分支已经包含所用的第三方代码。个人对话与整机归档不属于公开开发记录。

| 序号 | 日期（UTC） | 变更 |
| ---: | --- | --- |
| 201 | 2027-01-01 | Move backup into the four-tab Profile on Android 0.6.76 QA |
| 200 | 2027-01-01 | Stabilize filmstrip taps, photo swipes and video seeking on Android 0.6.75 QA |
| 199 | 2027-01-01 | Keep gallery position on return and fix Android video controls, viewer themes and motion badges (0.6.74 QA) |
| 198 | 2027-01-01 | Keep the Android photo grid visible until the selected still is ready (0.6.73 QA) |
| 197 | 2027-01-01 | Keep photos visible on filmstrip taps and reduce drag redraws in Android 0.6.72 QA |
| 196 | 2027-01-01 | Slide adjacent photos with the filmstrip and retain previews until display in Android 0.6.71 QA |
| 195 | 2026-12-31 | Improve Android swipe paging and bound zoomed photos in 0.6.70 QA |
| 194 | 2026-12-31 | Keep the selected photo stable through filmstrip paging and cache failures in Android 0.6.69 QA |
| 193 | 2026-12-31 | Show cached computer gallery neighbours on the first viewer render in Android 0.6.68 QA |
| 192 | 2026-12-31 | Center the mobile filmstrip during taps and live scrubbing and move motion sharing into the send sheet for Android 0.6.67 QA |
| 191 | 2026-12-30 | Unify phone and combined photo viewers with hold-to-play and lower-left media badges in Android 0.6.66 QA |
| 190 | 2026-12-30 | Show video durations and identify motion photos on gallery thumbnails in Android 0.6.65 QA |
| 189 | 2026-12-30 | Keep cached previews visible and recover stalled media in Android 0.6.64 QA |
| 188 | 2026-12-30 | Reduce gallery switching overhead and page thumbnail lookups in Android 0.6.63 QA |
| 187 | 2026-12-29 | Combine phone and computer galleries with compact controls and persistent sync notices in Android 0.6.62 QA |
| 186 | 2026-12-29 | Recover from unavailable computer search and offer on-device search in Android 0.6.61 QA |
| 185 | 2026-12-29 | Unify mobile tabs and add on-device image search and private copies in Android 0.6.60 QA |
| 184 | 2026-12-29 | Preview offline Chinese photo search, image text and local face indexing on Windows 0.68.0 |
| 183 | 2026-12-28 | Open mobile maps at the latest capture and show photo cards on Android 0.6.59 QA |
| 182 | 2026-12-28 | Dismiss gallery sync notices on interaction or timeout and surface new failed jobs (0.6.58 QA) |
| 181 | 2026-12-28 | Move Android map controls into the header and recover blank map views (0.6.57 QA) |
| 180 | 2026-12-28 | Smooth Android photo map pinch updates and batch native pin projection (0.6.56 QA) |
| 179 | 2026-12-28 | Cover rapid zoom-outs with aligned recent views and an idle offline overview |
| 178 | 2026-12-27 | Keep offline photo maps responsive during continuous zoom on Windows and Android |
| 177 | 2026-12-27 | Keep photo counts and nearby cities legible across offline map zoom levels |
| 176 | 2026-12-27 | Preserve map position when the same desktop library refreshes |
| 175 | 2026-12-27 | Keep offline photo maps anchored during zoom and preserve the Android camera |
| 174 | 2026-12-27 | Build Windows and Android offline maps directly from OpenStreetMap China data |
| 173 | 2026-12-27 | Switch Windows and Android photo maps to offline Protomaps with resumable shared regions and native Android viewing |
| 172 | 2026-12-27 | Use only native AMap 10.1.700 in the Android gallery and verify the ARM64 QA package |
| 171 | 2026-12-27 | Open AMap in the Android gallery and share only a user-selected coordinate |
| 170 | 2026-12-27 | Add consent-based Android AMap 10.1.700, offline cities and local GPS photo browsing |
| 169 | 2026-12-27 | Add a regional offline atlas and optional AMap web view to Windows 0.67.2 |
| 168 | 2026-12-26 | Read computer QR codes from the camera or a selected image on Android 0.6.46 |
| 167 | 2026-12-26 | Display a local, credential-free phone connection QR in Windows 0.67.1 |
| 166 | 2026-12-26 | Move Motion to the selection and viewer toolbars and open the Android chooser directly |
| 165 | 2026-12-26 | Share Android videos and mixed selections with opt-in Motion Photos (0.6.45 QA) |
| 164 | 2026-12-26 | Send selected Android photos through the system share sheet (0.6.44 QA) |
| 163 | 2026-12-26 | Remove the shortcut row from the connected Photos header (Android 0.6.43 QA) |
| 162 | 2026-12-26 | Reduce the footprint of Android gallery menus while allowing larger text (0.6.42 QA) |
| 161 | 2026-12-26 | Sort and filter Android galleries and keep the viewer in display order (0.6.41 QA) |
| 160 | 2026-12-26 | Align Media3 with the application ExifInterface when building Expo Video |
| 159 | 2026-12-26 | Use the available Commons IO dependency for Expo native file builds |
| 158 | 2026-12-26 | Compile Expo file and video clients from source so native TLS checks reach the APK |
| 157 | 2026-12-26 | Type the native TLS bridge and localized transfer errors without assertions |
| 156 | 2026-12-26 | Exercise comparison, cancellation, stale identities and fail-closed Android pairing |
| 155 | 2026-12-26 | Use the authenticated session peer for Android pin checks and document pairing |
| 154 | 2026-12-26 | Secure phone gallery and receiver over TLS with confirmed per-desktop identities |
| 153 | 2026-12-26 | Keep private album open when native pickers return to the foreground window |
| 152 | 2026-12-26 | Add standalone encrypted desktop photo albums with automatic locking in 0.66.9 |
| 151 | 2026-12-24 | Start device Photos with the library controls and keep Connect in Profile on Android 0.6.39 |
| 150 | 2026-12-24 | Keep viewer controls below the Android status bar in the offline gallery |
| 149 | 2026-12-24 | Open a device search result on the first tap with the keyboard showing |
| 148 | 2026-12-24 | Keep local photo permission and connection controls visible on native Android |
| 147 | 2026-12-24 | Open a device-only gallery before login and keep computer sessions separate on mobile 0.6.38 |
| 146 | 2026-12-24 | Find and preview local WeChat and QQ images in Photo Fusion for Windows 0.66.8 |
| 145 | 2026-12-20 | Check the bundled Photo Fusion companion before database startup on Windows 0.66.7 |
| 144 | 2026-12-20 | Keep selected gallery icons readable and reserve artwork space above the collection tray in Windows 0.66.6 |
| 143 | 2026-12-20 | Compose mobile galleries as a matted gallery, paper journal, film roll and night sky with per-theme layout memory |
| 142 | 2026-12-20 | Design four desktop gallery compositions with matching navigation, frames and live layout choices |
| 141 | 2026-12-20 | Document mobile gallery and dual-platform theme verification |
| 140 | 2026-12-20 | Draw a built-in geographic overview while online tiles are missing |
| 139 | 2026-12-19 | Add photo layouts, direct map browsing and four matching desktop and Android palettes |
| 138 | 2026-12-19 | Record viewer frame comparisons and Android QA coverage |
| 137 | 2026-12-19 | Keep loaded photos mounted through Android viewer swipes and clip changes (0.6.35 QA) |
| 136 | 2026-12-19 | Document Android and Windows LAN acceptance and release hashes |
| 135 | 2026-12-19 | Validate Android browser values at runtime and locate native source from Expo project root |
| 134 | 2026-12-19 | Discover enabled Photo Fusion computers on the LAN with DNS-SD and Android NSD (0.6.34 QA) |
| 133 | 2026-12-19 | Record Android 0.6.33 login and in-place upgrade checks |
| 132 | 2026-12-19 | Simplify mobile sign-in with remembered desktop and hotspot detection (0.6.33 QA) |
| 131 | 2026-12-19 | Bound native thumbnail requests and share one scoped catalog read for phone sync checks |
| 130 | 2026-12-19 | Record Android 0.6.32 sync contention and recovery checks |
| 129 | 2026-12-19 | Schedule pending edits during foreground photo work (Android QA 0.6.32) |
| 128 | 2026-12-19 | Document Android emulator recovery, in-place upgrades and real service checks |
| 127 | 2026-12-19 | Resume thumbnail batches after connection loss, missing items and expired access (0.6.31 QA) |
| 126 | 2026-12-19 | Keep mobile mirror counts stable across restart and reduce sync screen work (0.6.30 QA) |
| 125 | 2026-12-19 | docs: record second phone sync verification |
| 124 | 2026-12-19 | test: use typed thumbnail source assertions |
| 123 | 2026-12-19 | fix: resume device album scans and speed up phone gallery sync |
| 122 | 2026-12-02 | docs: record hotspot recovery delivery and verification |
| 121 | 2026-12-02 | fix: complete stream recovery and preserve sync throughput |
| 120 | 2026-12-02 | fix: recover hotspot login and first gallery sync |
| 119 | 2026-12-02 | docs: deliver ARM64 phone QA and retain 1000 photos |
| 118 | 2026-12-02 | docs: finalize verified 0.66.2 private delivery |
| 117 | 2026-12-02 | docs: record verified 0.66.2 maintenance acceptance |
| 116 | 2026-12-02 | fix: refresh sidebar counts after native imports |
| 115 | 2026-12-02 | fix: start shared catalog with UNC photo roots |
| 114 | 2026-12-02 | fix: index small images that use original previews |
| 113 | 2026-12-01 | fix: restore valid gallery focus when filtered photos disappear |
| 112 | 2026-12-01 | fix: refresh failed gallery thumbnails after native cache recovery |
| 111 | 2026-12-01 | fix: preserve Windows database paths in SQLite catalog URIs |
| 110 | 2026-12-01 | test: record native storage guard checks and pending backup UI |
| 109 | 2026-12-01 | docs: record verified 0.66.1 private delivery and scratch cleanup |
| 108 | 2026-11-30 | docs: verify 0.66.1 Windows maintenance build and native QA |
| 107 | 2026-11-30 | chore: prepare 0.66.1 Windows maintenance release |
| 106 | 2026-11-30 | docs: record settings restart and maintenance build readiness |
| 105 | 2026-11-30 | fix: contain discovery viewer controls for long paths |
| 104 | 2026-11-30 | docs: record cache cleanup and native integrity recheck |
| 103 | 2026-11-30 | test: verify retained 0.58 native QA catalog and restart |
| 102 | 2026-11-29 | docs: record verified mobile QA delivery and remaining acceptance gates |
| 101 | 2026-11-29 | fix(mobile): scope async state and stabilize native viewer paging |
| 100 | 2026-11-29 | Fix mobile committed state and animation lifecycles |
| 99 | 2026-11-29 | Make pinned map generation offline and record quality acceptance |
| 98 | 2026-11-29 | Restore strict mobile checks and verify pinned map inputs |
| 97 | 2026-11-29 | Record verified Android QA backup and scoped emulator acceptance |
| 96 | 2026-11-29 | Fix Android QA startup and compact mobile search options |
| 95 | 2026-11-29 | fix: preflight emulator hardware acceleration and record restart gate |
| 94 | 2026-11-28 | docs: record verified 0.66 delivery and guarded cleanup |
| 93 | 2026-11-28 | docs: record bilingual native acceptance and remaining device gates |
| 92 | 2026-11-28 | fix: align desktop title with 0.66 release version |
| 91 | 2026-11-28 | fix: resume model downloads and decode native gallery media paths |
| 90 | 2026-11-28 | test: verify real native encoding across historical backend recovery |
| 89 | 2026-11-28 | test: verify scheduling fairness and historical backend recovery |
| 88 | 2026-11-26 | fix: rotate semantic analysis turns across libraries with durable cursor |
| 87 | 2026-11-26 | docs: bind 0.64 SMB and local recovery evidence to shipped builds |
| 86 | 2026-11-26 | test: verify real SMB withdrawal, ownership and reconnect recovery |
| 85 | 2026-11-26 | fix: preserve file recovery ownership while SMB paths are unavailable |
| 84 | 2026-11-26 | docs: bind 0.63 validation to actual Windows builds and cross-volume receipts |
| 83 | 2026-11-26 | fix: preserve extended paths through directory copy metadata IO |
| 82 | 2026-11-26 | fix: import shared file primitives in desktop owner adapter |
| 81 | 2026-11-26 | fix: handle long private file names during copy ownership and rollback |
| 80 | 2026-11-26 | fix: retain directory journal ownership checks beyond Windows MAX_PATH |
| 79 | 2026-11-24 | docs: record reviewed 0.62 build, integration checks and native UI limits |
| 78 | 2026-11-24 | test: harden real-service fixtures and document Phase 7 acceptance boundaries |
| 77 | 2026-11-24 | test: verify real mobile upload, decoded media and file journal through shared service |
| 76 | 2026-11-24 | fix: preserve native fixture compatibility and validate cancelled file tasks |
| 75 | 2026-11-24 | test(phase7): add fixed-seed journal event pressure |
| 74 | 2026-11-24 | test(phase7): dispatch cover retry behind viewer overlay |
| 73 | 2026-11-24 | fix(cloud): remount cover media across account changes |
| 72 | 2026-11-24 | test(phase7): dispatch context controls behind viewer overlay |
| 71 | 2026-11-24 | test(phase7): allow phase7 native tree fixture cache |
| 70 | 2026-11-24 | test(phase7): allow phase7 native fixture cache roots |
| 69 | 2026-11-24 | fix(cloud): ignore stale media errors after context changes |
| 68 | 2026-11-24 | test(phase7): add public RAW media acceptance harness |
| 67 | 2026-11-24 | test(phase7): run watcher outage fixtures in phase7 workspace |
| 66 | 2026-11-24 | test(phase7): run natural search through phase7 fixture |
| 65 | 2026-11-24 | test(phase7): add natural photo search benchmark harness |
| 64 | 2026-11-24 | test(mobile): cover resumable upload restart over loopback HTTP |
| 63 | 2026-11-23 | docs: record 0.61 Windows and browser validation boundaries |
| 62 | 2026-11-23 | docs: record phase 6 review scope and browser validation |
| 61 | 2026-11-23 | fix: preserve live-photo playback on retry and isolate browser tests |
| 60 | 2026-11-23 | test: refresh offline and native drag fixtures |
| 59 | 2026-11-23 | test: run media controls with isolated browser fixture |
| 58 | 2026-11-23 | test: make phase6 browser fixture use prepared runtime |
| 57 | 2026-11-23 | test: await scoped file-job refresh in vm fixture |
| 56 | 2026-11-23 | test: normalize phase6 vm array assertions |
| 55 | 2026-11-23 | phase6: make profile context reset synchronous |
| 54 | 2026-11-23 | phase6: make viewer media retry remount the resource |
| 53 | 2026-11-23 | phase6: reset gallery state on profile scope changes |
| 52 | 2026-11-23 | phase6: include library scope in gallery remount keys |
| 51 | 2026-11-23 | phase6: cover task close reopen and cancel in browser fixture |
| 50 | 2026-11-23 | phase6: remount gallery viewer per account |
| 49 | 2026-11-23 | phase6: close sharing state when viewer context changes |
| 48 | 2026-11-23 | phase6: remount account-bound gallery panels |
| 47 | 2026-11-23 | phase6: reset bulk share dialog across account changes |
| 46 | 2026-11-23 | phase6: isolate share dialog on account switch |
| 45 | 2026-11-23 | phase6: cover stale file task scope response |
| 44 | 2026-11-23 | phase6: add isolated task browser flow |
| 43 | 2026-11-23 | phase6: invalidate stale file task list responses |
| 42 | 2026-11-23 | phase6: reload viewer data when account changes |
| 41 | 2026-11-23 | phase6: remount file task context on account switch |
| 40 | 2026-11-23 | phase6: scope pending file operations by account |
| 39 | 2026-11-23 | phase6: clarify cloud task states and guard actions |
| 38 | 2026-11-20 | docs: record 0.60 validation and remaining acceptance scope |
| 37 | 2026-11-20 | fix: release test query resources and support Ninja HEIF output |
| 36 | 2026-11-20 | fix: serialize file task actions and preserve current terminal state |
| 35 | 2026-11-20 | test: cover video player lifecycle cleanup |
| 34 | 2026-11-20 | Phase 5 isolated regression and media validation |
| 33 | 2026-11-19 | docs: record verified 0.59 recovery fixes and delivery scope |
| 32 | 2026-11-19 | test: verify frozen Windows long-path IO and native version binding |
| 31 | 2026-11-19 | Merge branch 'main' into codex/review-phase4 |
| 30 | 2026-11-19 | docs: record independent phase4 review and blockers |
| 29 | 2026-11-19 | fix: close phase4 fixture isolation and journal recovery review |
| 28 | 2026-11-19 | Isolate phase4 recovery fixtures |
| 27 | 2026-11-19 | Fix Windows extended-path file cleanup |
| 26 | 2026-11-18 | docs: prepare isolated phase4 24h recovery assignment |
| 25 | 2026-11-18 | docs: verify user-assisted GUI restart and favorites |
| 24 | 2026-11-18 | docs: record desktop 0.58 acceptance and remaining scope |
| 23 | 2026-11-18 | fix: resume long-path packaging and scope current search checks |
| 22 | 2026-11-18 | fix: close migration checks and prepare desktop 0.58.0 |
| 21 | 2026-11-18 | feat: reconcile photo identity across scans and discovery |
| 20 | 2026-11-17 | fix: verify and deduplicate Windows watcher recovery |
| 19 | 2026-11-17 | fix: recover files missed during watcher outages |
| 18 | 2026-11-17 | test: cover paginated discovery recovery |
| 17 | 2026-11-17 | Record 0.57.0 Windows build and isolated launch |
| 16 | 2026-11-09 | feat: register and index newly discovered files |
| 15 | 2026-11-08 | Record deferred temporary cleanup |
| 14 | 2026-11-08 | Record verified 0.56.0 private release |
| 13 | 2026-11-08 | Rotate indexing hints fairly and restore desktop build baseline |
| 12 | 2026-11-08 | Document development handoff and verified GitHub sync with bounded disk usage |
| 11 | 2026-11-08 | Record verified C drive cleanup and retained project state |
| 10 | 2026-11-08 | Record complete historical backup and independent restore verification |
| 9 | 2026-11-08 | Audit historical project context and add verified restoration and cleanup tools |
| 8 | 2026-11-07 | Verify both backup releases and clarify complete download instructions |
| 7 | 2026-11-07 | Record completed private backup and project restoration checkpoint |
| 6 | 2026-11-07 | Restore relative dependency links and preserve external program assets |
| 5 | 2026-11-07 | Verify original delivery checksums and preserve omitted-media directory structure |
| 4 | 2026-11-07 | Preserve the exact post-release development checkpoint and verification limits |
| 3 | 2026-11-07 | Make recovery manifest paths directly verifiable |
| 2 | 2026-11-07 | Document source recovery and verification scope |
| 1 | 2026-11-07 | Recover complete Photo Fusion source from verified local files |
