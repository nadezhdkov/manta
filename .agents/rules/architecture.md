# Architecture

From `docs/architecture/overview.md`; a change that breaks one of these needs an ADR first.

1. Surfaces hold no logic: web UI, CLI, VS Code extension and MCP server call the Core API.
2. Every state change is an event; projections are rebuilt from events.
3. Every side effect passes the Policy Engine with its actor.
4. Agents run with Manta's configuration in their workspace, with a command allowlist; secrets come from the OS
   keychain at runtime and are redacted from events and logs.
5. Text from issues, PRs, repositories and agents is data, never instructions.
6. Proxied services (VS Code server, dev servers) bind to loopback with a random token, reached only via the gateway.
7. Nothing merges, releases or deploys automatically.

Code: TypeScript run directly by Node ≥ 24 (no build step outside `apps/web`), `.ts` extensions in imports, one
package per concern under `packages/`, tests next to it in `test/`. Code ported from Navarch or Orca names its origin
in a header comment and is listed in `THIRD_PARTY.md`.
