import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RateLimiter } from "../src/rate-limit.ts";
import { loadToken, safeEqual } from "../src/token.ts";

describe("token", () => {
  it("makes a random token with mode 0600 once, then reuses it", () => {
    const home = mkdtempSync(join(tmpdir(), "mantad-token-"));
    const token = loadToken(home);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
    expect(loadToken(home)).toBe(token);
  });

  it("refuses a token file too short to be random", () => {
    const home = mkdtempSync(join(tmpdir(), "mantad-token-"));
    writeFileSync(join(home, "token"), "hunter2\n");
    expect(() => loadToken(home)).toThrow(/shorter than 32/);
  });

  it("compares exactly, whatever the lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abd", "abc")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("abcdef", "abc")).toBe(false);
    expect(safeEqual("", "abc")).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("allows the limit per window, then blocks until the window ends", () => {
    let now = 0;
    const limiter = new RateLimiter(2, 1000, () => now);
    expect([limiter.hit("a"), limiter.hit("a"), limiter.hit("a")]).toEqual([true, true, false]);
    expect(limiter.blocked("a")).toBe(true);
    expect(limiter.hit("b")).toBe(true);
    now = 1000;
    expect(limiter.blocked("a")).toBe(false);
    expect(limiter.hit("a")).toBe(true);
  });
});
