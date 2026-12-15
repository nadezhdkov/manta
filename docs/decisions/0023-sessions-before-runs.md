# ADR 0023: Talk to the agent first (a session); a run is for a checked change

- Status: **proposed** (written by the agent from the owner's request of 2026-12-15; the owner decides by merging, or says what to change)
- Relates to: ADR 0008 (what a phone may do), ADR 0021 (team mode), architecture rules 3 and 4; M2 #6 (agent chat) in `docs/roadmap.md`

## Context

On 2026-12-15 the owner tried Manta from a phone and asked the agent for a summary of the project. Every round failed with
"nothing changed: no file in the workspace differs from the base commit". The cause was the **run**: its flow is agent → verify →
fix loop, and verification demands a diff. A question changes no file. Pull request #122 made a run that answers without
changing anything end `done`, which fixes the symptom, not the shape.

The shape is the problem. Home's only way to talk to an agent is "New run", and a run is a task with a budget, checks and an end.
The owner expected what Orca gives: open a project, talk to the agent, ask anything, and review a change when there is one. The
owner also said earlier that Manta "could do anything", and a screen whose only door is "do a checked change" contradicts that.

What already exists (checked in the code on 2026-12-15, not assumed):

- **Agent chat** (M2 #6): a turn is a run of the one-node `chat` flow, with no verification, resuming the agent's session in the
  workspace. It is allowed from a paired phone (ADR 0008, decision 1) and has a panel in the Project tab.
- **Terminals** (`packages/terminal`): a shell in the workspace, kept across reloads, with the phone's own text field. From a phone
  only with the owner's grant (ADR 0008, decision 3).
- Both need a **workspace**, and today the only thing that creates one is starting a run. So a project with no earlier run cannot be
  talked to at all, and Home hides chat turns (`apps/web/src/views/HomeView.vue`).

## Decision

1. **A session is the front door.** Opening a project and writing to the agent starts a session: a workspace (a worktree, as now)
   with the chat as the main screen, on phone and on computer. There is no budget field, no flow choice and no verification. The
   agent can answer, read, and change files. A change shows in the diff and the review view, as it does today.
2. **A run stays, as a mode for a checked change.** "New run" is kept for work where the owner wants the checks and the fix loop,
   and for team mode (ADR 0021). It moves from the first thing on Home to a choice inside the session ("Run this with checks").
   Nothing in the run's flow, policy or events changes.
3. **No new power for the phone.** A session uses the policy that chat already has (`run.message`): a paired phone may start and
   use one, and the agent runs with the project's command allowlist (rule 4). The interactive terminal stays under ADR 0008's grant.
   ADR 0008 is **not** amended by this decision.
4. **Honest endings.** A session has no "done" status to fake: it is open or closed by the owner. A chat turn that changes nothing is
   an answer, not a failure.
5. **Not decided here:** running the agent's own interactive program (`claude`, `codex`) in a PTY, as Orca does. See Alternatives.

## Alternatives

- **A PTY with the agent's interactive program (the Orca model).** The closest to what the owner described. Not chosen first:
  it hands the phone a shell-like surface (ADR 0008 keeps that behind a grant), the screen is text drawn by another program (hard
  to make good on a phone and impossible to redact from the event log, rule 4), and it gives Manta no events to project (rule 2).
  It can be added later as a second kind of session if the chat turns out too limited; that would need its own ADR and an answer
  to the grant question.
- **Keep runs as the only door and add a "question" mode to the form.** Smallest change, but the screen still opens on "do a checked
  change" and the owner has to know to pick the mode.
- **Remove the run.** Loses the checks and team mode, which is what makes Manta more than a terminal.

## Consequences

- 🟢 "Give me a summary" works from the phone on any project, with no run, no budget and no verification.
- 🟢 Built on what exists: the chat's turns, the session resume, the workspace and the review view. No new dependency.
- 🟡 Needs a way to create a workspace without a run, and a Home that lists sessions next to runs. This is the real work.
- 🟡 Today's chat turn has the implementer's grant, so a session can change files. "A conversation with no changes allowed" is listed
  as not done in M2 #6; sessions should offer it ("Ask only") before being the default on a phone.
- 🟡 Chat shows whole messages and tool steps, not tokens, so a long answer appears in pieces.
- 🟡 Until built, `docs/roadmap.md` must say sessions are proposed. This pull request records the decision only; it changes no code.

## Next steps, if accepted (each a pull request)

1. Create a workspace for a project without a run; a "New session" button on Home and on a project.
2. Make the chat the main screen of a session; hide budget and flow behind "Run with checks".
3. "Ask only" turns: the chat profile without edit rights.
4. Try it on the owner's phone and record what was found.
