import { reactive } from "vue";

export type ThemeId = "studio-dark" | "studio-light" | "manta-dark" | "manta-light" | "glass" | "acrylic" | "terminal-grid" | "everest" | "autumn" | "tokyo-purple" | "obsidian";
/** What the user picks: a theme, or "system" (Studio dark or light, following the device). */
export type ThemeChoice = ThemeId | "system";

export const THEMES: ReadonlyArray<{ id: ThemeId; name: string; scheme: "dark" | "light"; blurb: string }> = [
  { id: "studio-dark", name: "Studio Dark", scheme: "dark", blurb: "Graphite and turquoise: compact and quiet. The default." },
  { id: "studio-light", name: "Studio Light", scheme: "light", blurb: "The same layout on white." },
  { id: "manta-dark", name: "Deep Ocean", scheme: "dark", blurb: "Deep water and turquoise: the original Manta look." },
  { id: "manta-light", name: "Manta Light", scheme: "light", blurb: "The original palette on white." },
  { id: "glass", name: "Glass", scheme: "dark", blurb: "Frosted panels over teal water." },
  { id: "acrylic", name: "Acrylic", scheme: "dark", blurb: "Smoked glass over a soft colour wash. A see-through window needs the native app." },
  { id: "terminal-grid", name: "Terminal Grid", scheme: "dark", blurb: "Phosphor green, monospace, dashed boxes." },
  { id: "everest", name: "Everest", scheme: "light", blurb: "Snow, mist and mountain blue." },
  { id: "autumn", name: "Autumn", scheme: "light", blurb: "Parchment, maple and evergreen." },
  { id: "tokyo-purple", name: "Tokyo Purple", scheme: "dark", blurb: "Night violet, in the JetBrains style." },
  { id: "obsidian", name: "Obsidian", scheme: "dark", blurb: "Near black, with a blue accent and an orange signal. The darkest one." },
];

const KEY = "manta.theme";
const IDS = new Set<string>(THEMES.map((t) => t.id));

/** `choice` is what the user picked; `active` is the theme actually shown (they differ for "system"). */
export const theme = reactive<{ choice: ThemeChoice; active: ThemeId }>({ choice: stored(), active: resolveTheme(stored()) });

function prefersDark(): boolean {
  return typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)").matches : true;
}

/** The saved choice; anything unknown (an old or edited value) is "system". */
export function stored(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v && IDS.has(v) ? (v as ThemeId) : "system";
  } catch {
    return "system";
  }
}

/** The theme that is actually shown for a choice. */
export function resolveTheme(choice: ThemeChoice, dark: boolean = prefersDark()): ThemeId {
  return choice === "system" ? (dark ? "studio-dark" : "studio-light") : choice;
}

/** Puts a choice on the page: the `data-theme` attribute and the browser's address-bar colour. */
export function applyTheme(choice: ThemeChoice = theme.choice): void {
  const id = resolveTheme(choice);
  const root = document.documentElement;
  root.dataset.theme = id;
  theme.active = id;
  const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg);
}

export function setTheme(choice: ThemeChoice): void {
  theme.choice = choice;
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Storage may be blocked; the choice then lasts until the tab closes.
  }
  applyTheme(choice);
}

/** Applies the saved choice and follows the device while the choice is "system". */
export function startThemes(): void {
  theme.choice = stored();
  applyTheme();
  if (typeof matchMedia === "function") matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => theme.choice === "system" && applyTheme());
}

const EDITOR_TOKENS = ["bg", "surface", "raised", "line", "text", "muted", "accent", "accent-deep", "on-accent", "attention", "danger", "ok", "syn-keyword", "syn-string", "syn-fn", "syn-var", "syn-type", "syn-comment"] as const;

/** The CSS minifier writes #ffffff as #fff; the daemon wants the six-digit form. */
export const longHex = (v: string): string => (/^#[0-9a-f]{3}$/i.test(v) ? `#${[...v.slice(1)].map((c) => c + c).join("")}` : v);

/** The active theme as the daemon wants it for the editor: its scheme and the colour tokens, read from the page's CSS. */
export function editorTheme(): { scheme: "dark" | "light"; tokens: Record<string, string> } {
  const style = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const name of EDITOR_TOKENS) tokens[name] = longHex(style.getPropertyValue(`--${name}`).trim());
  return { scheme: THEMES.find((t) => t.id === theme.active)?.scheme ?? "dark", tokens };
}
