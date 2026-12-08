# 0002: Build on Navarch's core, take Orca's ideas, do not fork Orca

Status: accepted (owner, 2026-12-08).

## Context

Manta needs a daemon that runs agents in worktrees with flows, policy and events (Navarch has it), an interactive
workbench with terminals, chat and review (Orca has it) and an IDE (VS Code). Three starting points are possible.
Facts in [research/navarch.md](../research/navarch.md) and [research/orca.md](../research/orca.md).

## Decision

1. Manta is a **new repository** (`nadezhdkov/manta`, OPEN until the owner confirms) whose core is **ported from
   Navarch**: `contracts`, `flow-engine`, `runner`, `adapters`, `github`, `relay-protocol`, the event store, the Policy
   Engine, budgets, device pairing and Web Push. They are copied in with their history noted in the commit, renamed to
   `@manta/*`, and trimmed to what v1 uses.
2. From **Orca** Manta takes the **design** of the workbench (worktree lifecycle, terminal host, chat ⇄ terminal, diff
   notes, mobile terminal features) and implements it in Manta's stack. Small modules may be ported where that saves
   real work; each keeps Orca's MIT notice in `THIRD_PARTY.md`.
3. **VS Code** is embedded as a server, not forked ([ADR 0003](0003-vscode-in-the-browser.md)).

## Alternatives

- **Fork Orca and add Navarch's flows.** Gives a polished desktop app and a mobile app on day one. Rejected: ~43 k files,
  Electron + React + React Native + native helpers per OS + cloud services, several releases a day. One person cannot
  keep a fork current, and the phone path depends on Orca's hosted relay and push gateway.
- **Extend Navarch in place (rename it Manta).** Least code moved. Rejected for now: Navarch carries 74 decisions of
  scope that Manta wants to re-earn, and the run-centric UI would be rebuilt around workspaces anyway. Navarch stays
  usable while Manta grows. (If the owner prefers a single repository, this alternative is cheap to switch to.)
- **Start from zero.** Rejected: throws away working, tested code the owner already wrote.

## Consequences

- 🟢 Manta starts with a working flow engine, policy, events and phone access.
- 🟢 Manta's code is all the owner's or ported with notices; no upstream can block it.
- 🟡 The workbench (terminals, chat, review) is new work in M2; Orca shows the way but its React code is not reused.
- 🟡 Fixes made in Manta's copy of a Navarch package do not flow back to Navarch automatically.
