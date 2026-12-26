# Signing in on your local network

## Sign in with your phone account

Photo Fusion Mobile 0.6.40 QA on Android works with the Windows 0.67.0 HTTPS update. Enable **Phone connection** on the computer, keep the desktop service open, and use the account created on the computer. Connect your phone to the same trusted network as your computer. The computer can be on Ethernet or Wi-Fi. A Windows hotspot also works.

Open the mobile app. If it finds one computer, check the displayed address, enter your username and password and tap **Sign in**. If several respond, tap the correct computer first. Your computer shows its address in the connection settings. A successful login remembers your choice after you sign out.

The phone first checks the previous computer when signing in. If the address has changed, it looks for the same computer again. You may need to sign in again after a network change. A different computer requires a selection. Discovery never forwards your existing session or tries your password on multiple computers.

Use **Change** to choose another computer or **Enter address** to enter the full address shown on the computer. The manual screen also offers **Find computers on this network**. Use this when the network blocks local discovery. On a default Windows hotspot the address is often `https://192.168.137.1:8000`.

## Check the computer identity

Update both devices together. Sessions saved with HTTP require a fresh sign-in. Compare **all five groups** on the phone with the code in **Phone connection** on the computer before confirming the first connection. Cancel if they differ. The phone remembers the full public key fingerprint. If a different key appears at the same address, check that you selected the right computer. A new computer can use another available local address with a fresh comparison.

Discovery uses DNS-SD (`_photofusion._tcp`) and a public service probe. Discovery information is visible on the local network. Gallery traffic and original transfers use HTTPS. The computer can read incoming files. Do not bypass browser certificate warnings or install a system-wide certificate.

**Connection help and more** opens the setup guide and other options. Sending originals with a delivery code remains separate from signing in.

## Configure your computer

In the desktop connection settings, select the IPv4 address of the shared network. For a hotspot choose the hotspot adapter (often named Local Area Connection with an asterisk). Its address is commonly 192.168.137.1, but use the address actually detected on your computer. Save and restart the service before using the displayed address on the phone. The address 127.0.0.1 refers to the device where it is entered and cannot connect a phone to its computer.

Use an enabled phone account created on that computer. The app distinguishes rejected credentials from an unreachable or slow server. Passwords are sent exactly as typed. Several authorized libraries are combined in the phone gallery, so its total can exceed the currently open desktop library.

First sync starts automatically after login. Photos arrive in small resumable batches; the loading banner is visible from every tab. A connection interruption preserves downloaded rows and the durable resume cursor. Foreground retries use bounded backoff; a known connectivity recovery wakes pending network work. Opening Sync status is optional and does not initiate the initial sync.

If a connection repeatedly fails, check that both devices are still on the same network, the computer is awake and Photo Fusion is running at the same address. Downloaded photo metadata is kept. Reinstalling or repairing the local mirror is not the first troubleshooting step.
