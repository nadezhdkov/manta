# 0017: The event log masks secrets itself

Status: **accepted by the owner on 2026-12-14 (mask in the log, deliver the agent's prompt unchanged); built in the same pull request.**

## Context

The [threat model](../architecture/threat-model.md) (T3) found that redaction was applied by hand at call sites: the agent runtime,
some orchestrator summaries, errors. `EventStore.append` did not redact, so anything a new call site forgot reached the log, and
the log is read by the web UI, by phones over the event stream, and by anything that replays it. Two places were known to forget:
the run's **prompt** (`run.created`) and the **approval summary** (`approval.requested`, the first 200 characters of the prompt).

The owner decided: **mask in the logs, and keep delivering the prompt to the agent as written.** A prompt that says "call the API
with sk-…" is a task the agent needs the key for; masking it for the agent would break the task, and not masking it in the log would
store the key in plain text for good (the log is append-only and hash-chained, so a stored secret cannot be removed later).

## Decision

1. **`EventStore.append` masks every string of every payload** with `redactDeep` (the existing `redact`, patterns and registered
   secrets, applied to each string inside arrays and objects; keys are left alone), before the payload is hashed, stored, projected
   or sent to a listener. No caller has to remember. The hash chain is over the masked payload.
2. **The agent still gets the prompt as written.** When the stored prompt differs from the one received (something was masked), the
   orchestrator keeps the original in its own table, `run_prompts`, and `promptOf(run)` reads it for the agent's instructions and
   for resuming a chat. The table is not a projection: a rebuild neither drops nor refills it. A prompt with nothing to mask never
   gets a row. The row is deleted when the run reaches a terminal state (`setRun`).
3. **`sk-` keys do not match in the middle of a word.** The store keeps branch names, paths and Flow names it later uses, and
   `manta/task-run_01…` contains `sk-` and a long tail: with the old pattern it came out as `manta/ta[REDACTED]`. Only the two `sk-`
   patterns get the rule (`task-`, `risk-`, `disk-`, `mask-` are ordinary words); the other prefixes are not the end of any word,
   and a token glued to text before it is still a token. A regression test keeps both sides.

## What this does not do (said plainly)

- **History is not rewritten.** Events already in a log keep what they hold; the log is append-only by trigger and by hash chain. An
  owner whose log has a key in an old prompt should treat the key as exposed and rotate it.
- **Only known shapes and registered values.** A password, a JWT or a cloud key of another format is not masked unless registered
  (`registerSecret`), as before. A mask can also hide a harmless string that looks like a key; the prompt in the UI then shows
  `[REDACTED]` where the owner typed it.
- **The original prompt sits in plain text in `manta.db`** (mode 600, owner only) until its run ends. A run left `paused` or
  `interrupted` keeps it until it ends. The agent receives it, and what the agent does with it is the agent's.
- **The run's own events are masked, but the agent's output was already.** Terminal input and output are a stream the owner types
  into and are still not checked.
- **No warning in the UI yet** that a prompt was masked. Proposed, not built.
- A write between `run.created` and the row in `run_prompts` that fails leaves a run whose agent gets the masked prompt: it fails
  closed (the task may fail), it never leaks.

## Consequences

- `EventStore.append` is the one place that decides what the log may hold; the call-site `redact` calls stay (they also protect
  what never becomes an event: console logs, HTTP errors) and are no longer the only defence.
- Anything stored in an event is masked with the same rules, so a Flow YAML saved as a draft that contains a key is saved masked.
