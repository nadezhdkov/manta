# 0009: The interface is a studio for orchestrating agents, not an admin panel with an editor

Status: accepted (owner, 2026-12-09), for the direction and the order of work. The visual details are proposed and settled
screen by screen in the pull requests listed in the [roadmap](../roadmap.md#studio-redesign).

## Context

Today's web app reads as a web admin panel with VS Code embedded: pages of large cards (Home, Run, Workspaces, Devices) and
a Project tab where the editor is a framed application. Manta is meant to be a place where several agents work on
several workspaces and one person steers them, from a desk or a phone. A review (the owner and Codex, 2026-12-09) found: the
navigation does not connect projects, agents, sessions and workspaces; cards and empty space waste room; the editor looks
foreign; agents have no place of their own; the run graph is a picture, not a workspace; the phone gets the desktop UI squeezed.

Reference: the owner's concept sheet (four styles: A Deep Ocean, B Glass, C Minimal, D Terminal Grid) and the "Manta Studio"
direction: Cursor, Linear and JetBrains in spirit; compact, minimal, the editor at the centre.

## Decision

1. **One shell for everything**, in the Studio layout: a left sidebar (projects, their workspaces and sessions, recent runs,
   "New run"), a centre that holds editor tabs (files, diff review, run graph) with a terminal dock below, and a right
   **agents panel** (each agent's conversation, activity, tools and changes; the run's steps and cost). A top bar with a
   command palette (⌘K), notifications and the account. Home, Run, Workspaces and Project stop being separate pages: they
   are views in the same shell, addressable by URL.
2. **Style C (Minimal) is the default**, in a graphite palette with the brand's turquoise as the accent (dark by default, a
   light variant too). **Styles A (Deep Ocean), B (Glass) and D (Terminal Grid) are themes** the user can switch to, next to
   the existing ones. A theme is a set of colour tokens plus, for B and D, a few surface rules (blur, borders, type); the
   layout is the same in all of them.
3. **The editor wears the shell**: its tabs, colours and font come from the active theme (as the daemon already writes its
   settings); the VS Code workbench's own activity bar, title bar and panel chrome are hidden where its settings allow, and
   what cannot be hidden is recorded in ADR 0003, not hidden by hacks.
4. **The graph becomes a workspace**: nodes can be opened (tasks, the agent's conversation, checks, diff), not only looked at.
   Editing a Flow in the graph is later and needs the Flow engine's branching (ADR 0002).
5. **The phone gets its own layout** from the same components: a bottom bar (Runs, Agents, Review, Terminal), full-screen
   panels instead of side columns, and the touch rules already found in M3 #2. Not the desktop UI squeezed.
6. **The shell is built from panels** (terminal, chat, review, editor, graph, run steps are each a panel with a name, a title,
   an icon and a place), registered in one place. This is the seam a module system would later plug into (ADR 0011, proposed).
7. **Work goes in small pull requests, the owner merging between them**, in the order of the roadmap; nothing that works
   today is removed before its replacement is in the shell.

## Alternatives

- **Keep the pages and polish the cards.** Cheap, and does not answer the review: the app would still feel like an admin panel.
- **One big rewrite pull request.** Faster to see, hard to review, and it would break what runs today.
- **Another style as the default (A or B).** The owner chose C: density and legibility on a phone matter most; A, B and D stay
  one click away.

## Consequences

- 🟢 One place for the whole loop (start, watch, review, take over, chat) with the code next to it.
- 🟢 Themes become real styles, not only palettes; the layout is tested once.
- 🟡 A large refactor of `apps/web` (router, views, styles); its tests move with it. The Core API does not change.
- 🟡 B (glass) costs GPU on phones; it stays opt-in, and reduced-motion and reduced-transparency preferences are honoured.
- 🟡 Hiding VS Code's own chrome is limited by what its settings allow (ADR 0003 records what was already tried).
