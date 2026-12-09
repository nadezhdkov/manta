# 0012: Opt-in notifications over Web Push, without a dependency

Status: **decided by this pull request** (M3 #4), within [ADR 0008](0008-what-a-phone-may-do.md).

## Context

Today the owner learns that an agent needs them, or has finished, only by opening Manta; the bell in the top bar counts
approvals while the app is open. On a phone that is the main gap (M3's exit: "get a notification that a run needs
approval"). Issue #56 asks for notifications as an optional feature.

## Decision

- **Opt-in, per phone, off by default.** A paired phone turns notifications on for itself in its Settings and picks the
  kinds: a run needs approval, a run is done, a run failed. The owner's computer has no switch (it has the bell). Only the
  phone can subscribe for itself (`push.subscribe` in the Policy Engine); revoking a phone ends its subscription.
- **Web Push, implemented with Node's `crypto`** (VAPID ES256 token, RFC 8292; `aes128gcm` payload encryption, RFC 8291)
  and `fetch`: no new dependency. The encryption is checked against the RFC 8291 worked example byte for byte.
- **HTTPS only.** Browsers allow push only in a secure context. Without `MANTA_HTTPS=1` (for example behind
  `tailscale serve`) the daemon refuses subscriptions and Settings says why.
- **Keys.** The daemon's VAPID key pair is made on first use and kept in `<home>/vapid.json` (mode 0600). The public key is
  served to the phone; the private key is never logged, sent or put in an event.
- **Events are the source.** `device.push_subscribed` / `device.push_unsubscribed` (the projection `push_subs` is rebuilt
  from them, like device grants) and `notification.sent` (who, what kind, whether it worked; never the content). The
  endpoint and keys of a subscription are in the log because the projection needs them; they are useless without the
  VAPID private key.
- **A reaction, not a channel.** The daemon reacts to `approval.requested`, and to a run becoming `done` or `failed`
  (never to a chat turn). Every send passes the Policy Engine (`notification.send`, actor: the daemon).
- **What a notification says.** Manta's own wording: the run's codename, its state and a link back (`/runs/<name>`).
  Never agent text, file names, commands or secrets (architecture rule 5).
- **An endpoint is attacker-shaped input.** The daemon posts only to https endpoints on the known push services
  (Google, Mozilla, Apple, Windows), without redirects, with a timeout. A 404 or 410 drops the subscription.
- **Offline shell.** A service worker (`/sw.js`, scope `/`) caches the app shell and built assets so Manta opens without a
  connection, with a visible "offline" banner. It never caches `/api/` or `/code/`.

## Not decided here

E-mail or webhook channels (each sends content to an outside service and needs its own decision), quiet hours, a usage
report, and token expiry for paired devices.

## Consequences

A phone that is off or offline gets the push when it is back (24 hours of time-to-live). The push services see that the
daemon sent a message to a subscription and its size, not its content. A real push to a real phone could not be tested
where this was written: the pieces are tested against the RFC example and a local stand-in for a push service.
