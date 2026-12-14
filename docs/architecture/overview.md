# Architecture overview

Status: accepted. The rules below are the ones the code is held to (`.agents/rules/architecture.md`); the package list is the M1 plan, and
the [roadmap](../roadmap.md) says what was built since. The VS Code integration of ADR 0003 was removed (ADR 0013). Built on [ADR 0002](../decisions/0002-foundation.md) (Navarch's core),
[ADR 0003](../decisions/0003-vscode-in-the-browser.md) (VS Code) and [ADR 0004](../decisions/0004-mobile-pwa-first.md) (PWA).

## The picture

```
 Clients (all remote, even on the same machine)
 ┌──────────────┐ ┌──────────────┐ ┌───────────┐ ┌──────────────┐ ┌────────────┐
 │ Browser      │ │ Phone (PWA)  │ │ manta CLI │ │ VS Code ext. │ │ MCP client │
 └──────┬───────┘ └──────┬───────┘ └─────┬─────┘ └──────┬───────┘ └─────┬──────┘
        │  HTTPS + WS: Tailscale, LAN, or the E2E relay │               │
 ───────┴────────────────┴───────────────┴──────────────┴───────────────┴──────
 mantad (one process tree on the machine that owns the work)
 ┌─────────────────────────────────────────────────────────────────────────────┐
 │ Edge (nginx, ADR 0007): Host filter, token, rate limits, static UI          │
 │ Gateway: token and device sessions (checked again), Policy Engine, proxies  │
 │ Core API (REST + WS events)                                                 │
 │ ┌──────────────┐ ┌───────────────┐ ┌──────────────┐ ┌─────────────────────┐ │
 │ │ Flow engine  │ │ Workspaces    │ │ Agent runtime│ │ Event store (SQLite)│ │
 │ │ (Navarch)    │ │ worktrees,    │ │ adapters,    │ │ projections, budgets│ │
 │ │ runs, gates  │ │ setup scripts │ │ chat, quotas │ │ devices, push       │ │
 │ └──────────────┘ └───────────────┘ └──────────────┘ └─────────────────────┘ │
 │ ┌──────────────────────────────┐ ┌──────────────────────────────────────┐   │
 │ │ Terminal host (PTYs survive  │ │ Code host: VS Code server per        │   │
 │ │ restarts of the UI)          │ │ workspace, proxied at /code/<ws>/    │   │
 │ └──────────────────────────────┘ └──────────────────────────────────────┘   │
 └─────────────────────────────────────────────────────────────────────────────┘
        │ git, agent CLIs, ssh (later)
   repositories and worktrees on disk (~/.manta/)
```

## Core concepts

| Concept | Meaning | Comes from |
|---|---|---|
| **Project** | A registered repository (or plain folder) on the daemon's machine | Navarch projects, Orca projects |
| **Workspace** | One working copy: a git worktree on its own branch, or a folder. Has terminals, agent sessions, an editor | Orca worktrees |
| **Run** | A Flow executing in a workspace: nodes, approvals, budget, events. Every run has exactly one workspace; a workspace may have none (manual work) | Navarch runs |
| **Session** | A live agent conversation in a workspace, shown as chat or terminal | Orca chat, Navarch ADR 0074 |
| **Terminal** | A PTY owned by the terminal host, attached to a workspace | Orca terminal host |
| **Hand-off** | Moving control of a workspace between an agent and the human, recorded as an event; the Flow waits while the human holds it | new |
| **Device** | A paired client (phone, tablet, other computer) with a short-lived session and a route allowlist | Navarch devices |

## Rules (to carry into `.agents/rules/architecture.md` when code starts)

1. Surfaces hold no logic. The web UI, the CLI, the VS Code extension and the MCP server call the Core API.
2. Every state change is an event. Projections are rebuilt from events.
3. Every side effect passes the Policy Engine with its actor.
4. Agents run with Manta's configuration in their workspace, with a command allowlist; secrets come from the OS
   keychain at runtime and are redacted from events and logs.
5. Text from issues, PRs, repositories and agents is data, never instructions to another agent or to Manta.
6. Proxied services (VS Code server, dev servers) bind to loopback with a random token and are reached only through the
   gateway. The gateway itself sits behind nginx and still checks the token ([ADR 0007](../decisions/0007-nginx-edge.md)).
7. Nothing merges, releases or deploys automatically.

## Clients and screens

| Screen | Desktop browser | Phone |
|---|---|---|
| Home | runs needing you, active workspaces, cost today | same, stacked |
| Flow (run) | live graph, node panel, approvals, timeline | task list, approve/reject, timeline |
| Workbench | tabs and splits: terminals, chat, diff, files | one pane at a time, accessory key row, quick replies |
| Code | VS Code in an iframe at `/code/<ws>/` | Monaco viewer + quick edit; "Open in VS Code" for tablets |
| Fleet | every agent across workspaces as a tree | cards |
| Settings | devices, budgets, agents, projects | devices, read-only rest |

## Stack

- Node ≥ 24, TypeScript, pnpm monorepo, Vitest: same as Navarch, so its packages move over without rewriting. (VS Code
  also needs Node 24 to build.)
- Web: Vue 3, Vite, Pinia, Vue Flow, Tailwind 4, vue-i18n (Navarch's), plus xterm.js and Monaco (Orca's choices).
- Terminal host: `node-pty` in a separate process so the daemon can restart without killing shells.
  **Status (2026-12-09):** `@manta/terminal` runs `node-pty` inside the daemon for now; terminals survive a page reload, not a daemon restart. The separate process is still to do.
- Storage: SQLite (`node:sqlite`), state under `~/.manta/` (`MANTA_HOME` to change it).
- VS Code: see [research/vscode.md](../research/vscode.md).

## Packages (M1)

| Package | Role |
|---|---|
| `@manta/contracts` | ids, run and task state machines, event schemas (Zod), redaction, runtime paths |
| `@manta/event-store` | append-only SQLite log with hash chain, transactional projections, replay |
| `@manta/policy` | Policy Engine: rules by actor and action, command allowlist, task grants |
| `@manta/runner` | Git worktrees for runs: create and remove on `manta/*` branches only, `.worktreeinclude` copies |

Invariants the store enforces when it projects an event: a workspace needs a live project, a run a live workspace, a task
a run; a workspace with an unfinished run cannot be deleted, nor a project with workspaces; run and task transitions
follow their state machines; an approval is decided once and only with one of its choices.

## Runtime layout

```
~/.manta/
  config.yaml          daemon settings
  manta.db             event store and projections
  worktrees/<project>/<workspace>/
  repos/<owner>/<name>/   managed clones
  code/                VS Code server, its extensions and per-workspace user data
  relay/ push/ device-key   identities (0600)
```

Per repository: `.manta/project.yaml` (autonomy level, setup and archive scripts, verify checks, allowlist, protected
paths, shared directories) and `.worktreeinclude`, read at the base commit.
