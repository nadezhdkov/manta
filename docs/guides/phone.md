# Using Manta on your phone

Manta runs on your computer. Your phone reaches it over your Tailscale network (the tailnet), and nowhere else.
Nothing is published to the internet, and Manta never uses `tailscale funnel`.

## One-time setup on the computer

1. **Tailscale HTTPS.** In the Tailscale admin console, turn on MagicDNS and HTTPS certificates. The phone's browser
   needs a valid HTTPS certificate to install the app.
2. **Find the computer's name** on the tailnet:

   ```sh
   tailscale status            # the name looks like arkhe.<your-tailnet>.ts.net
   ```

3. **Start Manta** with the tailnet name allowed and HTTPS marked:

   ```sh
   MANTA_PUBLIC_URL=https://arkhe.<your-tailnet>.ts.net MANTA_HTTPS=1 node apps/mantad/src/main.ts
   ```

   `MANTA_HTTPS=1` marks the editor's cookie `Secure`; leave it out if you are not using HTTPS.

   The editor ("Open in VS Code") needs `make vscode-install`. The daemon looks for it in `<MANTA_HOME>/vscode`, or in
   `MANTA_VSCODE_DIR` when set, but `make vscode-install` alone installs into `~/.manta/vscode`. With a different
   `MANTA_HOME`, install with the same path the daemon uses: `MANTA_VSCODE_DIR=<MANTA_HOME>/vscode make vscode-install`.

4. **Serve it over HTTPS on the tailnet** (in another terminal). Check the exact syntax of your Tailscale version with
   `tailscale serve --help` first; the command proxies `https://<name>` to Manta on this computer:

   ```sh
   tailscale serve --bg http://127.0.0.1:7777
   tailscale serve status      # shows the https:// address
   ```

   To stop it: `tailscale serve reset`. Do not run `tailscale funnel`: that would publish Manta on the internet.

## Pairing the phone

1. On the computer, open the address from `tailscale serve status` (for example `https://arkhe.<your-tailnet>.ts.net`),
   sign in with the token from `~/.manta/token`, and open **Devices**.
2. Choose **Make a pairing code**. The code works once, for five minutes.
3. On the phone, either scan the QR code with the camera (it opens Manta with the code filled in), or open the same
   address, choose **Pair with a code** and type the code. Then give the phone a name and tap **Pair**: opening the
   link never pairs by itself.

   The QR code needs `MANTA_PUBLIC_URL` (the address the phone reaches Manta by, an origin with no path). It also
   adds that name to the allowed hosts, so `MANTA_HOSTS` is not needed for it. Without it the screen shows only the
   code.

   **Getting started screen.** The Getting started screen (`/welcome`, also in the command palette) shows these steps
   with commands to copy. At start the daemon also looks, read-only, at `tailscale status --json` and
   `tailscale serve status --json` (the program from `PATH`, or `MANTA_TAILSCALE_BIN`; `MANTA_TAILSCALE=off` turns it
   off). When `tailscale serve` already shares Manta's port over HTTPS and `MANTA_PUBLIC_URL` is not set, that address
   is used for the QR code and its tailnet name is accepted as a Host. Manta never runs `tailscale serve` itself.
   Behind nginx the Host list is written at start, so a name found later needs a restart (the screen says so).
   Not tested against a real tailnet: the tests use a fake `tailscale` program.

The phone is now signed in. A phone can read and act on runs, but it cannot add projects, open the code editor, or pair
other devices. Sign it out from **Devices** on the computer, or from the phone's own **Sign out**.

## Installing the app

- **Android (Chrome):** open the menu and choose **Install app**, or the install prompt that Manta shows on the Devices page.
- **iPhone (Safari):** tap **Share**, then **Add to Home Screen**. (The install prompt is not available on iPhone.)

An installed app opens without the browser bar and keeps the phone signed in across launches. Revoking the phone on the
computer ends that sign-in on the next launch.

## Troubleshooting

- **"unexpected Host header" (403):** the name in the address is not in `MANTA_HOSTS`. Add it (comma-separated) and
  restart Manta.
- **The phone cannot reach the address:** check that both devices are signed in to the same tailnet
  (`tailscale status` on the phone's app) and that `tailscale serve status` shows the address.
- **Pairing says the code is wrong:** codes expire after five minutes and work once. Five wrong codes in a row lock
  pairing for a minute; make a new code after that.

## What is stored where

- The owner's token stays in the browser tab on the computer; closing the tab forgets it.
- A paired phone's token is stored in the phone's browser (so an installed app stays signed in). The daemon keeps only
  its hash. Anyone holding the unlocked phone can use the app until the phone is revoked.
