# Connecting the mobile app to a desktop hotspot

Keep Photo Fusion and its gallery service running on the computer. Connect the phone to the computer's hotspot, then enter the complete server address displayed by the desktop app.

In the desktop connection settings, select manual IPv4 and choose the hotspot adapter (often named Local Area Connection with an asterisk). Its address is commonly 192.168.137.1, but use the address actually detected on your computer. Save and restart the service before using the displayed address on the phone. The address 127.0.0.1 refers to the device where it is entered and cannot connect a phone to its computer.

Use an enabled phone account created on that computer. The app distinguishes rejected credentials from an unreachable or slow server. Passwords are sent exactly as typed. Several authorized libraries are combined in the phone gallery, so its total can exceed the currently open desktop library.

First sync starts automatically after login. Photos arrive in small resumable batches; the loading banner is visible from every tab. A connection interruption preserves downloaded rows and the durable resume cursor. Foreground retries use bounded backoff; a known connectivity recovery wakes pending network work. Opening Sync status is optional and does not initiate the initial sync.

If a connection repeatedly fails, check that the hotspot is still connected, the computer is awake and Photo Fusion is running at the same address. Downloaded photo metadata is kept. Reinstalling or repairing the local mirror is not the first troubleshooting step.
