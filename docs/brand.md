# Visual identity

Status: accepted ([ADR 0006](decisions/0006-license-and-defaults.md)). The owner's brief: **mobility, flow and freedom; minimalist.**

## Name

**Manta**, after the manta ray: large, calm, moves by gliding rather than pushing. Write `Manta` in prose, `manta` for
the CLI, `mantad` for the daemon, `@manta/*` for packages.

## Mark

The owner's glyph, [assets/manta-logo.svg](assets/manta-logo.svg): the manta seen from the front, two wide wings in
lavender with a violet shaded half, a short tail and small cephalic fins. Flat fills, no outline, no gradient. It must read at 16 px (favicon, tab icon, phone home screen) and as a
silhouette in one color. The wordmark is lowercase `manta` in a geometric sans with wide letter spacing; the glyph sits to
its left.

## Color

Status: changed by the owner on 2026-12-09 (brand sheet "Manta IDE"): the accent is turquoise, not lavender. The mark's
file in `docs/assets/` and the README banners still have the lavender fills; the web app's copy is turquoise.

Deep water and one turquoise accent. Dark is the default. Colors are **tokens**, one block per theme in
[`apps/web/src/styles/themes.css`](../apps/web/src/styles/themes.css); nothing in the UI hard-codes a color.

| Token | Manta Dark | Manta Light | Role |
|---|---|---|---|
| `bg` | `#0B1220` | `#F7F9FC` | window |
| `surface` | `#111A2E` | `#FFFFFF` | panels, cards, editor |
| `raised` | `#17233B` | `#EEF2F7` | hover, selected row |
| `line` | `#1E2A44` | `#E3E8F0` | borders, dividers |
| `text` | `#E6ECF5` | `#0F172A` | primary text |
| `muted` | `#8A97AD` | `#5B6678` | secondary text |
| `accent` | `#2DD4BF` | `#0D9488` | the one brand color: links, focus, active state |
| `accent-deep` | `#14B8A6` | `#0F766E` | pressed state |
| `attention` | `#F5B544` | `#B7791F` | waiting for a human (approval gates, questions) |
| `danger` | `#F87171` | `#DC2626` | failures, stop |

States are never color alone: always an icon and a word too (Navarch's rule).

### Themes

The user picks a theme in Settings (saved on that device only); "System" is **Studio Dark** or **Studio Light** by the device
([ADR 0009](decisions/0009-studio-interface.md)).

| Theme | Scheme | Source |
|---|---|---|
| Studio Dark, Studio Light | dark, light | style C (Minimal) of the owner's concept sheet: graphite (`#121417` / `#F4F5F7`) with the brand turquoise; **the defaults**. Studio Light's accent is the darker `#0F766E` so links and focus pass 4.5:1 |
| Deep Ocean (id `manta-dark`) | dark | style A: the brand sheet's original deep-water palette |
| Manta Light | light | the brand sheet's light palette (its accent `#0D9488` is 3.7:1 on white: kept, known) |
| Glass | dark | style B: teal water, frosted translucent panels (blur; opaque when the system asks for reduced transparency) |
| Acrylic | dark | smoked glass (strong blur and saturation, a bright hairline) over a teal / violet / blue colour wash. A browser cannot see through to the desktop; a see-through window needs the native shell (ADR 0010, proposed) |
| Terminal Grid | dark | style D: near-black, phosphor green, monospace everywhere, square dashed boxes |
| Everest | light | palette from the owner (Summit Snow, Morning Mist, Mountain Blue...); text, line and muted derived |
| Autumn | light | palette from the owner (Parchment, Pale Birch, Maple Rust...); text, line and muted derived |
| Tokyo Purple | dark | **approximated** from a screenshot of the JetBrains theme, not its published values |
| Obsidian | dark | all black (`#000000`, panels `#050506`), blue accent, orange signal; **approximated** from a reference screenshot the owner shared (2026-12-09) |

Where an owner-given color is too light to read as text (Everest's Sunrise Flame, Autumn's Harvest Gold) the `attention`
token is a darker derivative and the original stays as `--signal`. Each theme also has `--syn-*` code colors for the editor
theme. A style that is more than a palette (Glass, Terminal Grid) adds a few surface rules at the end of `themes.css`; the
layout is the same in every theme. A new theme is one more block in `themes.css`, one entry in `themes.ts`; `test/themes.test.ts`
checks that every token is defined as `#rrggbb` and that text, muted and accent are readable (4.5:1; Manta Light's and Autumn's
accents are listed exceptions). The embedded VS Code takes its colours from the same tokens (ADR 0003).

## Type and shape

- UI: Inter; code and terminals: JetBrains Mono. Both are bundled (OFL, see `THIRD_PARTY.md`), variable fonts, no network request to a font service.
- One radius (8 px), one shadow tier, generous spacing. Motion is short and eased, like gliding: 150–200 ms, no bounce.

## Assets

| File | Use |
|---|---|
| [assets/manta-logo.svg](assets/manta-logo.svg) | the glyph (favicon, app icon source) |
| [assets/manta-icon.png](assets/manta-icon.png) | 512 px render of the glyph |
| [assets/manta-banner-dark.svg](assets/manta-banner-dark.svg), [light](assets/manta-banner-light.svg) | README banner |

## The run graph (2026-12-09)

A dark "mesh" stage on every theme (it is a screen inside the page): dot grid, a core fed by PROMPT and WORKSPACE, neon cards
by role (agent violet, action teal, approval amber), edges that carry sparks while work happens, a lit ring for the result,
summary tiles and a terminal-style log of the latest events. Inspired by the owner's references, drawn from scratch. Not done: a
graph of many parallel agents (Flows are one chain, ADR 0002); the shape is ready for it, the layout is not.

## The shell (2026-12-09)

Less "generic AI app": on a desktop the top bar became a **sidebar** (icons, the active page tinted with the accent, Sign out
at the bottom); cards lost their shadows for hairline borders; section titles are small uppercase mono eyebrows; status chips
are tinted instead of outlined; controls are 38 px with a mouse and stay 44 px on touch. Phones keep the top bar and the
bottom tab bar. The Project tab keeps the whole window. Not done: a command palette, a denser run list.

