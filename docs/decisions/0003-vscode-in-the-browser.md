# 0003: VS Code in the browser, served by Manta, one per workspace

Status: **superseded by [ADR 0013](0013-own-code-editor.md)** (2026-12-09: the VS Code integration was removed). Kept as the record of what was tried and measured.

**Update (2026-12-08, after the M1 #7 spike, [research/vscode.md](../research/vscode.md)):** the owner chose
**OpenVSCode Server**, pinned at 1.109.5 by version and SHA-256 (`apps/mantad/src/vscode-pin.ts`), for its memory
(about 360 MB against about 970 MB per open workbench) and its Open VSX default. Known cost: its VS Code base is ten
months behind; an extension that needs a newer engine will not install. If that bites, the fallback in point 3 (code-server, or
our own `reh-web` build) stays open. It is downloaded by `make vscode-install`, never redistributed by Manta.

## Context

The owner wants an IDE inside Manta to read code, adjust it and watch agents edit it. Orca has Monaco only. The VS Code
source (MIT) builds a web server target (`vscode-reh-web`); Microsoft's own product, marketplace and several extensions
are not open. Facts in [research/vscode.md](../research/vscode.md).

## Decision

1. Each workspace can be opened in a **VS Code workbench served by `mantad`** at `/code/<workspace>/`, through the same
   gateway, sign-in, device sessions and policy as the rest of Manta. The VS Code server binds to loopback with a random
   connection token and is never exposed directly.
2. Extensions come from **Open VSX**. No Microsoft marketplace, no proprietary extensions, no Microsoft branding.
3. **M1 spike decides the build:** an existing MIT distribution (code-server or OpenVSCode Server) first; our own
   pinned `reh-web` build if the distribution's patches or auth get in the way. The spike records versions, memory per
   workspace and start time.
4. On **phones**, Manta shows a Monaco viewer with quick edits instead of the workbench; "Open in VS Code" is offered on
   tablets and desktops.
5. A **Manta extension for VS Code** (M2) shows the workspace's run and agent and lets the user send it a note.

## Update 2026-12-09: the editor is part of the Project tab

The editor is no longer only a new browser tab: the web app's **Project** tab (`/workspaces/<id>`) embeds `/code/<id>/`
in an iframe, with the latest run's agents, steps and approvals in a panel beside it. Same origin, so the editor's cookie
and the daemon's checks are unchanged; "Open in VS Code" still opens a separate tab (second monitor). Phones get the
panel only (see ADR 0004). Manta writes machine settings for each editor at every start (`EDITOR_SETTINGS` in
`apps/mantad/src/code-host.ts`: no welcome page, tips, AI chat panel or update prompts). **Workspace Trust stays on**:
the folder is an agent's work and the owner decides. The editor **follows Manta's theme** (2026-12-09): the page
sends the active theme's colour tokens (`themes.css` stays the one place colours are defined) with the call that opens
the editor; the daemon checks them (known tokens, `#rrggbb` only) and writes VS Code's `workbench.colorTheme`,
`workbench.colorCustomizations` and token colours into the same machine settings file, which VS Code watches, so a
running editor changes colour in about a second (`apps/mantad/src/editor-theme.ts`). The token list exists in two
places (web and daemon); a test keeps them equal. 

**An IntelliJ-like feel** (2026-12-09, owner's request; `apps/mantad/src/editor-keymap.ts`). A web VS Code keeps user
settings and keybindings in the browser, and machine settings cannot carry keybindings or every default, so Manta writes
one **tiny extension of its own** into the editor's extensions folder (`manta.intellij-<version>`: a manifest, no code,
nothing downloaded, not a third-party package): defaults for a quiet editor (no minimap or command-centre bar, sticky
scroll, breadcrumbs, file icons, wider tree indent, auto-save after one second so what a person types and what the agent
writes meet in the same files, project tree left, terminal at the bottom) and IntelliJ's shortcuts where a browser page can
have them (Ctrl+D duplicate line, Ctrl+Y delete line, Shift+F6 rename, Alt+Enter quick fix, Ctrl+Alt+L format, Ctrl+B go to
declaration, Alt+J next occurrence, Ctrl+E recent files, Ctrl+Shift+A find action, Alt+1 project, and so on; Ctrl+N, T and W are
reserved by browsers and are not used). They are *defaults*: whatever the user sets in the editor wins.
`MANTA_EDITOR_KEYMAP=vscode` turns it off. Verified in a real editor: the defaults apply and Ctrl+D / Ctrl+Y act on the file.
Not done: IntelliJ's rounded "island" panels and its double-Shift search (not possible from settings or a browser key).

## Alternatives

- **Monaco only, like Orca.** Light, but no extensions, language servers or debugger: not what the owner asked for.
- **`code serve-web` (Microsoft's CLI).** Downloads Microsoft's licensed server; not ours to redistribute or wrap.
- **Fork VS Code.** Far beyond one person's maintenance budget.

## Consequences

- 🟢 A real IDE per workspace, live view of agents' edits, from any desktop browser.
- 🟡 Memory: one VS Code server per open workspace costs hundreds of MB; idle servers are stopped after a timeout.
- 🟡 Users of Pylance, Live Share or Remote-SSH must use open alternatives.
- 🔴 Facts about code-server and OpenVSCode Server come from their documentation and are not yet checked here.

**First-run tab and trust prompt (2026-12-09, tried, not solved).** A fresh editor opens the "Walkthrough: Setup VS Code Web"
tab and asks "Do you trust the authors of the files in this folder?". Tried, each in a real editor in headless Chromium:
`workbench.startupEditor: none` and `workbench.welcomePage.walkthroughs.openOnInstall: false` and
`security.workspace.trust.startupPrompt: never`, as machine settings, as defaults in our own extension, and as
`configurationDefaults` in the server's `product.json`. **None changed anything**: the web workbench keeps these in the
browser's storage and opens the tab itself. Trust is kept **on** on purpose (workspaces hold text written by agents,
architecture rule 5, and a test asserts it); the owner answers once per folder. Not tried: closing the tab from the app
through the same-origin frame (fragile, depends on VS Code's markup) and a patched server build.

