# Git

- Never work on `main`. One task = one branch `<type>/<slug>` + one worktree `../manta-<slug>` + one pull request.
- Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`). Commits end with the agent's
  co-author line when an agent wrote them.
- Never force-push a shared branch, never merge a pull request: the owner merges.
- `make verify` passes before a pull request is opened.
