# 0001: Record decisions as ADRs

Status: accepted (owner, 2026-12-08).

## Context

Manta joins three projects and will make many choices about what to keep from each. Navarch and Uira record every
choice as a numbered decision, and that record is what lets a later session (human or agent) understand why something
is the way it is.

## Decision

Every decision that changes the charter, the architecture, a dependency or a user-visible rule is a file
`docs/decisions/NNNN-<slug>.md` with **Status** (proposed, accepted, superseded by NNNN), **Context**, **Decision**,
**Alternatives** and **Consequences**. It is written in the same pull request as the change. The owner accepts it by
merging.

## Alternatives

Decisions in pull request descriptions only: they get lost and cannot be linked from the docs.

## Consequences

A decision is never edited after it is accepted; a new one supersedes it.
