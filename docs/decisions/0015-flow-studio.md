# 0015: Flow Studio: Flows the owner writes, stored in the event log

Status: **proposed; only step 1 (the check API) is built.** The owner asked to go on with M4 and with Flow Studio but did not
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
   `flow.published`, each with the whole text, so comments and formatting survive; projections serve the list and the
   versions. A published version is immutable. Writing files into the repository was rejected: it would skip the log.
   **Not built.**
3. **Built-in Flows stay files and stay read-only.** The Studio duplicates one under a new name. An owner's Flow cannot take
   a built-in's name. **Not built.**
4. **A run names a Flow and gets its latest published version**, and keeps its own copy, so publishing never changes a run
   in progress. Drafts never run. **Not built.**
5. **Lossless editing**: the canvas edits the YAML document (the `yaml` library's `Document`, already a dependency of
   `flow-engine`), never re-serializes from an object, so what a gesture did not touch stays byte for byte. **Not built.**
6. **Only the owner at a computer edits Flows** (`flow.save`, `flow.publish`): never a phone, an agent or the daemon. A Flow
   cannot raise privileges: it names known profiles and adapters, and the Policy Engine decides every step by its own rules
   whatever the Flow says. A draft's revision guards against two tabs overwriting each other (409).

## Order of the pull requests

1. The check API and this ADR (this pull request).
2. Drafts, publish and the run resolving published Flows (events, projections, policy).
3. The web page: Flow list and a YAML editor with problems under the text (the own editor's CodeMirror).
4. The canvas (draw the chain, edit the properties) and a dry run (`simulate`) that walks the engine's `next()`.

## Not decided here

Deleting or archiving a Flow, sharing between machines, node types Manta does not run yet (`team`, `compete`, `subflow`,
`parallel`), free layout of the canvas, and what a phone may see of Flows.
