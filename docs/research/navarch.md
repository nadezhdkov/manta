# Navarch: what it is and what Manta takes

Source: `github.com/nadezhdkov/nav`, commit `dd656c9` (2026-10-20), MIT, owner's own project. Read with its README,
`AGENTS.md`, `docs/navarch-especificacao.md` (spec v0.11, Portuguese) and the 74 ADRs in `docs/adr/`.

## In one paragraph

A local-first coordination layer for coding agents. A daemon (`navarchd`, Node ≥ 22.18, TypeScript run directly by
Node, SQLite event store) runs **Flows** (`flows/*.yaml`) whose nodes are agents, approvals, actions and GitHub
operations. Each run gets a worktree under `~/.navarch/worktrees/` and a branch `navarch/<run>/…`; it pushes only those
branches and opens PRs only as drafts. Clients: CLI (`navarch`/`nav`), a Vue 3 Web UI that installs as a PWA, a
concierge chat, an MCP server.

## Shape of the code

pnpm monorepo, ~60 k lines of TypeScript and Vue.

| Package | Lines | What it does |
|---|---|---|
| `apps/daemon` | 22 k | REST + WebSocket Core API, orchestrator, policy, notifier, devices, budgets |
| `apps/web` | 17 k | Vue 3 + Vite + Pinia + Vue Flow + Tailwind 4 + vue-i18n; PWA |
| `apps/cli` | 2.8 k | `navarch` commands, concierge chat |
| `apps/relay` | 0.9 k | E2E-encrypted WebSocket relay (ADR 0066) |
| `packages/adapters` | 5.4 k | 9 agent adapters: claude-code, gemini-cli, antigravity, codex, copilot, opencode, kilo, grok, native |
| `packages/contracts` | 3.7 k | Shared types and schemas |
| `packages/flow-engine` | 3.1 k | Flow step function, loops, team, compete, subflows, parallel/join, simulation |
| `packages/runner` | 1.5 k | Worktrees, processes, worktree status and diff |
| `packages/github` | 1.2 k | The only GitHub client (fine-grained PAT in the OS keychain) |
| `packages/knowledge`, `explorer` | 1.4 k | Code index and context compiler |
| `packages/relay-protocol` | 0.7 k | WebCrypto handshake and frames shared by daemon, relay and phone |
| `packages/model-router`, `concierge`, `mcp-server`, `verification`, `agent-runtime` | 1.8 k | Routing, chat agent, MCP, verify checks |

## Strengths (keep)

1. **Flows as data.** Declarative YAML, the run keeps its copy, loops with a fix limit, `approval` nodes gated by an
   autonomy level (0–3), team mode (a lead that delegates), compete mode (N agents + judge), subflows, Flow Studio with
   lossless YAML ⇄ canvas editing (ADR 0033).
2. **Policy Engine.** Every side effect is an action the policy allows or denies by actor (user, agent, phone,
   approver). Paired phones have a route allowlist.
3. **Event log.** Every state change is an event in SQLite with projections; an audit hash chain (ADR 0061).
4. **Safety defaults.** Agents run with Navarch's configuration, not the operator's; a command allowlist; untrusted
   issue text kept as data; secrets in the OS keychain, injected at runtime and redacted.
5. **Cost and quota awareness.** Billed vs plan use (ADR 0023), budgets per run/project/month with holds, waiting for
   quota resets instead of failing (ADR 0005), a Model Router that spreads work across providers (ADR 0013).
6. **Phone without an app store.** PWA, pairing by QR, short-lived device tokens, Web Push with VAPID written on
   `node:crypto`, Tailscale or an own E2E relay whose loader fetches the app through the tunnel (ADR 0066/0067).
7. **Away mode** (ADR 0039): an approver model reviews plans while the owner is busy, with hard rules outside the model.
8. **Live sessions** (ADR 0074): a long-lived `claude` process driven over stream-json, every permission question
   answered by the user in the app.

## Weaknesses (what Manta must fix)

1. **No way to step in.** A run is watched, not worked on. The Worktree tab shows a read-only diff; there is no
   terminal, no editor, no way to fix one line and let the agent continue.
2. **Headless agents only** (except ADR 0074). Agents that ask interactive questions are awkward.
3. **Scope sprawl.** 74 ADRs in about a week: specs, traceability matrices, morning summaries, webhooks, scheduled runs.
   Manta should port the core and re-earn the rest.
4. **Local only for compute.** No SSH hosts or remote execution; the daemon and the worktrees are on one machine.

## What Manta takes

| Take as is (port the package) | Adapt | Leave for later |
|---|---|---|
| `contracts`, `flow-engine`, `runner`, `adapters`, `github`, `relay-protocol`, event store, Policy Engine, budgets, device pairing, Web Push | Web UI (new layout around workspaces), CLI (`manta`), the run → workspace model, autonomy levels | specs, reverse-spec, traceability, morning summary, webhooks, scheduled runs, context compiler, compete mode, Flow Studio (M4) |
