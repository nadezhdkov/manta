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
other adapters by quota, and a graph view of members (they show as events, not as nodes). **Not tried with a real agent:** the tests use
stand-in agents; a real lead may need prompt tuning to answer with a valid plan.
