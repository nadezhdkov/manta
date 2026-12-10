# Desktop app

Manta's own window (`apps/desktop`, [ADR 0010](../decisions/0010-native-app-shell.md)): a [Tauri 2](https://tauri.app)
shell around the same web app. It starts `mantad` for you (or reuses one already running on the default port), signs you
in and stops the daemon when you quit. Nothing about the daemon, the Policy Engine or Tailscale changes: a phone still
pairs the same way.

**Status (2026-12-09): a spike, tested on Linux only.** Windows and macOS are **not tested**; the code has no
platform-specific parts besides the daemon's own limits (below), but nobody has built or run it there.

## Run it from a checkout

Needs Rust ([rustup.rs](https://rustup.rs)) and, on Linux, the WebKitGTK and GTK development packages (Debian/Ubuntu:
`libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev`; see Tauri's
[prerequisites](https://v2.tauri.app/start/prerequisites/) for other systems).

```
make desktop-dev     # builds the web UI if needed, then opens the window; the first Rust build takes minutes
make desktop-build   # an installer for this OS: .deb and .AppImage on Linux
```

`make verify` and `make ci` do not need Rust and do not build the desktop app. The Rust unit tests run with
`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`; the staging script's tests with
`node --test apps/desktop/scripts/`; `apps/desktop/scripts/smoke.sh` shows the daemon starts and stops with the app.

## How it works

1. The window opens at once on a small splash page; a thread then looks for a running daemon (`MANTA_URL`, default
   `http://127.0.0.1:7777`) and otherwise starts `node apps/mantad/src/main.ts` (`MANTA_NGINX=off`, a free port if 7777
   is taken), waiting for its `mantad listening on …` line.
2. It reads `<home>/token` (`MANTA_HOME` or `~/.manta`) and navigates to `/sign-in#token=…`. The token is in the URL
   fragment, which no server receives; the web app removes it from the address at once. It is never logged.
3. The window may load only its own splash page and the daemon's loopback address (`on_navigation`); the app has no
   Tauri capabilities or permissions, so the pages it loads cannot call native commands. The web app sees
   `window.__MANTA_DESKTOP__` and does not offer "install as an app".
4. On quit the app sends the daemon SIGTERM (a kill after 8 s). If the app dies without quitting, the daemon notices
   (`MANTA_PARENT_PID`) and stops by itself. A daemon the app only reused is left running.
5. A second launch focuses the first window (single instance).

## What the installer contains

`make desktop-build` runs `apps/desktop/scripts/stage-daemon.mjs` first: the daemon with its production dependencies
(`pnpm deploy`, flat `node_modules`), the web UI, the Flows, and the Node binary that built it as a sidecar
(`manta-node`). Node refuses to strip types under `node_modules`, so the `@manta/*` packages are converted to plain
JavaScript in the bundle; the daemon's own files stay TypeScript. Sizes on Linux x86_64: `.deb` about 45 MB,
`.AppImage` about 146 MB.

The bundle is built for the machine that builds it (Node, `node-pty` and WebKit are per OS and CPU): a release for each
OS has to be built on that OS. Not done: code signing and notarization, auto-update, an icon set for stores.

## Known limits

- **Windows:** the daemon's code editor (OpenVSCode Server) has no native Windows build, so there the Editor tab shows
  **Manta's own editor** (CodeMirror, [ADR 0013](../decisions/0013-own-code-editor.md)) with nothing to install. Terminals need
  `node-pty`'s Windows build (untested). The Windows installer builds on CI, but nobody has installed and run it yet.
- **The code editor is not bundled.** Install it as for the browser (`make vscode-install`); without it the app works
  and the Editor tab says it is missing.
- **Linux rendering:** under Xvfb or some drivers WebKitGTK needs `WEBKIT_DISABLE_DMABUF_RENDERER=1`
  (`WEBKIT_DISABLE_COMPOSITING_MODE=1` if the window is blank).
- The daemon needs Node 24+ on the machine in development; the installer carries its own.
