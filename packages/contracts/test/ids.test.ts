import { describe, expect, it } from "vitest";
import { newId, ulid } from "../src/index.ts";

describe("ids", () => {
  it("has the prefix and a 26-character Crockford ULID", () => {
    expect(newId("run")).toMatch(/^run_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("is strictly increasing, even within one millisecond and when the clock goes back", () => {
    const ids = [ulid(1_000_000), ulid(1_000_000), ulid(1_000_000), ulid(999_000), ulid(1_000_001)];
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("sorts by time across milliseconds", () => {
    expect(ulid(2_000_000) < ulid(2_000_001)).toBe(true);
  });
});
