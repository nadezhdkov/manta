# Feature comparison and what Manta keeps

Each row says where a capability is strongest today and what Manta does with it. **Keep** = in v1, **Later** = after
v1 if it earns its place, **No** = out of scope ([CHARTER.md](../../CHARTER.md), section 3). Milestones refer to the
[roadmap](../roadmap.md).

## Overlap: what both Navarch and Orca do

| Capability | Navarch | Orca | Manta |
|---|---|---|---|
| Worktree per task | per run, `navarch/<run>/…`, config read at the base commit | per workspace, rich lifecycle (setup/archive scripts, shared dirs, `.worktreeinclude`) | **Keep** Orca's lifecycle with Navarch's rule of reading config at the base commit (M1–M2) |
| Several agents at once | declarative: Flows, team mode with a lead, compete mode | agent-driven: a coordinator starts workers through the CLI | **Keep** Flows and team mode; worker messages from Orca as a Flow node later (M4) |
| Agent integrations | 9 headless adapters | ~30 agents, terminal and structured chat | **Keep** Claude Code and Codex in both modes first; add others per demand |
| Phone | PWA, Tailscale or own E2E relay, Web Push (VAPID) | native app, hosted relay and push gateway | **Keep** PWA + Tailscale + own relay; Orca's phone *features* (terminal, files, commit) |
| GitHub issues | Inbox with triage outside runs | GitHub, GitLab, Linear, Jira task lists | **Keep** GitHub Inbox; others **Later** |
| Remote access | daemon on loopback, devices paired | Remote Orca Server, paired clients | **Keep** one model: `mantad` anywhere, every client is remote |

## Only Navarch

| Capability | Manta |
|---|---|
| Flows in YAML, approval gates, autonomy levels 0–3 | **Keep** (M1) |
| Policy Engine with actors (user, agent, phone, approver) | **Keep** (M1) |
| Event log in SQLite, audit hash chain | **Keep** event log (M1), hash chain **Later** |
| Budgets (billed vs plan), quota waits, Model Router | **Keep** budgets and quota waits (M2), router **Later** |
| Away mode with an approver model | **Later** (M4) |
| Concierge chat, MCP server | **Later** |
| Flow Studio, compete mode, subflows | **Later** (M4+) |
| Specs, traceability, morning summary, webhooks, schedules | **No** for v1 |

## Only Orca

| Capability | Manta |
|---|---|
| PTY terminals that survive reloads, scrollback on reconnect | **Keep** (M2) |
| Chat ⇄ terminal on the same session, fork, plan mode | **Keep** chat and terminal (M2), fork **Later** |
| Diff review with notes sent back to the agent, commit and PR drafts | **Keep** (M2) |
| Monaco editor | **Keep** for phones and diffs (M2–M3) |
| SSH hosts, per-workspace cloud VMs | SSH **Later** (M4), cloud VMs **No** |
| Phone terminal accessory row, Live mode, dictation, attachments | **Keep** (M3) |
| Embedded browser, design mode, computer use | **No** for v1 |
| Bots on Slack/Linear/GitHub, automations | **No** for v1 |

## Only VS Code

| Capability | Manta |
|---|---|
| Full workbench: extensions (Open VSX), language servers, debugger, search, terminal | **Keep** in the browser, per workspace (M1) |
| Live view of files an agent changes | **Keep**, comes free with the file watcher (M1) |
| Manta extension inside VS Code (run state, ask the agent) | **Keep** (M2) |

## New in Manta (in none of the three)

1. **Step in, step out.** A run's workspace can be taken over by the human (pause the agent, open the terminal or VS
   Code, fix, hand back with a note), and the Flow resumes from the same node.
2. **Interactive Flow node.** A node whose work is a live session the human drives, so a Flow can mix unattended and
   hands-on steps.
3. **One workspace, three views.** Flow (graph and approvals), Workbench (terminals, chat, diff), Code (VS Code), from
   the same URL on every device.
