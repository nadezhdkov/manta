# 0005: One worktree and one pull request per task; the repository is in English

Status: accepted (owner, 2026-12-08).

## Context

Uira, Navarch and Exploitable work the same way: tasks on branches in their own worktree, reviewed pull requests, docs
and code in English, conversation with the owner in Portuguese.

## Decision

- Never work on `main`. Each task gets a branch `<type>/<slug>` (`feat`, `fix`, `docs`, `test`, `refactor`, `chore`),
  a worktree `../manta-<slug>` and a pull request. The owner merges.
- Conventional Commits. A decision is written in the same pull request as the change it causes.
- Everything in the repository (docs, code, comments, commits, pull requests) is in English. Agents talk to the owner in
  Portuguese. The UI ships in English and Brazilian Portuguese from the start (vue-i18n, as Navarch).

## Alternatives

Docs in Portuguese (as `esc`, whose readers are not developers). Manta's readers are the owner and agents, like Uira's.

## Consequences

The routine is in [development/workflow.md](../development/workflow.md).
