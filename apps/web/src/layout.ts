import { reactive } from "vue";

/** Which panels are shown and how big they are, saved on this device only (like the theme). */
export type LayoutState = { sidebar: boolean; agents: boolean; flow: boolean; sidebarW: number; agentsW: number; dockH: number };

const KEY = "manta.layout";
export const LIMITS = { sidebarW: [160, 420], agentsW: [260, 720], dockH: [120, 640] } as const;
export const DEFAULTS: LayoutState = { sidebar: true, agents: true, flow: true, sidebarW: 224, agentsW: 352, dockH: 240 };

export const layout = reactive<LayoutState>({ ...DEFAULTS });

const clamp = (n: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, Math.round(n)));

/** A saved value is trusted only when it has the right type; anything else falls back to the default. */
export function parseLayout(raw: string | null): LayoutState {
  const out = { ...DEFAULTS };
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    for (const k of ["sidebar", "agents", "flow"] as const) if (typeof v[k] === "boolean") out[k] = v[k] as boolean;
    for (const k of ["sidebarW", "agentsW", "dockH"] as const) if (typeof v[k] === "number" && Number.isFinite(v[k])) out[k] = clamp(v[k] as number, LIMITS[k]);
  } catch {
    // A broken saved value is the same as none.
  }
  return out;
}

function apply(): void {
  // Set through the CSSOM: the daemon's CSP forbids inline style attributes, not this.
  const root = document.documentElement.style;
  root.setProperty("--sidebar-w", `${layout.sidebarW}px`);
  root.setProperty("--agents-w", `${layout.agentsW}px`);
  root.setProperty("--dock-h", `${layout.dockH}px`);
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...layout }));
  } catch {
    // Storage may be blocked; the layout then lasts until the tab closes.
  }
}

export function startLayout(): void {
  Object.assign(layout, parseLayout(localStorage.getItem(KEY)));
  apply();
}

function change(patch: Partial<LayoutState>): void {
  Object.assign(layout, patch);
  apply();
  save();
}

export const toggleSidebar = (): void => change({ sidebar: !layout.sidebar });
export const toggleAgents = (): void => change({ agents: !layout.agents });
export const toggleFlow = (): void => change({ flow: !layout.flow });
export const setSize = (key: "sidebarW" | "agentsW" | "dockH", px: number): void => change({ [key]: clamp(px, LIMITS[key]) });
export const resetSize = (key: "sidebarW" | "agentsW" | "dockH"): void => change({ [key]: DEFAULTS[key] });
export const resetLayout = (): void => change({ ...DEFAULTS });
/** Only the work: hides the sidebar and the agents panel (or shows them again when both are hidden). */
export function focusMode(): void {
  const hidden = !layout.sidebar && !layout.agents;
  change({ sidebar: hidden, agents: hidden });
}
