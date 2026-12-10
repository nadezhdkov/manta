# Third-party code and components

Parts of Manta come from other projects and stay under their own licenses (LICENSE, section 4). Every ported file names
its origin in a header comment and is listed here.

| Origin | License | What Manta uses | Where |
|---|---|---|---|
| [Navarch](https://github.com/nadezhdkov/nav) | MIT, © 2026 nadezhdkov (same owner), commit `dd656c9` | core packages ported in M1 ([ADR 0002](docs/decisions/0002-foundation.md)) | see the table below |
| [Orca](https://github.com/stablyai/orca) | MIT, © 2026 Lovecast Inc. | design ideas; any ported module is listed here with the notice below | none yet |
| [VS Code (Code - OSS)](https://github.com/microsoft/vscode) | MIT, © Microsoft Corporation | reference only: its web server was run as a separate program until it was removed (ADR 0013); nothing of it is in Manta ([ADR 0003](docs/decisions/0003-vscode-in-the-browser.md)) | none yet |
| [TypeScript](https://github.com/microsoft/typescript-go) (`typescript` 7.x, the native compiler) | Apache-2.0, © Microsoft Corporation | its `--lsp --stdio` language server, started by the daemon for the editor (`packages/lsp`, [ADR 0013](docs/decisions/0013-own-code-editor.md)); the npm package is a dependency, so it goes into the desktop installer too (about 27 MB per OS, not yet measured in an installer) | none (not modified) |
| [Tauri](https://github.com/tauri-apps/tauri) | MIT or Apache-2.0, © Tauri Programme | the desktop window (`apps/desktop`), a Rust dependency; on Linux it uses the system WebKitGTK | `apps/desktop` |
| [Node.js](https://github.com/nodejs/node) | MIT, © Node.js contributors | the binary bundled by `make desktop-build` to run the daemon inside the installer | `apps/desktop` (build output only) |
| [Inter](https://github.com/rsms/inter) | SIL OFL 1.1, © 2016 The Inter Project Authors | the UI font, served as woff2 files from the npm package `@fontsource-variable/inter` | `apps/web` (bundled into `apps/web/dist`) |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) | SIL OFL 1.1, © 2020 The JetBrains Mono Project Authors | the code font, from `@fontsource-variable/jetbrains-mono` | `apps/web` (bundled into `apps/web/dist`) |

The two fonts are used unmodified; their full license text is the `LICENSE` file inside each npm package.

## Ported from Navarch

Each file names its origin in a header comment. "Trimmed" means features Manta does not have yet were left out.

| Manta | From Navarch | Changes |
|---|---|---|
| `packages/contracts/src/ids.ts` | `packages/contracts/src/ids.ts` | own monotonic ULID instead of the `ulid` package; Manta's id prefixes |
| `packages/contracts/src/status.ts` | same | none (task and run state machines) |
| `packages/contracts/src/redact.ts` | same | device token prefix `mt[dr]_` |
| `packages/contracts/src/events.ts` | same | trimmed to the v1 core; adds `workspace.*`; `run.created` points at a workspace |
| `packages/contracts/src/grant.ts` | `ToolGrant` in `packages/contracts/src/adapter.ts` | none |
| `packages/contracts/src/names.ts` | `apps/daemon/src/orchestrator/names.ts` | sea creatures instead of ships |
| `packages/event-store/src/chain.ts` | `apps/daemon/src/events/chain.ts` | no unhashed "legacy" prefix |
| `packages/event-store/src/schema.ts`, `projections.ts`, `store.ts` | `apps/daemon/src/events/` | trimmed; workspaces; invariants on parents; projections versioned by `PRAGMA user_version` |
| `packages/contracts/src/adapter.ts` | `packages/contracts/src/adapter.ts` | a task runs in a `workspace` (`WorkspaceHandle`), not a "sandbox"; no container kind; `ToolGrant` is in `grant.ts` |
| `packages/adapter-kit/src/process.ts` | `packages/adapters/kit/src/process.ts` | without the container sandbox hook (Navarch ADR 0069), which Manta has not decided on |
| `packages/adapter-kit/src/result.ts` | `packages/adapters/kit/src/result.ts` | `MANTA_*` secret variable names; no legacy prefix |
| `packages/adapter-kit/src/retry.ts` | `packages/adapters/kit/src/retry.ts` | none |
| `packages/adapter-claude-code/src/` | `packages/adapters/claude-code/src/` | a task runs in a workspace; `parsePattern` from `@manta/policy`; no interactive session mode (Navarch ADR 0074) |
| `packages/adapter-claude-code/test/` | `packages/adapters/claude-code/test/` | fake CLI trimmed to the scenarios Manta uses (Navarch's team, compete, spec and review scenarios left out); new tests for permission rules, session fallback and the agent's environment |
| `packages/adapter-codex/src/` | `packages/adapters/codex/src/` | a task runs in a workspace |
| `packages/adapter-codex/test/` | `packages/adapters/codex/test/` | new tests for the agent's environment, read-only and network grants, cancel and health |
| `packages/contracts/src/flow.ts` | `packages/contracts/src/flow.ts`, `FlowProblem` in `studio.ts` | `manta/v1`; only `trigger`, `agent`, `action`, `approval` and `loop` nodes (no `github`, `team`, `compete`, `subflow`, `parallel`) |
| `packages/flow-engine/src/expr.ts`, `render.ts` | same | none |
| `packages/flow-engine/src/check.ts`, `flow.ts` | same | trimmed to the five node types; only the `verification.run` action; no plan revision, subflow catalog or PR step |
| `packages/flow-engine/test/flow.test.ts` | `test/flow.test.ts`, `test/progress.test.ts` | trimmed; new tests for refused node types, the Navarch `apiVersion`, approval with `when`, and `progress` |
| `flows/task.yaml` | `flows/task.yaml` | `manta/v1` |
| `packages/runner/src/command.ts` | `packages/runner/src/shell.ts` | no `sh -c`: a program and its arguments; output delivered in whole lines with UTF-8 decoding; SIGTERM then SIGKILL; `minimalEnv` and `redactedTail` added |
| `packages/contracts/src/verification.ts` | `VerificationCheck`, `VerificationReport` in `packages/contracts/src/work.ts` | without the container sandbox fields |
| `packages/verification/src/index.ts` | `packages/verification/src/index.ts` | no container mode; checks run without a shell; output redacted line by line; `matchesPath` rewritten without a regular expression |
| `packages/verification/test/verification.test.ts` | same | no container tests; checks written as programs; new tests for redaction, timeout, missing programs and matcher speed |
| `packages/agent-runtime/src/runtime.ts` | `packages/agent-runtime/src/runtime.ts` | one task: adapter call to events and the changed files; no container hardening, model router, summary artifacts or setup |
| `packages/agent-runtime/src/profiles.ts` | `apps/daemon/src/orchestrator/profiles.ts` | the implementer profile, the instructions builder and the tool grant; `<task>` tags in the prompt are now broken too |
| `packages/orchestrator/src/orchestrator.ts` | `apps/daemon/src/orchestrator/orchestrator.ts` | trimmed to the `task` Flow: no work items, pull requests, subflows, Studio Flows, teams, messages, routing or containers; setup is run by the orchestrator, checks come from the base commit |
| `apps/mantad/src/daemon.ts` | `apps/daemon/src/daemon.ts` | the store, the orchestrator and the gateway only; no schedulers, inbox, GitHub, relay, budgets or devices |
| `apps/mantad/src/server.ts` | `apps/daemon/src/api/server.ts` | the M1 Core API (projects, runs, approvals, events as server-sent events); Host check and a rate limit of its own |
| `test/no-real-agents.ts` | same | no Grok home; `manta-test-` temp root |
| `packages/policy/src/commands.ts` | `packages/adapters/kit/src/commands.ts` | none |
| `packages/policy/src/engine.ts` | `apps/daemon/src/policy/engine.ts` | trimmed to the v1 core; `manta/*` branches; workspace and hand-off actions |

## MIT License text (applies to the MIT components above)

```
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
