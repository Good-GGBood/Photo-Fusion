# Connecting the mobile app to a desktop hotspot

## Sign in with your phone account

In Photo Fusion Mobile 0.6.33 QA, open the app, enter the username and password you set up on the computer and tap **Sign in**. If you are already signed in, the app opens your photos. Keep Photo Fusion and its gallery service running on the computer.

On first use, join your own Windows hotspot. The app checks the standard hotspot address `http://192.168.137.1:8000` when the phone has an address on that subnet. Check the displayed destination before signing in. Discovery uses a public app check without credentials. It cannot authenticate the computer. Use HTTP only on a trusted network.

For a different network or port, tap **Enter address** or **Change** and enter the full address shown on your computer once. A successful login remembers the address, including after sign-out. A failed login will not replace it or try your password on another computer. If you changed computers, select **Change** and use **Find hotspot computer** or enter the new address.

**Connection help and more** opens the setup guide and other options. Sending originals with a delivery code remains separate from signing in.

## Configure your computer

In the desktop connection settings, select manual IPv4 and choose the hotspot adapter (often named Local Area Connection with an asterisk). Its address is commonly 192.168.137.1, but use the address actually detected on your computer. Save and restart the service before using the displayed address on the phone. The address 127.0.0.1 refers to the device where it is entered and cannot connect a phone to its computer.

Use an enabled phone account created on that computer. The app distinguishes rejected credentials from an unreachable or slow server. Passwords are sent exactly as typed. Several authorized libraries are combined in the phone gallery, so its total can exceed the currently open desktop library.

First sync starts automatically after login. Photos arrive in small resumable batches; the loading banner is visible from every tab. A connection interruption preserves downloaded rows and the durable resume cursor. Foreground retries use bounded backoff; a known connectivity recovery wakes pending network work. Opening Sync status is optional and does not initiate the initial sync.

If a connection repeatedly fails, check that the hotspot is still connected, the computer is awake and Photo Fusion is running at the same address. Downloaded photo metadata is kept. Reinstalling or repairing the local mirror is not the first troubleshooting step.
