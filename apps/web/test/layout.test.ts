// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULTS, LIMITS, focusMode, layout, parseLayout, resetLayout, setSize, startLayout, toggleSidebar } from "../src/layout.ts";

beforeEach(() => {
  localStorage.clear();
  resetLayout();
  localStorage.clear();
});

describe("layout", () => {
  it("falls back to defaults for missing, broken or wrongly typed saved values and clamps sizes", () => {
    expect(parseLayout(null)).toEqual(DEFAULTS);
    expect(parseLayout("{nope")).toEqual(DEFAULTS);
    expect(parseLayout(JSON.stringify({ sidebar: "yes", agentsW: 99999, dockH: 1 }))).toEqual({ ...DEFAULTS, agentsW: LIMITS.agentsW[1], dockH: LIMITS.dockH[0] });
  });
  it("saves a change and restores it on start, setting the CSS variables", () => {
    toggleSidebar();
    setSize("agentsW", 500);
    Object.assign(layout, DEFAULTS);
    startLayout();
    expect(layout.sidebar).toBe(false);
    expect(layout.agentsW).toBe(500);
    expect(document.documentElement.style.getPropertyValue("--agents-w")).toBe("500px");
  });
  it("focus mode hides both side panels, then shows them again", () => {
    focusMode();
    expect([layout.sidebar, layout.agents]).toEqual([false, false]);
    focusMode();
    expect([layout.sidebar, layout.agents]).toEqual([true, true]);
  });
});
