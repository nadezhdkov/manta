# Charter (draft 1)

Name: **Manta**, chosen by the owner: mobility, flow and freedom, the way a manta ray moves. Status: accepted, 2026-12-08.

## 1. Vision

Manta is **one place to run, watch and steer coding agents, from the desk or from the street.**

**Category: an Agentic Development Environment (ADE).** A traditional IDE is centered on writing code. An ADE is
centered on managing the whole development process: the agents that write the code, the plan and its approval, the
review, the tests and checks, and where all of it runs (this machine, a server, the phone in your pocket). The editor is
one surface of an ADE, not its center. (Suggested by the owner, 2026-12-08.)

It joins three things that today live in different tools:

1. **The flow** (from Navarch): a run follows a declared workflow (issue → plan → approval → implement ⇄ verify →
   review → draft PR), with a policy, budgets, approvals and a full event log.
2. **The workbench** (from Orca): every run and every manual task is a workspace with its own git worktree, terminals,
   agent chat, diff review and source control, on this machine or on a remote one.
3. **The editor** (Manta's own, on CodeMirror 6; VS Code was dropped, [ADR 0013](docs/decisions/0013-own-code-editor.md)):
   any workspace opens in the browser, to read code, fix a line or watch an agent edit it live.

All three are served by one daemon and reached from a browser, an installed app on the phone, or a terminal.

**Thesis (one sentence):** in Manta, every run *is* a workspace, so you can follow it as a flow, step into it as a
terminal or chat, and open it as an editor, from any device.

Navarch runs are unattended and give you a graph; Orca workspaces are interactive and give you a terminal. Neither lets
you move between the two on the same piece of work. That is the gap Manta fills.

## 2. Principles

1. **Mobile is a first-class client, not a companion.** Every screen has a phone layout. What cannot fit on a phone
   (the full IDE) has a phone-sized substitute (a viewer with quick edits), never an error page.
2. **Local-first, self-hosted.** The daemon runs on a machine the owner controls: the desktop, a home server or a VPS.
   No account with us, no hosted backend required. A relay, when used, sees only encrypted frames.
3. **The human decides what matters.** Agents never merge, release or deploy. Approvals, budgets and the kill switch
   work the same from every client.
4. **One core, many surfaces.** CLI, web, phone, VS Code extension and MCP server are clients of the same Core API. No
   surface owns logic.
5. **Every state change is an event.** Runs, approvals, agent turns and edits are recorded, so any client can rebuild
   the view and any decision can be explained later.
6. **Reuse before rewrite, own what we ship.** Port proven pieces (with their licenses and notices), but do not fork a
   codebase we cannot maintain alone. See [ADR 0002](docs/decisions/0002-foundation.md).
7. **Minimal in look and in scope.** A small surface done well beats a long feature list. Orca has ~30 agent
   integrations and Navarch has 74 decisions; Manta starts with fewer of both.

## 3. Non-goals (for v1)

- A hosted service, team accounts or billing.
- A native iOS or Android app (the PWA comes first, [ADR 0004](docs/decisions/0004-mobile-pwa-first.md)).
- A desktop app shell (Electron, Tauri). The browser is the desktop client in v1.
- Feature parity with Orca or with Navarch. Each feature has to earn its place in [docs/research/comparison.md](docs/research/comparison.md).
- Microsoft's proprietary VS Code pieces: the Visual Studio Marketplace, Pylance, Live Share, Remote-SSH
  ([ADR 0003](docs/decisions/0003-vscode-in-the-browser.md)).
- Bots on Slack, Linear or Jira, computer use, an embedded browser with design mode. Possible later, not now.

## 4. What exists today

Only this documentation. The code that Manta will reuse exists in Navarch (`nadezhdkov/nav`), Orca (`stablyai/orca`)
and VS Code (`microsoft/vscode`); the analysis is in [docs/research/](docs/research/).

## 5. Milestones

| | Name | Exit criterion |
|---|---|---|
| M0 | Documentation | This charter, the research, the architecture and the first decisions are reviewed and accepted by the owner. |
| M1 | Spike: three surfaces, one daemon | `mantad` starts a Navarch-style `task` run in a worktree; the same worktree opens in VS Code in the browser behind Manta's sign-in; a phone on Tailscale sees the run and the code. |
| M2 | Workbench | Interactive workspaces: PTY terminals that survive a reload, agent chat (Claude Code, Codex), diff review with notes sent back to the agent. A run can be "taken over" by the human. |
| M3 | Mobile | Phone layouts for every screen, terminal accessory keys, push notifications, the end-to-end relay as an alternative to Tailscale. |
| M4 | Flows everywhere | Flow nodes that hand a step to the human (an "interactive" node), Flow Studio, team mode, remote hosts over SSH. |
| M5 | v1.0 | Daily use by the owner for a month without falling back to Navarch or Orca. |

The plan per milestone is in [docs/roadmap.md](docs/roadmap.md).

## 6. Settled questions

Answered by the owner on 2026-12-08 ([ADR 0006](docs/decisions/0006-license-and-defaults.md)):

- **License:** Manta Source-Available License 1.0, proprietary: use and contributions allowed, resale and own forks not.
- **Repository:** a new private repository, `nadezhdkov/manta`.
- **Where the daemon lives:** the owner's PC; the phone reaches it over Tailscale.
- **Identity:** the owner's manta logo, lavender and violet.

Still open, decided in M1: **which VS Code build** ([ADR 0003](docs/decisions/0003-vscode-in-the-browser.md)).
