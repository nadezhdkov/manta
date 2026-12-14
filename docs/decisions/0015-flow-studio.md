# 0015: Flow Studio: Flows the owner writes, stored in the event log

Status: **accepted by the owner on 2026-12-14 (Navarch's design); all four steps built (the canvas in its first form: see step 4).** The owner asked to go on with M4 and with Flow Studio but did not
choose this design. It follows Navarch's ADR 0033 (`../manta-refs/nav/docs/adr/0033-flow-studio.md`) because it fits
architecture rules 1 and 2; it can be changed. Nothing here is released.

## Context

Flows are the YAML files of `flows/`, read when the daemon starts (`task`, `review`, `chat`). To make a Flow the owner has to
edit a file in the repository and restart. M4 asks for a Studio: write or change a Flow in the UI, see its problems at once,
and run it. The `human` node ([ADR 0014](0014-human-node.md)) is the first node that makes this worth having.

## Decision

1. **The daemon checks, the UI presents** (rule 1). `POST /api/flows/validate` takes `{ yaml }` (at most 64 KiB) and returns
   `{ valid, problems, flow }` from `checkFlow`, with each problem's node, YAML path and line, and the daemon's own list of
   agent profiles and adapters. It stores and runs nothing, so it needs a signed-in client and no policy decision. **Built.**
2. **A Flow the owner writes is YAML text in the event log** (rule 2): `flow.draft_saved`, `flow.draft_discarded`,
   `flow.published`, each with the whole text, so comments and formatting survive; the projections `flow_drafts` and `flow_versions` serve
   the API. A published version is immutable. Writing files into the repository was rejected: it would skip the log.
   **Built (step 2).** A draft may be invalid while it is written; publishing needs it valid, with `metadata.name` equal to
   the draft's name, and **consumes the draft** (to change a published Flow, save a new draft). Routes, owner at a computer
   only: `GET /api/studio/flows`, `GET|PUT|DELETE /api/studio/flows/:name`, `POST /api/studio/flows/:name/publish`.
3. **Built-in Flows stay files and stay read-only.** The Studio duplicates one under a new name. An owner's Flow cannot take
   a built-in's name (409). **Built (step 2);** duplicating a built-in from its text is for step 3.
4. **A run names a Flow and gets its latest published version**, and keeps its own copy, so publishing never changes a run
   in progress: `run.created` records `flow_version`, and the version's text is immutable in the log. Drafts never run. A
   built-in Flow is looked up first, so it shadows an owner's Flow of the same name. `GET /api/flows` lists both, with
   `source` and `version`. **Built (step 2).**
5. **Lossless editing**: the canvas edits the YAML document (the `yaml` library's `Document`, already a dependency of
   `flow-engine`), never re-serializes from an object, so what a gesture did not touch stays byte for byte. **Built (step 4):** `editFlow` in
   `packages/flow-engine` does it and `POST /api/flows/edit` serves it, so the web page holds no editing logic (architecture rule 1).
6. **Only the owner at a computer edits Flows** (`flow.save`, `flow.publish`): never a phone, an agent or the daemon. A Flow
   cannot raise privileges: it names known profiles and adapters, and the Policy Engine decides every step by its own rules
   whatever the Flow says. A draft's revision guards against two tabs overwriting each other (409); the projection refuses an out-of-order revision
   or version too. **Built (step 2):** the policy actions `flow.save` and `flow.publish` deny a paired phone.

## Order of the pull requests

1. The check API and this ADR (done).
2. Drafts, publish and the run resolving published Flows (events, projections, policy) (done).
3. The web page: Flow list and a YAML editor with problems under the text (the own editor's CodeMirror) (done: `/flows`,
   owner at a computer; a phone only reads. The daemon also serves a Flow's YAML at `GET /api/flows/:name/source`, so a new Flow
   starts as a renamed copy of a built-in or of a published one). Checked on 2026-12-14 in a headless Chromium driven by a throwaway script
   (not in the repository): list, a built-in opened read only, a new Flow made from `task`, the daemon's check, dry run, save, publish, and
   the daemon then listing the Flow for runs. Not checked: a phone, other browsers, an invalid draft in the browser, two tabs.
4. The dry run (done: `simulateFlow` in `packages/flow-engine` feeds the engine's own `next()` synthetic tasks that finish at once;
   `POST /api/flows/simulate`; a panel under the editor where the owner chooses params and how often a check fails; it cannot know what an
   agent writes or whether a real check would pass) and the canvas (done, first form): the chain drawn left to right with a loop as a box around its body, a step selected to edit its
   name, profile, action, instructions, `when`, and a loop's limit and `until`, and to add (agent, check, human step), move or remove
   steps. Each gesture is one `FlowEdit` sent to the daemon, which returns the YAML text with only that change (changing a property
   changes one line; adding and then removing a step gives the same text back); the page puts the text in the editor and checks it. A step the
   checker has a problem with is outlined, and the text always stays the source of truth: the picture is read from the last text that could
   be read. Checked in a headless Chromium on 2026-12-14. **Not built:** dragging cards, drawing a new arrow, parallel branches (no such node
   yet), editing a node's `inputs`/`with`/`show` or params from the canvas (they stay text), a view for a phone (it only reads).

## Not decided here

Deleting or archiving a Flow, sharing between machines, node types Manta does not run yet (`team`, `compete`, `subflow`,
`parallel`), free layout of the canvas, and what a phone may see of Flows.
