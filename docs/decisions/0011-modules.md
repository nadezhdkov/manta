# 0011: Modules (plugins) that add panels and capabilities

Status: **proposed**. Nothing is decided and nothing is built. Raised by the owner on 2026-12-09: a module system, so that
future features can be added easily, for example a browser (even running Zen Browser) inside Manta.

## Context

The Studio shell ([ADR 0009](0009-studio-interface.md)) is built from panels. A module system is the next step: someone adds a
panel and what it needs without editing the core. The architecture rules limit what a module may be (see below).

## Constraints from the architecture

- Every side effect passes the Policy Engine with its actor (rule 3): a module acts as `{ kind: "module", id }`, not as the
  owner, and gets only the capabilities its manifest asks for and the owner grants.
- Text from modules, repositories and agents is data, never instructions (rule 5).
- Proxied services (anything a module runs) bind to loopback with a random token and are reached only through the gateway (rule 6).
- Secrets come from the OS keychain at runtime and are redacted from events and logs (rule 4).
- Every state change is an event (rule 2): a module's actions are recorded like any other.

## What a module could be

- A **manifest** (`manta-module.yaml`): id, version, the panels it adds (title, icon, where), the Core API calls and events it
  may use, the commands it may run, whether it needs a loopback service.
- **UI**: a panel rendered in a sandboxed iframe (own origin, strict CSP, `postMessage` to the shell), so it cannot read the
  owner's token or the page. The shell hands it a scoped, short-lived token.
- **Server side** (optional): a process started by the daemon under the module's actor, on loopback, proxied at
  `/mod/<id>/`; stopped with the daemon, like the VS Code servers.
- **Install**: from a local folder or a git URL, pinned by hash, enabled by the owner on a computer (never from a phone, never by an agent).

## The browser example, honestly

"Zen Browser inside Manta" means showing a desktop Firefox-based app in a panel. The workable ways: (a) run it in a virtual
display and stream it to the panel (Xpra, KasmVNC or noVNC) through the gateway: heavy (hundreds of MB per window), but it is
the real browser with the owner's profile, and a lost phone then holds a browser session, so it needs the same grant as the
terminal ([ADR 0008](0008-what-a-phone-may-do.md)); (b) a lighter, Manta-owned **browser panel** that drives a headless
Chromium over the DevTools protocol and streams frames and input (also useful to agents, to preview dev servers); (c) a native
webview, only inside a native shell ([ADR 0010](0010-native-app-shell.md)), where it is not a different browser engine. None
needs the core to change if panels and modules exist first; each needs its own review of what it exposes.

## Proposal (to be accepted or not)

1. Build the panels registry inside the Studio shell (decided in ADR 0009): internal only.
2. Write the module contract (manifest, capabilities, actor, iframe sandbox) as an ADR with the owner, and build one module
   in-tree first (the browser panel (b) is a good candidate), to find what the contract is missing.
3. Only then open installs from outside.

## Consequences if accepted

- 🟢 New features without touching the core; a clear place for security review.
- 🟡 A module API is a promise to keep stable; starting in-tree keeps it cheap to change.
- 🟡 Third-party code near an agent environment is the biggest risk Manta would take; the capability grant and the sandbox are not optional.
