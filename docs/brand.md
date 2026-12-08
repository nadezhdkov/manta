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

Deep water, one lavender accent taken from the logo. Dark is the default; light follows the system.

| Token | Dark | Light | Role |
|---|---|---|---|
| `bg` | `#0B1220` | `#F7F9FC` | page |
| `surface` | `#111A2E` | `#FFFFFF` | panels, cards |
| `line` | `#1E2A44` | `#E3E8F0` | borders, dividers |
| `text` | `#E6ECF5` | `#0F172A` | primary text |
| `muted` | `#8A97AD` | `#5B6678` | secondary text |
| `accent` | `#A89AF5` | `#6354C0` | the one brand color (from the logo): links, focus, active state |
| `accent-deep` | `#7364CB` | `#4F42A3` | pressed state, the logo's shaded wing |
| `attention` | `#F5B544` | `#B7791F` | waiting for a human (approval gates, questions) |
| `danger` | `#F87171` | `#DC2626` | failures, stop |

States are never color alone: always an icon and a word too (Navarch's rule).

## Type and shape

- UI: Inter (or the system UI font); code and terminals: JetBrains Mono.
- One radius (8 px), one shadow tier, generous spacing. Motion is short and eased, like gliding: 150–200 ms, no bounce.

## Assets

| File | Use |
|---|---|
| [assets/manta-logo.svg](assets/manta-logo.svg) | the glyph (favicon, app icon source) |
| [assets/manta-icon.png](assets/manta-icon.png) | 512 px render of the glyph |
| [assets/manta-banner-dark.svg](assets/manta-banner-dark.svg), [light](assets/manta-banner-light.svg) | README banner |
