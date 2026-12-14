# Threat model

**Status: proposed.** Written by an agent from the code and the ADRs as they are on `main` (2026-12-14); the owner has not
reviewed it. It says what each protection is **and where it was read**; a row marked *gap* or *not checked* is not a
promise. Rule: nothing here may say "secure". It says what was looked at. The checklist for reviewing it lives in
`.agents/skills/manta-security/`.

## What Manta is, for this purpose

A daemon that runs on the owner's computer, starts agents (`claude`, `codex`) and terminals **with the owner's operating-system
rights**, keeps their prompts, diffs and output in an append-only event log, and serves a web UI to the owner's browser and to
paired phones. Nothing is hosted by us; there is no account and no hosted backend (CHARTER §2).

## Assets

| Asset | Why it matters |
|---|---|
| The owner's computer and files | an agent or a terminal acts with the owner's rights |
| The owner's repositories (and `.env` files inside them) | source and secrets of other projects |
| Agent credentials (`~/.claude`, `~/.codex`, API keys in the environment) | cost and access |
| Manta's own secrets: daemon token, device tokens, VAPID private key | they open the daemon |
| The event log (`<home>`) | prompts, diffs, summaries and terminal-related events; append-only, so a stored secret stays |
| Provenance: what ran, who approved | the owner's trust in the history |

## Actors and trust boundaries

1. **Owner at a computer**: holds the daemon token. Full rights.
2. **Owner's paired phone**: a device token; fewer rights, set by [ADR 0008](../decisions/0008-what-a-phone-may-do.md) (no new projects, no
   editor, terminals and file edits only with a grant).
3. **Another process or user on the same computer or network**: should reach nothing.
4. **An agent**: model output, not trusted; it acts only through its grant.
5. **Repositories, issues, pull requests, file contents, agent text**: **data, never instructions** (architecture rule 5), and the
   main route for prompt injection.
6. **A push service** (Google, Mozilla, Apple, Windows): sees that a message was sent and its size, not its content (ADR 0012).
7. **Third-party code** (dependencies today; modules later, [ADR 0011](../decisions/0011-modules.md), proposed).

## Threats, protections and what was read

| # | Threat | What is in place (where) | Gap or not checked |
|---|---|---|---|
| T1 | A local process or a website reaches the daemon | daemon on a random loopback port behind nginx on `127.0.0.1` ([ADR 0007](../decisions/0007-nginx-edge.md)); `Host` allowlist (`server.ts`, nginx); token required at nginx **and** in the daemon (constant-time compare); per-address rate limit, body limit 64 KiB | the nginx edge is optional (`MANTA_NGINX=auto|on|off`): without it the daemon serves directly, with its own limits; same-machine users share loopback |
| T2 | A stolen or lost phone | device token stored as a **hash**; owner can revoke it from a computer, which also drops its push subscription; terminal and edit are opt-in grants (ADR 0008); `/api/pair` limited to 6 tries a minute, codes burn after five wrong ones | **device tokens do not expire** (ADR 0012, "not decided"); a granted phone is a shell with the owner's rights |
| T3 | A secret ends up in the event log, a log line, an error or a URL | `redact()` removes well-known shapes (`sk-ant-`, `sk-`, GitHub, Slack, AWS, Manta device tokens, PEM keys) and registered values; applied by `EventStore.append` to every payload, and also in the agent runtime, orchestrator summaries, health details, run errors, nginx errors; nginx logs without query string or `Authorization`; error responses say `internal error` | [ADR 0017](../decisions/0017-central-redaction.md): `EventStore.append` masks every string of every payload, and the agent still gets a masked prompt's original from a private table until the run ends; **events written before it are not rewritten**; the original prompt is plain text in `manta.db` (mode 600) meanwhile; a secret of another shape (a password, a JWT, a cloud key of another format) is caught only if registered; terminal I/O is a stream the owner types into: not checked whether any of it is stored |
| T4 | An agent sees secrets | `scrubbedEnv` gives an agent an **allowlist** of the daemon's environment (`AGENT_ENV_ALLOW`: `PATH`, `HOME`, locale, `XDG_*`, proxy and certificate variables, `ANTHROPIC_*`, `CLAUDE_*`, `OPENAI_*`, `CODEX_*`, `SSH_AUTH_SOCK`), plus names the owner releases with `MANTA_AGENT_ENV`; `GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_PAT`, `MANTA_GITHUB_TOKEN`, `OPENROUTER_API_KEY` and every `MANTA_SECRET_*` are removed even if released; verification commands get `minimalEnv`; terminals get only `PATH HOME USER LOGNAME LANG LC_ALL LC_CTYPE TZ SHELL`; the language server gets a short allowlist | a variable the owner releases reaches the agent, and the agent's own key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) does by design; a secret hidden in a *allowed* variable (a URL with a password in `HTTPS_PROXY`) is not seen; the agent can read the owner's `~/.claude`, `~/.codex` and repositories because it runs as the owner |
| T5 | An agent runs a dangerous command or writes outside its workspace | per-adapter enforcement, declared in `capabilities().enforcement`: `claude-code` checks each command against the allowlist (`exact`); `codex` relies on an OS sandbox that confines writes to the workspace and blocks network (`sandbox`); policy decides every side effect with its actor; autonomy levels | Manta has no sandbox of its own: confinement is as strong as the adapter's mechanism; not tested against a hostile agent |
| T6 | Prompt injection from a repository, issue or file | rule 5; the human node and approvals (policy `require_approval` below autonomy level 2 for verification commands); nothing merges, releases or deploys on its own (rule 7) | not checked: every place agent or repository text is shown or reused (for example a summary used as a prompt, the review notes prompt) |
| T7 | A client's path escapes the workspace | file routes clean and confine paths (`cleanPath`, `FileError`); the phone gets a restricted listing | not checked in depth (symlinks, race between check and use) |
| T8 | Cross-site scripting in the web UI | strict CSP served by the daemon and nginx; the UI has no `v-html`; the service worker never caches `/api/` or `/code/` | CodeMirror and any markdown or log rendering: not checked |
| T9 | Private files readable by other local users | `<home>` and `worktrees` created with mode 0700, and **made 0700 at every start if they already existed looser** (`private-files.ts`, tested; found by the first audit, 2026-12-14); the database files (`manta.db`, `-wal`, `-shm`) are set to 0600; `token` and `vapid.json` 0600; nginx config 0600 (it holds the token) | only group and other bits are removed (a stricter mode stays); not on Windows; a home on a shared or network folder, backups and the future container volume are not covered |
| T10 | A malicious or compromised dependency | frozen lockfile; install scripts listed (`allowBuilds`); a new dependency needs the owner's approval; ported code listed in `THIRD_PARTY.md` | no scanner is configured (adding one is the owner's decision); `node-pty` is compiled on install |
| T11 | Push notifications used to leak or to reach arbitrary hosts | opt-in per phone; content is Manta's own wording only; endpoints limited to known push services over https, no redirects, with a timeout (ADR 0012) | not tried on a real phone |

## The container (proposed work, nothing built)

These are the assumptions the Docker ADR must start from; each one comes from a row above.

- **Rule 6** (T1): the daemon binds loopback today. The edge (nginx) is the one piece that should face the container's
  interface, with the daemon on its own loopback behind it, and the host publishes the port only on `127.0.0.1`. This needs a
  configurable bind address; the default stays loopback.
- **Credentials** (T3, T4): nothing in a layer, `ARG`, `ENV` or the build context. Agent credentials arrive at run time as a
  mounted file or a variable, and the scrub list is not a boundary (use an allowlist for the agent's environment inside the image).
- **Volumes** (T9): `MANTA_HOME` and the projects are volumes owned by a non-root user; the token stays 0600.
- **Rule 4 has no OS keychain in a container**: the ADR must say what replaces it.

## What to do next (proposals, not decisions)

1. Make redaction **central and on by default** where events are stored, in addition to the call sites. This changes the
   event store, so it needs the owner's decision (and an ADR if it changes rule 2 or 4).
2. Move the agent's environment from a denylist to an **allowlist**.
3. Decide device-token expiry (the open item in ADR 0012).
4. ~~Set an explicit mode on the database file~~ (done: `fix/home-permissions`).
5. A secret scanner in CI is a **new tool**: the owner decides.
