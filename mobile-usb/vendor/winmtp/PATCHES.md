# Photo Fusion patches to winmtp 0.3.2

Upstream: https://github.com/daladim/winmtp
Published source commit: a2680c1f7d348a24ddad7bf59a6d7eec755b60ce.
License: MIT; see LICENSE.md. The original source headers are preserved.

- Replace the `IPortableDevice::Open(...).unwrap()` with propagated errors so an inaccessible phone does not abort the process.
- Add `Object::children_checked`: expose each child metadata failure, propagate enumeration failures, release returned COM ID memory, and cap individual folders at 200000 objects. Photo Fusion never uses the upstream iterator which silently ends on metadata errors.
- Open devices with `WPD_CLIENT_DESIRED_ACCESS=GENERIC_READ`; reject invalid date values without panicking and support pre-1970 timestamps.

Photo Fusion calls only enumeration, properties and read-stream methods. No device-side create, write, move or delete method is exposed by its adapter. The upstream API remains included for source completeness.
