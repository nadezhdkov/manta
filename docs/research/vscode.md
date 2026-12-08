# VS Code: how Manta embeds an IDE

Source: `github.com/microsoft/vscode`, commit `28f5798b` (2026-12-08), MIT for the source code ("Code - OSS").

## What the repository gives us

- `product.json` names the product **Code - OSS** (`applicationName: code-oss`, `serverApplicationName:
  code-server-oss`) and has **no `extensionsGallery`**: an OSS build ships without a marketplace.
- `build/gulpfile.reh.ts` builds the **remote extension host** targets, including `vscode-reh-web-<platform>`: a Node
  server (`src/vs/server/node/server.main.ts`, `webClientServer.ts`, `remoteTerminalChannel.ts`,
  `remoteFileSystemProviderServer.ts`) that serves the full workbench to a browser and runs extensions, terminals and
  the file system on the server. Connection token support: `serverConnectionToken.ts`.
- `cli/src/commands/serve_web.rs` is the Rust `code serve-web` command. In Microsoft's builds it downloads Microsoft's
  own server, which is under the Microsoft product license, not MIT. Manta does not use it.
- `build/gulpfile.editor.ts` builds the standalone **Monaco** editor, which Orca already uses.

## What Microsoft's license keeps out

The Microsoft VS Code product (the binaries from code.visualstudio.com) is not MIT. The Visual Studio Marketplace terms
allow its use only from Microsoft products, and several popular extensions are proprietary (Pylance, C# Dev Kit, Live
Share, Remote-SSH, Copilot Chat's server side). A browser IDE inside Manta must therefore:

- use **Open VSX** (`open-vsx.org`) as its extension gallery;
- use open alternatives: basedpyright instead of Pylance, the open C# extension, etc.;
- not use the name "Visual Studio Code" or its logo for our build.

## Three ways to put it in Manta

| Option | What it is | For | Against |
|---|---|---|---|
| A. Our own `reh-web` build | Build `vscode-reh-web-linux-x64` from a pinned VS Code tag, set our `product.json` (Open VSX, our name) | Full control, MIT, no third party in between | Build is heavy (Node 24, ~half an hour, gigabytes of RAM); we track VS Code releases ourselves |
| B. An existing MIT distribution | code-server (Coder) or OpenVSCode Server (Gitpod): both package A with Open VSX and are already patched for serving behind a path and a proxy | Works today, updated monthly, many users | Another upstream; each carries its own patches and auth that we must turn off |
| C. Monaco only | The editor component inside Manta's own UI | Light, works on phones, already proven by Orca | No extensions, no language servers, no debugger, no VS Code terminal: not "a VS Code" |

**Proposed** ([ADR 0003](../decisions/0003-vscode-in-the-browser.md)): B for M1 (fastest path to "open this worktree in
VS Code"), with A as the fallback if B's patches or auth get in the way; C for phone screens and diffs. The facts about
code-server and OpenVSCode Server above come from their public documentation and must be checked in the M1 spike.

## How it fits

- `mantad` starts one VS Code server per open workspace (or one shared server with a folder per workspace), bound to
  loopback, with a random connection token.
- `mantad` proxies it under `/code/<workspace>/`, so the user signs in once, Manta's device sessions and policy apply,
  and the VS Code server is never exposed directly.
- Agents edit files in the same worktree; VS Code's file watcher shows their changes live. That is the "watch it edit"
  the owner asked for, with no extra work.
- A small VS Code extension (`manta-vscode`, M2) shows the workspace's run, its agent's state and an "Ask the agent"
  box inside VS Code, talking to the Core API.

## On phones

The VS Code workbench in a phone browser loads, but its layout, context menus and keyboard do not suit a small touch
screen. Tablets in landscape are usable. On phones Manta shows its own **code viewer** (Monaco, read-only by default,
quick edits with save) and the diff; "Open in VS Code" stays available for a tablet or a desktop browser.
