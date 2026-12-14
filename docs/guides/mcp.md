# Manta as an MCP server

Lets an agent tool (Claude Code, Codex, Cursor...) start Manta runs and read their state. Decision: [ADR 0019](../decisions/0019-agent-client-token.md).

1. In Manta, **Devices → Connect an agent tool**, "Make a code" (five minutes, works once; computers only).
2. On the same computer: `pnpm --filter @manta/mcp exec manta-mcp pair XXXX-XXXX`. The token is saved in `~/.manta/mcp-token` (mode 0600, never printed).
3. Add the server to the tool, for example for Claude Code:
   `claude mcp add manta -- node /path/to/manta/apps/mcp/src/main.ts` (set `MANTA_URL` if Manta is not on `http://127.0.0.1:7777`).

Tools: `list_projects`, `start_run`, `list_runs`, `get_run`, `list_pending_approvals`, `get_quota`.

What it cannot do, by design (the daemon refuses it, whatever the client sends): approve or reject, cancel, set a budget, commit,
open pull requests, read files or diffs, add projects, pair devices, open terminals. A run it starts is its own workspace and
branch, waits for **your** approval at the project's autonomy level, and nothing is merged. Revoke it in Devices at any time.

Not built: an HTTP transport, tools to cancel or pause, and Manta using other MCP servers. Tried on 2026-12-14 with Claude Code 2.1 (`--mcp-config`): it listed the tools and called `list_projects`, `get_quota` and `list_pending_approvals`. Codex and Cursor were not tried.
