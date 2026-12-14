# ADR 0020: Pictures attached to a prompt

- Status: **accepted** (built in the pull request that adds it; the owner asked for attachments on 2026-12-14)
- Relates to: ADR 0004 (phone first), architecture rules 1, 3 and 5

## Context

From a phone the useful thing to show an agent is a screenshot or a photo (a bug on screen, a sketch, an error message). A prompt is
plain text and the daemon's JSON body is capped at 64 KB, so pictures need their own path. A file from the owner's phone is still
content the agent reads: it must never be executable, never reach the owner's repository by accident, and never grow without limit.

## Decision

1. **Pictures only**, recognised by their first bytes (PNG, JPEG, GIF, WebP). The name and the `Content-Type` the client sent are not
   trusted; SVG, PDF and everything else are refused (an SVG can carry script). At most 5 MB each and 4 per run.
2. **Two steps.** `POST /api/attachments` takes the raw bytes of one picture (policy `attachment.add`: the owner at a computer or a
   paired phone, never an agent client) and keeps it in `<home>/attachments` (mode 0600) under an unguessable id. `POST /api/runs`
   then names up to 4 ids. Unused pictures are deleted after a day; a run takes its pictures (they leave the store).
3. **In the workspace, out of git.** A run copies them into `.manta-attachments/` of its own worktree, a folder holding a `.gitignore` with
   `*`, so `git add -A` (commit, draft PR) never includes them and the owner's repository is not touched.
4. **The agent is told where they are, as data.** The prompt it receives gets a short note listing the paths, marked as data to look
   at, not instructions (rule 5). The event log keeps the owner's words and the paths, not the pictures.
5. **The edge allows a larger body on this one route only** (6 MB, authenticated); every other route keeps 64 KB. The phone scales
   camera photos down to 1600 px as JPEG before sending.

## Consequences

- Whether an agent can *use* a picture depends on the agent: Claude Code reads image files by path. Codex was not tried with them.
- Not decided: other file types (a PDF or a log needs its own threat thinking), pictures in chat turns and follow-ups on an existing
  workspace, and pictures from the CLI or MCP.

## Built

Upload route, store, workspace copy, the Home form ("Attach a picture", previews, remove), nginx route. Checked with a real daemon behind
nginx (a 4 MB picture passes, 7 MB and unsigned calls are refused, other routes stay at 64 KB). Not tried on a real phone's camera.
