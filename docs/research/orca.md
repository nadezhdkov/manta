# Orca: what it is and what Manta takes

Source: `github.com/stablyai/orca`, commit `ab2e2863` (2026-12-08), version 1.4.214, MIT, © Lovecast Inc. Read with its
README, `AGENTS.md`, `mobile/README.md`, `cloud/README.md` and the docs site under `docs/site/content/docs/`.

## In one paragraph

"Next-gen IDE for parallel agentic development." An Electron desktop app (React, Zustand, Tailwind, shadcn, xterm.js,
Monaco) where every task is a git worktree with its own agent terminals, editor tabs and browser tabs. Around it:
structured chat for ~20 agents, orchestration of worker agents, SSH hosts, a headless `orca serve`, per-workspace cloud
VMs, a React Native mobile app, and a hosted relay and push gateway run by the company.

## Shape of the code

~43 k files tracked. Too large to fork and maintain alone: `src/main/` has one folder per integration (claude, codex,
cursor, gemini, grok, kilo, kimi, qwen, …, jira, linear, gitlab, bitbucket, azure-devops), plus native helpers per OS
(`native/`), a mobile app (`mobile/`, Expo + React Native), and cloud services (`cloud/`: relay cells, director, push
gateway, connector contract). It ships several times a day.

| Area | Where | Notes |
|---|---|---|
| Desktop app | `src/main`, `src/renderer`, `src/preload` | Electron main + React renderer; `vite.web.config.ts` also builds the renderer for the browser |
| Terminal host | `src/main/daemon`, `native/orca-terminal-host` | PTY sessions that outlive the window; history, admission, relay transport |
| Editor | `monaco-editor` 0.55, `src/main/editor` | Monaco with autosave, conflict detection, format on save, blame, changes view |
| Chat | `src/main/native-chat`, `src/main/acp` | Structured chat over each agent's protocol (ACP, stream-json, …) |
| CLI | `src/cli` | `orca` / `orca-ide`: worktrees, terminals, orchestration, browser, automations, computer use |
| Mobile | `mobile/` | Expo, xterm in a WebView, libsodium/tweetnacl, push via the hosted gateway, RPC on port 6768 |
| Cloud | `cloud/` | Relay (director + cells), push gateway (APNs/FCM), connector contract for Slack/Linear/GitHub bots |

## Strengths (take the ideas)

1. **Worktree lifecycle.** Create in the background, start-from picker (base ref, branch, SHA, remote branch), setup and
   archive scripts, `worktree.sharedDirectories` (link `node_modules`), `.worktreeinclude` (copy `.env`), preserved
   branches on delete. Per-repo `orca.yaml` with strict parsing and limits.
2. **Terminals that survive.** A terminal host process keeps PTYs alive across window reloads and restarts; scrollback
   is hydrated on reconnect, including on the phone.
3. **Chat or terminal, same session.** A conversation moves between a structured chat view and the raw CLI without
   losing context; fork a response; plan mode; resume after restart.
4. **Review loop.** Diff viewer, notes on changed lines sent back to the agent, commit and PR drafts from the diff, CI
   failures and review comments sent to an agent.
5. **Ways to run.** Local, SSH host (agents and git on the remote, UI local), Remote Orca Server (`orca serve`, clients
   pair over Tailscale), per-workspace cloud VM. "Agents keep running when the laptop sleeps."
6. **Mobile that can work, not only watch.** File tree, edit and save text files, stage and commit, terminal with an
   accessory row (Tab, Shift+Tab, Ctrl/Alt latches), Live typing mode, dictation, photo attachments, quick commands,
   start an agent on a workspace, multiple hosts in one list.
7. **Agent-driven orchestration.** A coordinator agent uses the CLI to create tasks and start workers in their own
   worktrees, with messages, heartbeats and decision gates. Complements Navarch's declarative Flows.
8. **Design discipline.** A style guide with tokens, "never steal focus", cross-platform as a first-class concern.

## Weaknesses (from Manta's point of view)

1. **Size and pace.** Forking means rebasing on a moving target of tens of thousands of files.
2. **Hosted pieces.** The phone reaches the desktop through Orca's relay and push gateway; the source is open but the
   deployment is the company's. Manta wants self-hosted only.
3. **No declarative workflow, budgets or policy.** Orchestration is agent-driven; approvals are per tool call; usage is
   tracked but not budgeted.
4. **Editor-first, not IDE-first.** Monaco without extensions or language servers; "run type-checkers in a terminal".
   VS Code in the browser fills that gap in Manta.
5. **Native app.** Needs store accounts, builds per platform and a push gateway with APNs keys.

## What Manta takes

Ideas and, where it saves real work, small ported modules with Orca's MIT notice kept (`THIRD_PARTY.md`).

| Take the idea | Port code (candidates, check in M2) | Leave |
|---|---|---|
| Worktree lifecycle and `orca.yaml` keys (as `.manta/project.yaml`), terminal host that survives, chat ⇄ terminal, diff notes to the agent, ways to run, mobile accessory row and Live mode, coordinator/worker messages | Terminal host protocol, xterm.js configuration, structured-chat adapters for Claude Code and Codex, `.worktreeinclude` handling | Electron shell, React renderer, native helpers, hosted relay and push, bots and connectors, computer use, embedded browser, 20+ agent integrations |
