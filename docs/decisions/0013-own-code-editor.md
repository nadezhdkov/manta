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
- **Which editor is shown:** a switch on the Project page, remembered in the browser: *auto* (the default: VS Code, and Manta's
  own where VS Code cannot start, as on Windows), *Manta editor*, *VS Code*. VS Code stays; nothing is removed.
- The phone's Files screen uses the same CodeMirror component (read; edit with the owner's grant), replacing a plain textarea.
- **New dependencies** (allowed by the owner for this): `@codemirror/{state,view,commands,language,search,autocomplete}`,
  `@codemirror/lang-{javascript,json,css,html,markdown,python,yaml}`, `@lezer/highlight`, exact versions, MIT. Each language is its
  own lazily loaded chunk; the editor itself is loaded when first shown.
- **The look uses the app's tokens** (`--surface`, `--text`, `--syn-*`, ...), so every theme, including Acrylic, repaints it with
  no generated theme file (VS Code needs one).
- **Content-Security-Policy:** the app's `style-src 'self'` refuses the `<style>` element CodeMirror adds to a page. The editor
  therefore lives in a **shadow root**, where its styles are a constructable stylesheet (allowed). One thing remains refused and is
  harmless: CodeMirror's `style="tab-size: …"` attribute (the tab width is set in the theme instead), which logs one CSP message.

## Update, 2026-12-09 (later, owner): the own editor becomes the main one

The owner saw that the VS Code server package we install is **Linux x64 only** (so macOS and Linux ARM have no editor either, not
only Windows) and that building our own VS Code server for each OS is a pipeline of days per OS plus a monthly upkeep. Decision:
**the own editor is the way forward on every OS; VS Code stays as an option where it runs.** The default becomes the own editor
once the first stages below are in; until then *auto* stays as described. The target look and layout is the one of a reference
the owner shared (an agent IDE: explorer with an *Opened editors* section, tabs with file icons, breadcrumb, the agent's changes
drawn inside the code, terminal below, agents panel on the right). Only the layout and ideas are taken, with our own icons and themes.

Stages (each its own pull request, in this order):

- **E1, in this pull request:** polish. Tabs, file badges, breadcrumb, *Opened editors*, a search panel in the theme, no font ligatures.
- **E2 (done in its own pull request):** the agent's changes inside the code: lines added and removed drawn in the editor from the workspace diff, a gutter mark,
  "view diff". The most valuable piece, because it joins the editor to the Review screen.
- **E3 (done in its own pull request):** new file / folder, rename and move, delete (the owner at a computer only, in a workspace the owner holds; policy action `workspace.file.manage`, one event each, paths never content; nothing is overwritten, nothing leaves the workspace, symlinks are never followed), search across files (plain text through `git grep`, secrets hidden from a phone), go to file (Ctrl P, fuzzy), and the sidebar's Search (Ctrl Shift F).
- **E4:** Outline (symbols of the open file) and Timeline (the file's git history).
- **E5:** language servers (completion, errors, go to definition) and the *Problems* tab.
- **Not planned yet:** inline "Tab to accept" suggestions and `@file` context chips in the chat; both need a model in the loop.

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
