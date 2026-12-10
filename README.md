<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/manta-banner-dark.svg">
    <img src="docs/assets/manta-banner-light.svg" alt="Manta: Agentic Development Environment" width="960">
  </picture>
</p>

<h3 align="center">An Agentic Development Environment you can carry.<br>Run, watch and steer coding agents as a flow, a workbench or an editor, from the desk or from your phone.</h3>

<p align="center">
  <a href="#the-idea">The idea</a>&nbsp;·&nbsp;
  <a href="#where-things-stand">Status</a>&nbsp;·&nbsp;
  <a href="CHARTER.md">Charter</a>&nbsp;·&nbsp;
  <a href="docs/roadmap.md">Roadmap</a>&nbsp;·&nbsp;
  <a href="docs/decisions/">Decisions</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-M1%20starting-a89af5" alt="Status: M1 starting">
  <img src="https://img.shields.io/badge/local--first-yes-34d399" alt="Local-first">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-source--available-7364cb" alt="License: source-available"></a>
</p>

A traditional IDE is centered on writing code. Manta is centered on the whole process around it: the agents that write
the code, the plan you approve, the review, the checks, and the machine where it all runs. It joins three things:

- **Flows** from [Navarch](https://github.com/nadezhdkov/nav): issue → plan → approval → implement ⇄ verify → review →
  draft PR, with a policy, budgets and a full event log.
- **The workbench** from [Orca](https://github.com/stablyai/orca): every task in its own worktree, with terminals,
  agent chat and diff review.
- **The editor** is Manta's own, on CodeMirror 6 ([ADR 0013](docs/decisions/0013-own-code-editor.md)): any workspace
  opens in the browser, with the agent's changes drawn in the code as they happen.

> [!NOTE]
> **Only the design exists so far (M0 done, M1 starting).** This repository is the [charter](CHARTER.md), the [research](docs/research/), the
> [architecture](docs/architecture/overview.md) and the [decisions](docs/decisions/). Nothing runs yet.

## Quick start

```
make start       # the first time it also installs and builds; then starts Manta and opens your browser, signed in
```

That is all on a computer (needs Node 24+ and pnpm). `make login` prints a sign-in link if the browser did not open. Manta also has its own window (Tauri; Linux tested, Windows and macOS not): [docs/guides/desktop.md](docs/guides/desktop.md). To use Manta from a phone, see
[docs/guides/phone.md](docs/guides/phone.md) ("Using Manta from a phone": Tailscale and a pairing code); with
`MANTA_PUBLIC_URL` set, `make start` also prints a pairing code for the phone.

## The idea

**Every run is a workspace.** Follow it as a graph, step into its terminal or chat, open it in the editor, hand it back to
the agent, from any device. One daemon, `mantad`, owns the work on your machine or your server; every screen (desktop
browser, phone app, CLI, VS Code) is a client of it.

<details>
<summary><b>Why not just Navarch, or just Orca?</b></summary>

Navarch runs agents unattended and shows you a graph, but you cannot step in. Orca gives you terminals and chat, but no
declared workflow, budgets or policy, and its phone path depends on a hosted relay. Manta keeps the best of each and
adds a full IDE. Details in [docs/research/comparison.md](docs/research/comparison.md).

</details>

## Where things stand

| Piece | State |
|---|---|
| Analysis of Navarch, Orca and VS Code | written ([docs/research/](docs/research/)) |
| Charter, architecture, decisions 0001–0007 | accepted |
| Visual identity | accepted ([docs/brand.md](docs/brand.md)) |
| Code | M1 starting ([roadmap](docs/roadmap.md)) |
| Editor | Manta's own (CodeMirror 6); VS Code was removed ([ADR 0013](docs/decisions/0013-own-code-editor.md)) |

## License

[Manta Source-Available License 1.0](LICENSE): you may use Manta for your own work and contribute to it; you may not
resell it, host it for others, or publish your own fork or competing product. Third-party parts keep their own licenses
([THIRD_PARTY.md](THIRD_PARTY.md)).
