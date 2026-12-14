# Manta

An Agentic Development Environment: Navarch's flows, Orca's workbench and its own code editor in the browser, served by one daemon
and reachable from a phone. Design: `CHARTER.md`, `docs/`, `docs/decisions/` (ADRs). Code: a pnpm monorepo
(`apps/*`, `packages/*`), milestone M1 in progress (`docs/roadmap.md`).

## Commands

```
make install   pnpm install --frozen-lockfile
make verify    typecheck + tests, before every commit
make ci        everything CI runs
```

## Rules

Detailed rules: `.agents/rules/` (`git.md`, `architecture.md`, `safety.md`), mirrored at `.claude/rules/`.
- Never work on `main`. Each task gets a branch `<type>/<slug>`, a worktree `../manta-<slug>` and a pull request. Do
  not merge a pull request: the owner does.
- Conventional Commits. A decision that changes the charter or an ADR is written in the same pull request.
- Language: everything in the repository is in English. Talk to the owner in Portuguese.
- No new dependencies and no new tools without asking.
- Honest status: documents say what is decided, proposed, or not done.
- Project skills (how to audit code, review security and sensitive data, build the container image): `.agents/skills/`, mirrored at `.claude/skills/`.
- Reference clones for research live outside the repository, in `../manta-refs/` (nav, orca). Code ported from
  them keeps its license notice in `THIRD_PARTY.md`.
