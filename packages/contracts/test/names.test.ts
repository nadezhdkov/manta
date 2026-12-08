import { describe, expect, it } from "vitest";
import { codename, isRunName, uniqueCodename } from "../src/index.ts";

describe("codename", () => {
  it("is the same for the same seed and looks like a name", () => {
    expect(codename("run_1")).toBe(codename("run_1"));
    expect(isRunName(codename("run_1"))).toBe(true);
  });

  it("numbers a name that is already taken", () => {
    const base = codename("run_1");
    expect(uniqueCodename("run_1", (n) => n === base)).toBe(`${base}-2`);
    expect(uniqueCodename("run_1", (n) => n === base || n === `${base}-2`)).toBe(`${base}-3`);
  });

  it("does not take a run id for a name", () => {
    expect(isRunName("run_01HZ")).toBe(false);
  });
});
