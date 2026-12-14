# ADR 0021: Team mode: a lead that delegates to members, one at a time

- Status: **accepted** (the owner asked for team mode on 2026-12-14 and left the scope to me; this is the simple version)
- Relates to: ADR 0014 (human node), ADR 0015 (Flow Studio), architecture rules 3, 5 and 7; Navarch ADRs 0022 and 0029 (the full version)

## Context

"Team" in Navarch and Orca means several *agents*, not several people (team accounts are a charter non-goal). A **lead** agent splits a
request into parts, other agents (the **members**, possibly another adapter) do them, the checks run, and the lead decides what comes
next until it says the work is done. Manta's Flow engine runs a fixed chain of nodes; it has no node whose tasks appear while it runs.

## Decision

1. **A normal Flow, no new node type.** `flows/team.yaml` is a loop of `lead` (an agent with the new read-only `lead` profile) →
   `delegate` (the new action `team.delegate`) → `verify`, repeated until the lead says it is done, then a final `verification.run`
   that must pass. Nothing in the Flow engine changes, so Flow Studio, the graph and the progress bar keep working.
2. **The plan is data the daemon checks.** The lead ends its answer with one fenced block `manta-plan` holding JSON:
   `{"done": false, "summary": "...", "members": [{"id": "api", "goal": "...", "depends_on": []}]}` or `{"done": true, "summary": "..."}`.
   The daemon refuses a plan that is not valid JSON of that shape, has more than 6 members, repeats an id, depends on an unknown member
   or has a cycle, a goal over 2000 characters, or says `done` with members. An invalid plan is a transient failure (the lead tries
   again). Text from the lead or the members is never run or interpreted as instructions (rule 5): a member's goal goes to its agent
   only as a delimited data block, like any Flow input.
3. **Members run one after another, in the run's own workspace**, in dependency order, each as an `implementer` on the run's adapter. No
   parallel worktrees and no merging back: there is nothing to conflict. (Parallel members are the Navarch version; later.)
4. **Policy.** `team.delegate` follows `task.start` for an agent that edits: an approval below autonomy level 2 (the approval names the
   plan's members), allowed from level 2. An agent cannot approve it. Every member runs under the same command allowlist, secrets
   handling and redaction as any agent task. A member's failure stops the turn and is reported to the lead, which decides.
5. **Limits, not trust.** At most 12 members over the run, the loop's `max_iterations` caps the lead's turns (default 6), and the run's
   budget is checked before each member and counted from each one. Nothing merges, releases or deploys (rule 7): the Flow ends where
   `task` does; the owner reviews, commits and opens the PR.
6. **Visible.** Each member's start and end is an event `team.member_finished` (id, goal, status, short summary, cost), shown with the
   run's events; the lead and delegate are ordinary tasks in the graph.

## Consequences

- The lead sees the previous turn's member results and the checks as delimited inputs, not as instructions.
- Members share one workspace, so two members must not be given the same files at once: that cannot happen sequentially, but a lead can
  still undo a member's work; the checks and the final verification are the guard.
- Not decided here: parallel members, a competition between agents (`compete`), the lead asking the owner a question mid-run, and
  routing members to different adapters by quota.

## Built

See `docs/guides/team-mode.md`: tested with stand-in agents, and run once with real Claude Code on a small task (it worked end to end). Larger tasks and the budget limit were not tried.
