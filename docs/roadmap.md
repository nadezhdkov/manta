# Roadmap

Milestones are in [CHARTER.md](../CHARTER.md), section 5. Status:

| | Content | Status |
|---|---|---|
| M0 | Documentation: charter, research, architecture, first decisions | done |
| M1 | Spike: three surfaces, one daemon | in progress |
| M2 | Workbench | not started |
| M3 | Mobile | not started |
| M4 | Flows everywhere | not started |
| M5 | v1.0 | not started |

## M0 plan

| # | Task | Status |
|---|---|---|
| 1 | Analyse Navarch, Orca, VS Code ([research/](research/)) | done |
| 2 | Charter, architecture, ADRs 0001–0005 | accepted |
| 3 | Owner answers the open questions ([CHARTER.md](../CHARTER.md) §6): license, repository, VS Code build, where the daemon lives | answered ([ADR 0006](decisions/0006-license-and-defaults.md)) |
| 4 | Visual identity: logo, banner, tokens ([brand.md](brand.md)) | done: owner's logo, banners |
| 5 | Repository scaffolding: `.agents/` rules, `.github/` PR template and CI, `Makefile`, changelog | in M1 #1 |

## M1 plan

Goal: prove the thesis end to end on the smallest surface.

| # | Pull request | Notes |
|---|---|---|
| 1 | Monorepo, toolchain, `make verify` | PR #1: pnpm, Node ≥ 24, TypeScript 7, Vitest 5, CI on Node 24 and 26, `@manta/contracts` (runtime paths, `MANTA_HOME`), `.agents/rules` |
| 2 | Port `contracts`, event store, Policy Engine | in review: `@manta/contracts` (ids, state machines, redaction, core events incl. workspaces), `@manta/event-store` (SQLite log, hash chain, projections with invariants, replay), `@manta/policy` (rules, command allowlist, task grants); 60 tests |
| 3 | Port `runner` + workspaces | done: `@manta/runner` creates and removes worktrees on `manta/*` branches, refuses dirty or main-checkout removal, copies `.worktreeinclude` (literal, gitignored, read at the base commit). reads `.manta/project.yaml` at the base commit (PR #4, `yaml` approved) and runs its `setup` commands (`runSetup`: each command authorised by the caller, no shell, minimal environment, timeout, stops at the first failure). **Not yet:** the daemon wiring `authorize` to the Policy Engine (`cmd.exec`), which comes with `mantad` (#5) |
| 4 | Port `adapters` (claude-code, codex) + `flow-engine` with the `task` Flow | a prompt run in a workspace. Ported in three pull requests: `@manta/adapter-kit` and the adapter contract (#7), the `claude-code` and `codex` adapters (#8), and `@manta/flow-engine` with the `task` Flow (#9). **Not yet:** nothing runs a Flow end to end. The orchestrator that turns `next()` into tasks and events, `@manta/verification` (the `verification.run` executor, #10) and `@manta/agent-runtime` (runs one agent task and records it as events, with the implementer profile) are ported; `@manta/orchestrator` creates the workspace and the run and drives the `task` Flow with them (policy decisions, approvals, retries of transient failures, the fix loop, cancel). **Not yet:** the `mantad` process and its gateway (#5), approval nodes, pause/resume, budget top-ups. Everything is tested against fake CLIs; no real agent has been run |
| 5 | `mantad` gateway: token sign-in, static UI, WS events | `apps/mantad` runs: `MANTA_HOME=... node apps/mantad/src/main.ts` serves the Core API on `127.0.0.1` with a bearer token (`<home>/token`, mode 0600): add a project, start a run of the `task` Flow, follow it (REST and server-sent events), approve, cancel. With nginx installed it starts nginx in front ([ADR 0007](decisions/0007-nginx-edge.md): `Host` filter, token, rate and body limits, unbuffered event streams); `MANTA_NGINX=off` serves directly. The edge tests run against the real nginx and skip where it is not installed (CI has it today). On start the daemon resumes unfinished runs: a task that was running (crash) or interrupted (clean stop) goes back to ready and its agent resumes its session; one interrupted more than 3 times beyond its attempts fails. **Not yet:** the static UI (#6) and sign-in by code, WebSocket (events are server-sent events for now, which need no extra dependency), phone devices (#9). No real agent has been run through it. |
| 6 | Web UI skeleton: Home, Run (graph), Workspace list | `apps/web` (Vue 3 + Vite + vue-router, no CSS framework, brand tokens from `docs/brand.md`): sign in with the token, start a run, follow it live (steps by round of the fix loop, checks and blocking failures, changed files, activity), approve or reject, stop, workspaces by project. `make web-build` writes `apps/web/dist`, which nginx serves (CSP, no inline script); `make web-dev` runs Vite against a running `mantad`. Written new, not copied from Navarch's 52 components. **Not yet:** the flow graph as a drawing (steps are a list), dark/light switch (follows the system), Chat/terminal/editor, i18n, the PWA manifest and offline (#9). Without nginx the daemon serves the UI itself (same CSP, types and cache rules; dotfiles, traversal and symlinks out of the root refused). Opened in a real Chromium against `mantad` with seeded data, not by a person on a phone. |
| 7 | **VS Code spike** ([ADR 0003](decisions/0003-vscode-in-the-browser.md)) | **Measured** for code-server 4.149.0 and OpenVSCode Server 1.109.5 ([research/vscode.md](research/vscode.md#spike-results-2026-12-08-m1-7)): both run under `/code/<ws>/` behind a proxy with their auth off; ~360 MB (OpenVSCode) against ~970 MB (code-server) per open workbench; OpenVSCode is ten months behind VS Code. **Not yet:** extension install from Open VSX, terminal, language server, two workspaces, a phone, our own `reh-web` build. **Choice between them is the owner's** (proposal in the pull request). |
| 8 | Code host: open a workspace in VS Code from the Run screen | idle shutdown | **Done, with OpenVSCode Server 1.109.5** (owner's choice after the spike, [ADR 0003](decisions/0003-vscode-in-the-browser.md)). `make vscode-install` downloads the pinned release (SHA-256 checked before unpacking) into `<home>/vscode`. "Open in VS Code" on the Run and Workspaces screens: `POST /api/workspaces/<id>/code` (policy `code.open`, owner at a keyboard, not a paired phone) starts one server per workspace on a random loopback port with its own auth off and sets a cookie that only `/code/<id>/` receives (HttpOnly, SameSite=Strict, derived from the token); `mantad` proxies HTTP and WebSocket there (Host and Origin kept; Origin checked on upgrades), nginx passes `/code/` through. Events `code.opened` / `code.closed` (user, idle, shutdown, exited). Idle servers (no page open, no request) stop after `MANTA_VSCODE_IDLE_MINUTES` (30). Tested with a stand-in server and, by hand, with the real one in headless Chromium through nginx. **Not yet:** a phone (hidden under 768 px; the Monaco viewer is later), installing an Open VSX extension, the integrated terminal, a language server, two workspaces at once with the real server, restart of the daemon with an editor tab open, other platforms than linux-x64, the editor surviving a hard kill of the daemon (its servers would be left running). |
| 9 | Phone over Tailscale: pairing, Home and Run on a phone | from Navarch's device sessions |

Exit: a run started from the phone, its agent editing files, the same files changing live in VS Code on the desktop.
