# Workflow

From [ADR 0005](../decisions/0005-workflow-and-language.md).

1. Pick a task from the [roadmap](../roadmap.md) or an issue.
2. `git worktree add ../manta-<slug> -b <type>/<slug> origin/main`; work only there.
3. Write the decision first if the task needs one (`docs/decisions/NNNN-<slug>.md`, status proposed).
4. Code, tests, docs. Before the pull request: `make verify` (once code exists).
5. Conventional Commits; open the pull request with what changed, how it was verified, and the decisions it adds.
6. The owner reviews and merges. Remove the worktree and the branch after the merge.

Changelog entries go in `changelog/<version>.md` from [the template](../../changelog/template.md) when a version is cut.
