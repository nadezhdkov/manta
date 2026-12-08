import { describe, expect, it } from "vitest";
import { resolveMantaHome, runtimePaths } from "../src/index.ts";

describe("resolveMantaHome", () => {
  it("defaults to ~/.manta", () => {
    expect(resolveMantaHome({}, "/home/u")).toBe("/home/u/.manta");
  });

  it("uses MANTA_HOME when set, normalised", () => {
    expect(resolveMantaHome({ MANTA_HOME: "/srv/manta/../m" }, "/home/u")).toBe("/srv/m");
  });

  it("ignores a blank MANTA_HOME", () => {
    expect(resolveMantaHome({ MANTA_HOME: "  " }, "/home/u")).toBe("/home/u/.manta");
  });

  it("refuses a relative MANTA_HOME", () => {
    expect(() => resolveMantaHome({ MANTA_HOME: "state" }, "/home/u")).toThrow(/absolute/);
  });
});

describe("runtimePaths", () => {
  it("places everything under the home", () => {
    const p = runtimePaths("/m");
    expect(Object.values(p).every((v) => v === "/m" || v.startsWith("/m/"))).toBe(true);
    expect(p.database).toBe("/m/manta.db");
  });
});
