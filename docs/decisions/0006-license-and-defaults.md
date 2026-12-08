# 0006: Source-available license, a new repository, the daemon on the owner's PC

Status: accepted (owner, 2026-12-08).

## Context

The charter (§6) left four questions open: license, repository, where the daemon lives, and the visual identity.

## Decision

1. **License: Manta Source-Available License 1.0** ([LICENSE](../../LICENSE)), proprietary for now. Anyone may use
   the app and contribute to it; nobody may resell it, host it as a service for others, or publish their own fork or
   competing product without written permission. Third-party parts keep their own licenses ([THIRD_PARTY.md](../../THIRD_PARTY.md)).
2. **Repository: new, `nadezhdkov/manta`**, private while the license is proprietary and the code is young. This
   accepts [ADR 0002](0002-foundation.md).
3. **The daemon runs on the owner's PC** by default; the phone reaches it over Tailscale. An always-on host (VPS) is
   supported by design but not a v1 target.
4. **Identity follows the owner's logo** ([docs/assets/manta-logo.svg](../assets/manta-logo.svg)): lavender
   `#a89af5` and violet `#7364cb` replace the teal accent proposed in [brand.md](../brand.md).

## Alternatives

- MIT, like Navarch: simplest, but allows resale and competing forks, which the owner does not want now.
- PolyForm Noncommercial: a known text, but it allows publishing noncommercial forks and forbids paid professional use.

## Consequences

- 🟢 Contributions are possible: contributors grant the owner a license to their changes (LICENSE §2).
- 🟡 Not open source: package registries, some communities and some companies will treat it as proprietary.
- 🟡 A custom license text has not been reviewed by a lawyer; get one before any commercial use or public launch.
- 🟡 With the daemon on the PC, agents stop when the PC sleeps; "working from the street" needs the PC left on.
