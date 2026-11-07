---
title: Photo Fusion fork — selected original resources
---

This page describes the local Photo Fusion Mobile 0.6.9 fork with Photo Fusion Desktop 0.15.0, not a released LibrePhotos mobile application.
The editable base is the official LibrePhotos Mobile Expo SDK 57 / React Native application at
commit `3735817d309579eb17cd2051f8c353197f62857c`. Upstream account browsing and backup code is retained.

The standalone Android app defaults to Simplified Chinese. Change between **简体中文** and **English**
from the welcome-page buttons or **我的 → 设置 → 语言** (**Profile → Settings → Language**).
Both language resources work offline and the choice survives app restarts. Old installations
without a saved preference default to Chinese after this update. File names, user data,
server diagnostics and original license texts remain unchanged; system pickers follow Android's language.

## Connect to the computer library

Use **Photo Fusion Settings → 手机连接** on the computer to enable the service, set the phone's
username/password, and grant access to libraries and upload/edit/delete operations. Desktop browsing
does not need a second login. Choose **连接电脑相册** on the phone and enter the computer address
and that phone account. The phone browses the existing Photo Fusion library and backs up into its
configured upload folder; favorites, descriptions and tags use the same master catalog.

## Network interruptions

Photo Fusion Mobile 0.6.9 bounds native API requests to 30 seconds. A native upload is cancelled
when no additional bytes have been sent for 60 seconds; advancing large videos can continue.
Disconnecting stops native requests and returns interrupted work to the durable queue without
using an attempt. Reconnecting waits for that worker to release its job before waking a new run.
A local computer server only needs a connection to its network; Internet validation is not required.

Timeouts follow the existing retry schedule and retained conflict review. There is no second layer
that automatically repeats mutations. A lost connection or temporary server failure while refreshing
credentials keeps the session, while a real authentication rejection still requires login. These
changes do not implement byte-range upload resumption or prove physical-device background behavior.

## Review offline changes

Photo descriptions and photo flags saved offline stay in the local outbox. When reconnecting to
Desktop 0.14.0, the phone compares the original field value with the computer's current content.
A differing caption is retained for review instead of silently replacing the computer edit. A retry
whose desired content is already present succeeds without creating another edit.

Open **我的 → 同步状态 → 需要处理的修改** to see the computer and phone versions. **采用电脑修改**
cancels the saved phone edit and refreshes the computer state. **保留手机修改** retries it against the
displayed computer version, and asks again if that version changed in the meantime. **复制保存的修改**
copies the saved description or album title locally. Permission failures and exhausted retries also
remain available here; they are not automatically discarded. Later edits to the same field wait for
earlier pending or unresolved changes, while other photos and fields can continue.

Upgrade both the desktop and phone for these guards. Old clients retain their original request
contract. Renaming/moving original files remotely, album-create idempotency and other remaining
integration work are tracked in the Photo Fusion integration checklist.

## Optional selected original-resource receiver

Choose **向电脑传原片** for the separate original-resource receiver. This optional flow sends explicit
original files and does not replace normal connected-library backup. Its welcome and transfer screens
work before signing into the library.

On the login page you can also choose **向 Photo Fusion 电脑投递原片**. In the Windows desktop's phone/web page,
save an independent original-file folder and the computer's private IPv4 address, bind the current
library, then start the receiver. Enter its `http://<computer>:8765` address and pairing code on the phone.
Pairing is an upload grant; the receiver does not provide browsing or downloading existing photos.
Keep this development HTTP service on your own local network.

The system document picker selects explicit files and caches a readable copy. Select original
JPEG/HEIC and the matching MOV/AAE together for Apple Live Photos; send the entire original Android
Motion Photo file. It does not extract every PhotoKit resource from the iOS camera roll. Export original
resources to Files first, or use the desktop's existing USB import. No phone originals are deleted.

The phone hashes each selected cached file incrementally with SHA-256 and uploads the complete file.
The receiver checks length, SHA-256 and a disk readback, then invokes the same Rust import engine as
USB import. The engine preserves original bytes, detects identical content, versions conflicting groups,
and reports missing Live Photo companions. Failed files may be retried; already received complete files
are skipped within an active job. Interrupted jobs are restarted as a new batch, with content deduplication;
there is no partial-byte resume. The Windows frontend queues published folders for native indexing.

Limits: 300 files / 20 GiB per batch; no simultaneous receiver writers for one resource. This is an
interactive foreground preview. Actual Android verification is documented in the delivery report;
iOS installation, PhotoKit original-resource coverage,
background execution, cloud-only originals and whole-phone completeness require separate device testing.
The connected-library flow above uses Photo Fusion as the catalog authority. The optional receiver's
pairing code grants original-file delivery only; it is independent of the phone account's browsing access.

## Offline albums in the Photo Fusion fork

Mobile 0.6.8 and Desktop 0.15.0 keep a durable identity for each queued album creation.
Retrying after a lost response returns the same native collection, including when the
computer changes the phone's upload target. Removing an album keeps its photos; an
old creation request cannot recreate a deleted collection.

Adding photos does not send a cached album name. Renames save the original name and
show both versions in Profile → Sync status if the computer changed it meanwhile.
Choose the computer version, or rebase the phone version against the current name.
An already opened offline album follows its server identity after reconnection.

Canceling a queued creation also removes its temporary local album and dependent
queued album edits. The review page explains this scope. Photos, independent photo
edits, and albums already created on the computer are kept. These changes reuse the
existing local queue and do not clear the login or rebuild the main library.
