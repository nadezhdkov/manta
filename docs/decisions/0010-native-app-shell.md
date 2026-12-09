# 0010: A native shell around the web app (desktop and Android)

Status: **decided by the owner on 2026-12-09 (Tauri 2, desktop first); the desktop spike is built, Android is not.** Raised by
the owner on 2026-12-09: "an apk instead of running in the browser, with the mobile app too, still over Tailscale".

## Decision (owner, 2026-12-09, in chat)

- **Tauri 2**, desktop first (Linux, macOS, Windows), then Android. Tailscale stays as it is. iOS stays the PWA unless a Mac
  and an Apple account exist.
- **No launcher and no browser-only installer.** An installer that only opens the browser was judged pointless: the app is
  Manta's own window. (`make start`, which opens the browser, stays as the developer's path.)
- **The daemon ships inside the app as a sidecar**: the app starts `mantad` on launch (or reuses one already running), waits
  for it, opens the window signed in with the owner token, and stops the daemon when the app quits. The web UI is the same
  one the browser gets; the window only loads the daemon's loopback address.
- **Windows caveat:** OpenVSCode Server has no native Windows build, so on Windows the code editor needs WSL, or the own
  editor (CodeMirror) that was deferred in the Studio redesign. Everything else is expected to work, but **Windows and macOS
  have not been run by anyone yet**; the spike was built and run on Linux only.
- Distribution (signing keys, notarisation, per-OS CI builds) is a separate decision: each is a new tool or secret and
  **the owner decides first**.

## Context

ADR 0004 chose the PWA first and left a native app for after v1 ("revisit if the PWA's limits hurt"). The charter lists a
native iOS or Android app as out of scope for now. The owner's question is whether a packaged app, still talking to the
daemon over Tailscale, is possible without changing the architecture.

## What is true

- The UI is a web app and the daemon stays on the owner's computer, so a shell that opens that UI in a webview needs **no
  change to the Core API or the daemon**. It is the same client with a different frame.
- Such a shell does not remove Tailscale: the phone still needs the Tailscale app (or the tailnet name reachable) to reach the
  daemon; the shell only removes the browser chrome and gives better control of storage, notifications and the window.
- Candidates: **Tauri 2** (one codebase for Linux/macOS/Windows and Android, system webview, Rust toolchain, small),
  **Capacitor** (Android and iOS around a web app, Android SDK / Xcode), or a plain **PWA install** (what exists today).
- Costs: new toolchains (Rust, Android SDK, signing keys), per-platform builds and CI, store or sideload distribution, and
  webview differences. iOS needs a Mac and an Apple account. Each of these is a new tool: **the owner decides first**.
- Gains over the installed PWA: no address bar, a stable origin for the stored token, push that does not depend on the browser,
  a desktop window with a tray icon, and (desktop only) the option to start the daemon with the app.

## Proposal (to be accepted or not)

1. Finish the Studio shell and the PWA's push and offline work first (they are needed by any shell).
2. Then spike **Tauri 2 for desktop and Android** in one pull request: the web app in a webview, the daemon address and
   token entered once, Tailscale unchanged. Measure: size, startup, sign-in persistence, notifications.
3. Decide from the spike whether to keep it. iOS stays the PWA unless a Mac and an account exist.

## Consequences if accepted

- 🟢 It feels like an app on both desktop and phone with the same UI code.
- 🟡 Toolchains and signing to maintain; a second distribution channel to keep in step with `mantad`'s version.
- 🟡 Security rules do not change: the token lives in the app's storage, the daemon still checks every call.
