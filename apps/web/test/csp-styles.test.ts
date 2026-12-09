// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { adoptStyles } from "../src/lib/csp-styles.ts";

describe("adoptStyles", () => {
  it("does nothing, and does not fail, where constructable stylesheets do not exist", () => {
    const root = document.createElement("div");
    expect(() => adoptStyles(root)()).not.toThrow();
  });
});
