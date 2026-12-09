# 0004: The phone client is the PWA, reached over Tailscale or Manta's own relay

Status: accepted (owner, 2026-12-08).

## Context

Working from the street is a core reason for Manta. Navarch reaches phones with an installable PWA, Tailscale or its own
end-to-end encrypted relay, and Web Push. Orca has a richer native app (Expo / React Native) that depends on Orca's
hosted relay and push gateway (APNs/FCM keys).

## Decision

1. The phone runs the **same web app as the desktop**, installed as a PWA, with phone layouts for every screen.
2. Reach: **Tailscale** (`tailscale serve` in front of a loopback daemon) by default; **Manta's own E2E relay**
   (ported from Navarch ADR 0066/0067) when Tailscale is not available. Both are self-hosted.
3. Notifications: **Web Push** with VAPID (Navarch's implementation). They only deep-link; deciding happens in the app.
4. Orca's mobile **features** are the target for M3: terminal with an accessory key row and Live typing, file tree with
   edit and save, stage and commit, attachments and dictation, start an agent on a workspace, several hosts in one list.

## Alternatives

- **Native app (fork Orca mobile or write one).** Better keyboard and background handling, but needs store accounts,
  per-platform builds and a push gateway. Revisit after v1 if the PWA's limits hurt.

## Consequences

- 🟢 One UI codebase; no app store; nothing hosted by a third party.
- 🟡 iOS Web Push needs the PWA installed to the home screen (iOS 16.4+).
- 🟡 A paired phone's token is kept in the phone's browser storage, so the installed app keeps its sign-in; revocation
  from the computer still ends it on the next launch. The owner's token never leaves the tab.
- 🟡 Terminal typing on a phone browser is harder than in a native app; the accessory row must make up for it.
