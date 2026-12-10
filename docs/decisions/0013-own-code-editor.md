# 0013: Manta's own code editor (CodeMirror 6)

Status: **decided by the owner on 2026-12-09 (in chat); the basic editor is built in this pull request, the rest below is not.**
The owner asked for it after the Windows build showed that VS Code in the browser (OpenVSCode Server, ADR 0003) has no native
Windows build, and that "WSL" or "Docker" would still ask a first-time user to install something first.

## Context

The editor tab is VS Code in the browser. It is complete, and it only runs where OpenVSCode Server runs (Linux, macOS). On Windows
the app opens without an editor; on a phone the editor is deliberately not shown (ADR 0003). Options weighed with the owner:

- **WSL** (the daemon and VS Code inside Linux on Windows): small change, same editor; the user must enable WSL first.
- **Docker** (the editor, or all of Manta, in a container): the same prerequisite in practice (Docker Desktop uses WSL 2), heavier,
  slow shared folders on Windows. Kept as a possible *optional* way to run the full VS Code where Docker already exists.
- **An editor of our own**, on **CodeMirror 6**: nothing to install, the same everywhere including the phone, in Manta's own look.

## Decision

- Add **Manta's own editor**: a file tree, tabs and CodeMirror 6, on the workspace files through the Core API (the routes the
  phone's Files screen already uses, so the same rules apply: 256 KiB per file, no files that look like secrets, nothing while an
  agent holds the workspace, the owner's grant for a phone). It is a surface: it holds no logic of its own (architecture rule 1).
- **Which editor is shown:** a switch on the Project page, remembered in the browser: *auto* (VS Code, and Manta's
  own where VS Code cannot start), *Manta editor*, *VS Code*. (Superseded below: the switch and VS Code were removed.)
- The phone's Files screen uses the same CodeMirror component (read; edit with the owner's grant), replacing a plain textarea.
- **New dependencies** (allowed by the owner for this): `@codemirror/{state,view,commands,language,search,autocomplete}`,
  `@codemirror/lang-{javascript,json,css,html,markdown,python,yaml}`, `@lezer/highlight`, exact versions, MIT. Each language is its
  own lazily loaded chunk; the editor itself is loaded when first shown.
- **The look uses the app's tokens** (`--surface`, `--text`, `--syn-*`, ...), so every theme, including Acrylic, repaints it with
  no generated theme file (VS Code needs one).
- **Content-Security-Policy:** the app's `style-src 'self'` refuses the `<style>` element CodeMirror adds to a page. The editor
  therefore lives in a **shadow root**, where its styles are a constructable stylesheet (allowed). One thing remains refused and is
  harmless: CodeMirror's `style="tab-size: …"` attribute (the tab width is set in the theme instead), which logs one CSP message.

## Update, 2026-12-09 (later, owner): the own editor is the only editor

The owner saw that the VS Code server package we install is **Linux x64 only** (so macOS and Linux ARM have no editor either, not
only Windows) and that building our own VS Code server for each OS is a pipeline of days per OS plus a monthly upkeep. Decision:
**the own editor is the way forward on every OS**, and, once E1 to E3 covered editing, creating files, search and the agent's
changes, **VS Code was removed** (the owner: keeping two editors only doubles the work). What went: the code host and its
`/code/<workspace>/` gateway route and nginx block, `make vscode-install`, the editor skin and IntelliJ keymap, the theme
generator, the Pop out button and the editor switch, the `code.open` / `code.close` policy actions. What stays: the events
`code.opened` / `code.closed` in the contract and projections, so old event logs still read. ADR 0003 is superseded and kept as the
record. The target look and layout is the one of a reference
the owner shared (an agent IDE: explorer with an *Opened editors* section, tabs with file icons, breadcrumb, the agent's changes
drawn inside the code, terminal below, agents panel on the right). Only the layout and ideas are taken, with our own icons and themes.

## What it does not do yet (honest list; this is the work to come)

The basic editor edits and saves text. Compared with VS Code it lacks, in the order we would add them:

1. **More languages**, through `@codemirror/language-data` (loaded on demand), then folding and indentation per language.
2. **Code intelligence over LSP** (completion, errors, go to definition, rename) with language servers run by the daemon, bound to
   loopback and reached only through the gateway (rule 6). This is the largest item.
3. **Search across files** and replace; a quick-open by file name (the command palette is the natural place).
4. **Split panes**, tab drag and reorder, pinned tabs, files larger than 256 KiB, creating, renaming, deleting and moving files
   (today the tree only opens files; the agents and the terminal change the file system).
5. **Extension compatibility.** CodeMirror cannot run VS Code extensions. The realistic routes are: Open VSX *language* and
   *theme* extensions converted to CodeMirror grammars and tokens; Manta's own module system (ADR 0011, proposed) for the rest;
   or keep VS Code for whoever needs the full extension set (it stays an option, here and as a container later).
6. **Git in the editor** (gutter marks for changed lines, blame): the Review screen covers the diff today.
7. **Undo history across a reload** and a live view of a file an agent is changing (today a window focus re-reads the files
   without unsaved edits).

## Consequences

- Windows and the phone get a working editor with nothing to install. It is *a good basic editor*, not VS Code, and says so.
- The web bundle gains the CodeMirror chunks (fetched only when the editor is opened).
- Two editors to keep looking right; the VS Code skin (ADR 0009, R4c) is unchanged.

## Update, 2026-12-09: E4, Outline and Timeline

Two sections under the file tree. **Outline** is read from the syntax tree CodeMirror already builds (no new dependency): functions,
classes with their methods, interfaces, types and arrow-function constants of JavaScript and TypeScript, functions and classes of
Python, headings of Markdown; other languages list nothing yet. **Timeline** lists the commits that touched the open file
(`git log --follow`, the latest 50) and shows what one commit did to it as a patch in the editor. Both are read-only: the daemon
route `GET /api/workspaces/:id/history` needs the same read permission as a file, accepts only a hex commit id (never an option),
and keeps a secret-looking file's history from a phone. Not done: restoring a file from a commit, a diff against the working copy
per commit, outlines for more languages, Problems and language servers (E5).

## Update, 2026-12-09: E5 (first part), Problems from the grammar, not from a language server

The owner allowed `@codemirror/lint` 6.9.8 (MIT, exact version). Done: squiggles and a gutter dot in the code, and a **Problems**
section under the tree with a count in the status bar, for the **open file** only. What is reported is what the editor can know
alone: JSON that does not parse (the parser's message, at its position) and, for every other language, the places where its grammar
could not read the text ("Syntax error"). It is **not** type checking and **not** lint rules, and the panel says so.
**Not done, and still the next step:** language servers (TypeScript first: completion, hover, go to definition, real diagnostics),
which need a server per workspace, a new dependency (`typescript-language-server` or the `typescript` package) and a policy and
resource decision; problems for the whole workspace rather than the open file.

## Update, 2026-12-10: E5, part 2, the TypeScript language server

**Decision (owner, in chat):** the editor gets a real language server for TypeScript and JavaScript, started **only when the owner
opens a `.ts/.tsx/.js/.jsx` file** in the editor (never when a project is created or opened, nor while an agent works), stopped after
10 minutes with nothing asked, and when the daemon stops.

**What runs:** the native `typescript` 7.x package (already a dev dependency of the repository; Apache-2.0) ships its own language
server, `tsc --lsp --stdio`, with one executable per OS and architecture; no `typescript-language-server` and no
`@codemirror/lsp-client` were needed. `packages/lsp` starts one per workspace in the workspace folder and speaks JSON-RPC to it.

**Measured (2026-12-10, Linux, this repository's own packages and a throwaway one):** 55 ms to initialise, about 16 MB at start,
**about 175 to 200 MB with a project of 16 to 34 files loaded** (the VS Code server it replaces used about 360 MB per workspace),
first type diagnostics in about 360 ms. Larger projects were not measured: expect more.

**How the page talks to it:** it does not. The daemon exposes one route, `POST /api/workspaces/:id/lsp`, with typed operations
(`open`, `change`, `close`, `diagnostics`, `hover`, `completion`, `definition`) on a **workspace-relative path**. The daemon builds the
file addresses, so nothing the page sends can name a file outside the workspace; locations the server returns are made
workspace-relative again and dropped when they are outside it or in `node_modules`. Hover text is shown as text, never as markup.
The policy action `workspace.lsp.use` is the owner at a computer only (the server runs the project's own type checker), never a
phone or an agent. Each start and stop is an event (`lsp.started`, `lsp.stopped`: no file text). The server's own error output is
discarded, since it can quote the project's text.

**In the editor:** type errors and warnings as squiggles and in Problems (the "From the TypeScript server" note), completion narrowed
by what is typed, hover, go to definition with F12 or Ctrl/Cmd-click (it opens the file at that line). When the server is not
available the editor falls back to the syntax-only problems of part 1 and the status bar says so.

**Not done:** other languages (Python, Rust, ...: each needs its own server and a decision), problems for the whole workspace and not
only the open files, rename and code actions, find references, the server's lifetime when the owner has several workspaces open
(one each, no global cap yet), and the desktop installer's size and the server on Windows and macOS were not tried.

## Update, 2026-12-10: polish, the first three items

Owner allowed the editor polish. Done in this pull request: **drag and drop in the tree** (a file or folder dropped on a folder, or on
"Files" for the top; the same move as F2, so open tabs follow; nothing dropped onto itself or into its own contents);
**regular-expression and whole-word search** (POSIX extended expressions run by `git grep -E`, which does not backtrack, so a pattern
cannot hang the daemon; it needs a git workspace; a bad pattern is a 400; matches are not highlighted in regex mode, since the
browser would have to run the pattern); **Restore this version** on a Timeline commit (puts the file as that commit had it into the
editor, unsaved, so undo and the usual save apply; a file renamed since then is not found under its old name). Also fixed: **a
folder with nothing in it was not listed** (git lists files, not folders), so a new empty folder vanished from the tree.
**Not done:** replace in many files, comparing an old version with the file on disk, outlines and highlighting for more languages
(new packages), find references and rename symbol (they change many files and need the same care as replace).

