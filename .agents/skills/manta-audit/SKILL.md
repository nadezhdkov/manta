---
name: manta-audit
description: Audit Manta's code for rule violations, code smells, dead code and documents that claim more than is done, then fix what the owner picks in small pull requests. Use when asked to review code quality, find "dirty" or messy code, clean up, refactor or pay down debt in this repository.
---

# Manta audit

Find code that is wrong *for this project* first, generic smells second. Report before changing anything; fix only what the
owner chooses; never mix a refactor with a behaviour change.

## 1. Scope

A path, a package, or "what changed" (`git diff main...HEAD --stat`). Without one, ask which; do not audit the whole tree in one go.

## 2. Scan, then read

Run `.agents/skills/manta-audit/scripts/scan.sh [path ...]`. It is read-only and its hits are leads, not verdicts: read the
code around each one before you call it a finding (an `any` in a comment, or `process.env` that is passed on to a child
process on purpose, is not a problem). Then read the largest or most-changed files of the scope by hand: the scan cannot see
the rules below.

## 3. What counts, in this order

**A. Breaks a project rule** (`.agents/rules/architecture.md`, `safety.md`). These are bugs, not taste.
- A surface (`apps/web`, CLI, MCP) holding logic that belongs behind the Core API (rule 1).
- A state change that is not an event, or a projection written to directly instead of rebuilt from events (rule 2).
- A side effect (write, spawn, network, push) that does not pass the Policy Engine with its actor (rule 3).
- Secrets, tokens or keys that can reach an event, a log, an error message or a URL (rule 4); agent text, issue text or file
  contents used as instructions (rule 5); a service bound to anything but loopback or reachable without the gateway (rule 6).
- Anything that merges, releases or deploys on its own (rule 7).
- A dependency or tool added without being asked for; a missing `.ts` extension; a ported file without its origin header or
  its line in `THIRD_PARTY.md`; a test that runs a real agent.

**B. Dishonest documents.** A doc, ADR, roadmap line or PR text that says "done" when it is not built, "tested" when it was
not run, or contradicts another document. Check status words against the code and tests.

**C. Dead and duplicate code.** An export nobody imports, a branch that cannot be reached, two copies of one idea, a flag that
is never read. Prove it before removing: `grep` for every name (also in `.vue`, tests and docs), check dynamic uses
(string keys, event type names, route paths), and remove it in a commit of its own so `git revert` is cheap.

**D. Smells that cost something** (name the cost, or leave it out): a function or file doing two jobs (the scan flags files
over 600 lines; length alone is not a finding); a long parameter list or a boolean flag that switches behaviour; a value that
travels through many layers only to be used at the bottom; shared mutable state; an error swallowed by an empty `catch`; a
comment that explains *what* instead of *why*, or that no longer matches the code; a name that lies; a test that asserts the
implementation instead of the behaviour, or that cannot fail.

Do not report: formatting, naming preferences, or "could be more elegant" without a cost. Fewer, real findings beat a long list.

## 4. Report first

A table, worst first: `file:line`, which of A–D, what is wrong in one sentence, the fix, and its risk (what could break, which
test covers it). Say what you did **not** look at. Stop here and let the owner choose.

## 5. Fix what was chosen

- Follow `.agents/rules/git.md`: a branch `refactor/<slug>` (or `fix/<slug>`), a worktree `../manta-<slug>`, one concern per
  pull request, Conventional Commits. Never merge; the owner does.
- Before touching code that has no test, write the test that pins today's behaviour, run it green, then change the code.
- Small steps, `make verify` after each one. If a fix needs a decision (changes a rule or an ADR), write the ADR in the same
  pull request or stop and ask.
- A behaviour change found on the way is its own pull request, not part of the cleanup.
- Say plainly in the pull request what was verified and what was not (for example "not tried in a browser").
