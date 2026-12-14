# Team mode

Start a run with the **team** Flow (New run → Flow → `team`, or `pnpm manta run "…" --flow team`). A **lead** agent reads the repository
and plans; **members** (agents that edit) do its parts one after another in the run's own workspace; the checks run; the lead reads the
results and decides the next turn until it says the work is done; then the checks must pass once more. Decision: [ADR 0021](../decisions/0021-team-mode.md).

- The lead never edits. It ends its answer with a `manta-plan` block the daemon checks: at most 6 members per turn (12 per run), ids of
  lowercase letters, digits and `_`, goals up to 2000 characters, dependencies that exist and do not loop. A bad plan is tried again.
- **Approval:** below autonomy level 2 the plan waits for you, and the approval lists each member and its goal. From level 2 it runs.
- **Budget and turns:** the run's budget is checked before every member; `max_turns` (default 6) caps the lead's turns.
- A member that fails goes back to the lead as a result; the lead replans. Each member's end is an event shown with the run's events
  ("Member api succeeded: …"). Members of one turn see the earlier members' results as data.
- Ends where `task` ends: you review, commit and open the pull request. Nothing merges.

**Not built:** parallel members each in their own worktree (Navarch's version), a lead that asks you a question mid-run, routing members to
other adapters by quota, and a graph view of members (they show as events, not as nodes). 

**Tried with a real agent on 2026-12-14** (Claude Code for the lead and both members, autonomy 2, `pnpm manta run … --flow team --wait`): a
small request ("write greet.js and a test for it, with two members") ended `done` in under a minute. The lead's first plan was valid
(two members, the test depending on the function), the members ran in that order, the checks passed, the lead's second turn said done
with no members, and the final check passed. Seen: each member **committed its own work** on the run's `manta/*` branch (the profile
forbids pushing, not committing); the run's cost shows $0.00 because the agent is billed by subscription here, so the budget limit was
not exercised; only one small task, so the lead's behaviour on larger or ambiguous requests is not known.
