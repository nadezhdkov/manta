# Manta

An Agentic Development Environment: Navarch's flows, Orca's workbench and VS Code in the browser, served by one daemon
and reachable from a phone. Today this repository is the design: `CHARTER.md`, `docs/`, `docs/decisions/` (ADRs). Code
arrives with milestone M1 (`docs/roadmap.md`).

## Rules

- Never work on `main`. Each task gets a branch `<type>/<slug>`, a worktree `../manta-<slug>` and a pull request. Do
  not merge a pull request: the owner does.
- Conventional Commits. A decision that changes the charter or an ADR is written in the same pull request.
- Language: everything in the repository is in English. Talk to the owner in Portuguese.
- No new dependencies and no new tools without asking.
- Honest status: documents say what is decided, proposed, or not done.
- Reference clones for research live outside the repository, in `../manta-refs/` (nav, orca, vscode). Code ported from
  them keeps its license notice in `THIRD_PARTY.md`.
