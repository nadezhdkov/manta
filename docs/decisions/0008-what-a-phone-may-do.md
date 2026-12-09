# 0008: What a paired phone may do

Status: accepted (owner, 2026-12-09).

## Context

A paired phone signs in with a device token and acts as `{ kind: "user", via: "mobile", device_id }`. A phone that can only
look is of little use (the owner, 2026-12-09), but a terminal is a shell with the owner's rights on the owner's machine, and a
phone is easier to lose than a computer.

## Decision

1. A paired phone may do what the owner may do through the agent or on a run: start runs, chat, send review notes, take a run
   over and hand it back, stop it, approve or reject. These are decisions in the Policy Engine and events, as before.
2. A paired phone may **not** add or remove projects, open the code editor, pair other phones or change another phone's
   permissions. Those stay with the owner at a computer.
3. A paired phone may use **terminals only with a grant**: off by default, given and taken back by the owner from a computer
   (`device.grant`, event `device.grants_changed`, `POST /api/devices/:id/grants`). Taking the grant back refuses the
   phone's next terminal call and ends its open streams. Signing the phone out ends everything, as before.
4. The grant belongs to the device, not the token's holder in general: a phone cannot grant itself or another phone anything.

## Alternatives

- **Terminal always off on phones.** Safest, but the phone could not fix a stuck run from the street.
- **Terminal always on for a paired phone.** A lost, unlocked phone would then be a shell on the owner's machine.
- **A time-limited grant.** Attractive; not needed yet, and token expiry for devices is its own item (M3 #4).

## Consequences

- 🟢 The phone is useful by default and the dangerous part is opt-in, visible on the Devices screen and in the event log.
- 🟡 A phone with the grant is a shell with the owner's rights; the owner should grant it to a phone they would trust with that.
- 🟡 The projection gained a column (`terminal`); the store rebuilds its projections from the event log on the next start.

## Amendment (M3 #5): file edits are a second grant. Proposed, the owner to confirm

Status of this section: **proposed amendment, not yet confirmed by the owner.** It applies the owner's terminal-grant model
(decision 3) to a new capability, and was written by the agent that built the phone's Files screen.

- **Reading is the default.** Any paired phone may browse a workspace's files and read them as text (`GET
  /api/workspaces/:id/files` and `.../file`, policy action `workspace.file.read`). It already sees the same text in the diff.
  Never shown to a phone: `.git`, `node_modules`, what `.gitignore` hides, binary and non-UTF-8 files, files over 256 KiB
  (only the start is shown), and files that look like secrets (`.env*`, `*.pem`, `*.key`, `id_*`, `.npmrc`, ...), which are
  listed as "hidden" and refused (403). The owner's computer is not restricted. Paths are resolved on the daemon: no `..`, no
  absolute paths, no `.git`, and a symlink is listed but never followed (so it cannot lead out of the workspace).
- **Editing is a grant**: `edit`, off by default, given and taken back by the owner from a computer on the Devices page
  (the same `POST /api/devices/:id/grants` and `device.grants_changed` event, which now carries `edit`; an event from before
  has no `edit` and leaves it alone). Policy action `workspace.file.edit`: the owner at a computer, or a phone with the
  grant; never an agent.
- **Never under a running agent.** `PUT /api/workspaces/:id/file` refuses (409 `not_held`) unless the workspace is held by the
  owner (`holder = human`: the run was taken over, decision 1). It replaces the text of an **existing** regular file only
  (no new files, no deleting), at most 256 KiB, and only when the `version` the phone read is still the file's (409
  `changed` otherwise), so a change made meanwhile is not overwritten.
- **Recorded as an event**, `workspace.file_edited`: the workspace, the path, the new and previous size, and the actor with its
  device. **Never the content.**
- Taking `edit` back refuses the phone's next edit. Nothing else changes for the terminal grant.

Alternatives: no edits on a phone (the screen would be a viewer only; safest, least useful), edits for every paired phone (a
lost, unlocked phone could change code in a workspace the owner holds), editing inside the agent's workspace while it runs
(races with the agent).

Consequence: the projection gained a column (`edit`); the store rebuilds its projections on the next start.
