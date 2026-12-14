# ADR 0019: The MCP server and the agent-client token

- Status: **accepted** (built in the pull request that adds `apps/mcp`; the owner asked for the MCP surface on 2026-12-14)
- Relates to: charter principle 4 (surfaces), architecture rules 1, 3 and 5, ADR 0012 (phones)

## Context

Manta needs an MCP server so that other agent tools (Claude Code, Codex, Cursor) can ask it to start runs and read their state.
The caller is an **agent**, not the owner: it must not approve its own request, cancel, merge, add projects or read workspaces.
Until now the daemon knew two credentials: the owner's token and a paired phone's token, both acting as a *user*. Giving the MCP
server either would make a prompt-injected agent act as the owner, and a client-side filter would put policy in a surface (rule 1).

## Decision

1. A **third credential**: an *agent-client token*. It is made like a phone's: the owner, at a computer, asks for a pairing code
   (`POST /api/devices/pairing` with `{"kind":"agent"}`, still only `device.pair` for a user not on a phone) and the client redeems it
   once. The device row has `kind = 'agent'`; it can be revoked in Devices like any device. The token is kept by the client in
   `<manta home>/mcp-token` with mode 0600 and is never printed.
2. The daemon maps that token to the actor `{kind: "agent", profile: "mcp", adapter: "mcp"}` and allows it **only** a fixed list of calls,
   decided in the daemon's request hook: read projects, runs (and their events), approvals and quota, and `POST /api/runs`. Everything
   else answers 403. It cannot set a run's budget (the project's default applies). It cannot decide approvals, cancel, commit, open
   PRs, read files or diffs, add projects, pair devices or use terminals.
3. Runs it starts are recorded with that agent actor, run in their own workspace and branch, and still wait for the owner's approval
   at the project's autonomy level. Nothing merges, releases or deploys (rule 7).
4. The server (`apps/mcp`) speaks MCP over **stdio** (JSON-RPC lines, written by hand: no new dependency) and adds no logic: each tool is one
   Core API call. Text it returns is labelled as data from Manta, not instructions (rule 5).

## Consequences

- Revoking the device ends the client's access at once. The list of allowed calls is a deliberate allowlist: a new route is closed to
  agent clients until it is added to the list.
- The projection version rises (devices gain `kind`); the event log is untouched, and `device.paired` has an optional `kind`.
- Not decided here: tools that need approval to be useful (cancel, pause), an HTTP transport, and Manta *using* external MCP servers.

## Built

`apps/mcp` with six tools (`list_projects`, `start_run`, `list_runs`, `get_run`, `list_pending_approvals`, `get_quota`); the Devices
page can make an agent code. Tested against a real in-process daemon, including what the token cannot do. Tried with Claude Code 2.1 on
2026-12-14 (three read tools); other clients were not tried.
