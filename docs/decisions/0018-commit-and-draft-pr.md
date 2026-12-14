# 0018: Finishing a run: commit, then a draft pull request

Status: **accepted by the owner on 2026-12-14** ("pode fazer o uso dessas coisas para github"), including the GitHub credential in the
OS keychain and the use of `git`/`gh`. **Built so far: decision 1 (commit from Review) and decision 2 (push and open a draft PR), as a button in Review and as a Flow step.** Written on 2026-12-14 from the M5 plan (roadmap, "finish the job from the
phone"). Before the first built part, no code committed a run's work or opened a pull request.

## Context

The owner wants to run everything from a phone, including leaving the street with the job finished. A run ends with changes in
an isolated worktree on a `manta/<run>/…` branch. Between "the agent is done and I reviewed it" and "it is a pull request" there
are two steps that need a computer today: commit, and push plus open the pull request. Architecture rule 7 stays: nothing
merges, releases or deploys on its own.

## Decision (proposed)

1. **Commit from Review.** A new action `workspace.commit` (policy rule 3), taken from the Review screen with a message the
   owner types or edits (a suggested one is shown, built from the run's prompt as text). It commits the run's worktree on its own
   branch only, never `main`, never another branch. It is an event (`workspace.committed`: sha, branch, file count, message;
   redacted by ADR 0017 like any event). Allowed to the owner and to a paired phone (it changes no state outside the run's own
   branch); never to an agent unless the Flow says so and autonomy allows it.
2. **A Flow node `pull_request`.** After the checks, it pushes the run's branch and opens a **draft** pull request against the
   project's base branch. It uses the existing policy action `github.pr.create`: below autonomy 3 it **requires approval**
   (the owner taps approve, from a phone if need be); at autonomy 3 or more it is allowed on `manta/*` branches only, as the
   rule already says. The title and body come from the run, as text: no instructions from the diff, an issue or an agent's
   output are ever followed (rule 5). The body ends with a line saying Manta opened it.
3. **The GitHub credential lives in the OS keychain**, read at runtime, never in `project.yaml`, events, logs or the agent's
   environment (rule 4; `MANTA_GITHUB_TOKEN` and `GITHUB_TOKEN` are already scrubbed from agents). The daemon, not the agent,
   calls GitHub. Token scope: the least that can push a branch and open a draft pull request on the chosen repositories; the
   guide says which scopes to give. Where no keychain exists (a container), the token is passed as a runtime secret and the
   limits are stated in the Docker guide.
4. **Nothing merges.** The node never merges, never marks ready for review, never enables auto-merge, never pushes to a
   branch it did not create. The owner merges, as the project rules say.
5. **Phones:** a paired phone may commit and approve the pull request step (these are decisions about the run's own work). It
   may not store or change the GitHub credential: that stays with the owner at a computer (extends ADR 0008, rule 2).

## Alternatives

- **Push with the owner's own `git` credentials.** No new secret in Manta, but the agent's worktree would then reach the
  owner's SSH agent or helper; rejected by the env allowlist's purpose (ADR 0016, threat model T4).
- **A GitHub App instead of a token.** Better scoped and revocable, but needs an installation and a public callback; too
  heavy for a local daemon now. Worth revisiting for team mode.
- **Open the pull request ready for review.** One tap fewer, but a draft is the safe default: it triggers nothing human.

## Not decided

- The base branch (project setting vs. repository default) and the branch naming for the pushed branch.
- Whether the commit message is suggested by an agent (text from an agent is data; needs a visible "suggested" label).
- Reading GitHub issues into an Inbox (a separate decision: it is inbound untrusted text, rule 5).

## Consequences

- 🟢 A whole job can be finished from a phone: run, review, commit, approve the draft pull request.
- 🟡 Manta now holds a credential that can push; a leak would let a branch be pushed. Hence keychain, least scope, redaction
  and approval below autonomy 3.
- 🟡 A new dependency may be needed for the keychain or the GitHub API (or `git`/`gh` through the allowlist); that needs the
  owner's yes before any code (project rules).

## Built: commit from Review (2026-12-14)

`POST /api/workspaces/:id/commit { message }` and `GET .../commit-suggestion`; policy action `workspace.commit` (owner and paired
phone, never an agent); event `workspace.committed` (sha, branch, file count, message). It commits on the worktree's own `manta/*`
branch only, refuses while an agent may be writing there (run `created`, `planning`, `executing`, `verifying`), refuses any file that
looks like a secret (nothing is staged), and uses the owner's git identity, else a neutral one. The suggested message is the first
line of the newest run's prompt, shown as a suggestion; the owner edits it. Nothing is pushed.

## Built: push and open a draft pull request, with `gh` (2026-12-14)

`POST /api/workspaces/:id/pull-request { title, body }`: pushes the worktree's own `manta/*` branch to `origin` and runs
`gh pr create --draft --head <branch>` (the repository's default branch is the base). Policy: `git.push` on `manta/*` (as before) and
`github.pr.create`, which the owner (computer or paired phone) now has by asking for it; an agent or a Flow still needs autonomy 3 or an
approval. Event `github.pr_opened` (branch and address). The Review screen offers it after a commit.

**A change from decision 3 above, on purpose:** Manta does not store a GitHub token at all. The credential is the owner's own `gh`
login, which `gh` keeps in the OS keyring; Manta only runs `git push` and `gh` as the daemon (never as the agent, whose environment
is scrubbed of GitHub tokens and whose `git push` is always denied). That is less to leak than a token of Manta's own and needs no new
dependency. Limits: it works only where `gh` is installed and logged in on the daemon's machine (not in the container image: there, push
from a terminal or pass a token the way the Docker guide describes for other secrets); the PR is opened with all of the owner's rights
on that login, so the owner should log `gh` in with the scopes they are comfortable with. **Not tested against real GitHub in the
test suite** (it uses a local bare repository and a stand-in `gh`); the first real use is the owner's.

## Built: the GitHub Inbox (2026-12-14)

`GET /api/projects/:id/inbox` lists a project's open issues and pull requests (title, number, author, labels, address; not the
body) with the owner's `gh`, read-only (`gh issue list`, `gh pr list`; policy action `github.read`, owner and paired phone).
`POST /api/projects/:id/issues/:n/run` starts a run from an issue: the prompt is the owner's request first, then the issue's title and
body (4000 characters at most) **quoted in a fence as data** with the instruction that it is not an order (architecture rule 5); the
fence cannot be closed from inside. Pull requests are listed and opened on GitHub, not worked on yet. Limits: only the first 30 of each,
no comments, no labels filter, no search; an issue's text can still try to steer the agent, which is why the agent keeps its command
allowlist, its scrubbed environment and its sandbox, and why the run is shown to the owner like any other.

## Built: the Flow step and the `pr` Flow (2026-12-14)

Instead of a new node type, the step is an `action` node with `uses: github.pr.create`. The orchestrator already decides every
action's `uses` as a policy action with the run's autonomy, so the existing rule applies unchanged: **below autonomy 3 the run waits
for an approval** (from a phone too), at 3 or more it goes on, and an agent never opens it by itself. The step commits what the run
changed on its own `manta/*` branch (title: the prompt's first line as a `feat:` subject; events `workspace.committed` and
`github.pr_opened`), pushes it (`git.push` is decided too: `manta/*` only) and opens a draft with `gh`. The body says "Opened by Manta
from run <name>" and nothing else: the prompt is not copied because the repository may be public. A failed push is reported as the
task's error; the run fails and the work stays committed in the workspace. A new built-in Flow, **`pr`**, is `task` plus this step. An
owner's Flow can use the step too (Flow Studio accepts the action). Not done: a title or body written by the agent, choosing a base
branch, updating an existing pull request, and waiting on the pull request's checks.
