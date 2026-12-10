# 0014: A Flow node that hands a step to the human (`human`)

Status: **proposed, built in this pull request** (M4, first item). The owner asked to go on with M4 ("pode seguir") but did not
choose this design; it is the smallest one that reuses what M2 already has, and it can be changed. Nothing here is released.

## Context

The charter's M4 begins with "Flow nodes that hand a step to the human (an interactive node)". Today a person can already *take
over* a running agent (`pause`) and *hand back* (`resume`), but only by deciding so while it runs. A Flow cannot say "now it is
the owner's turn". Navarch has no such node; its `approval` node only asks yes or no (and Manta does not run it yet).

## Decision

1. A new node type **`human`**, with optional `instructions` (plain text up to 2000 characters, shown as is, never run or
   interpreted: architecture rule 5). It is a step of the top-level chain; it is **not** allowed inside a loop body.
2. When the engine reaches it, the orchestrator **pauses the run and hands the workspace to the owner**: the same hand-off the
   take-over uses (`workspace.handoff` to `human`, the node's task `paused`, the run `paused`, "waiting for you: ..."). Nothing runs
   in the workspace meanwhile; the owner uses the editor, the terminal and Review changes as always.
3. **`resume` finishes the node**: the task succeeds with the owner's optional note as its output, the workspace goes back to the
   agent, and the Flow continues with the next node. (For a run paused by a take-over, `resume` is unchanged: the agent's task
   continues.) A run paused at a human node can also be cancelled.
4. Policy (rule 3): a new action `flow.human_step`, allowed to the daemon on a Flow's behalf; the hand-back stays the owner at a
   computer's (`workspace.handoff`), never a phone's or an agent's. The hand-off is an event, as before.
5. A flow is chosen when starting a run: a Flow selector on Home appears when there is more than one Flow (chat is not offered),
   and `GET /api/flows` lists them. The new Flow **`review`**: the agent implements, the owner looks and edits, the checks run.
   The Run page shows the instructions, a note field and "Done, continue the flow".

## Not decided or not done

- A way to say *what the owner may do* (for example only Review, or no terminal) during the step: it has all the owner's tools.
- Several people, a timeout, reminders (the owner's phone is notified only as for any paused run, which today is not at all).
- Choosing the Flow from the phone's start screen (the selector is on Home, which the phone also shows, but it was not checked).
- A human step inside a loop (for example "review after every fix"), and Flow Studio to draw such flows.
- Not tried against a real agent; the tests use a fake adapter. Not checked in a browser.
