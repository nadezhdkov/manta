import { describe, expect, it } from "vitest";
import { redact, redactDeep, registerSecret } from "../src/index.ts";

describe("redact", () => {
  it("removes well-known token formats", () => {
    const text = "a ghp_abcdefghijklmnopqrstuvwxyz0123 b sk-ant-api03-abcdefghij c AKIAABCDEFGHIJKLMNOP d mtd_" + "x".repeat(24);
    const out = redact(text);
    expect(out).not.toMatch(/ghp_|sk-ant|AKIA|mtd_/);
    expect(out.match(/\[REDACTED\]/g)).toHaveLength(4);
  });

  it("removes a whole private key block and keeps the text around it", () => {
    const out = redact("before\n-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\nafter");
    expect(out).toBe("before\n[REDACTED]\nafter");
  });

  it("does not hang on a BEGIN without an END", () => {
    const text = "-----BEGIN PRIVATE KEY-----".repeat(5000);
    const start = Date.now();
    redact(text);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("redacts values registered at runtime, verbatim", () => {
    registerSecret("correct-horse-battery");
    expect(redact("the key is correct-horse-battery!")).toBe("the key is [REDACTED]!");
  });
});

describe("redact: only real tokens", () => {
  // The event store runs redact on every payload (ADR 0017), so a name that merely contains `sk-` must survive: these are branch
  // names, paths and flow names the store keeps and later uses.
  it("leaves words that end in `sk` and carry on after a dash alone", () => {
    for (const s of ["manta/task-run_01jabcdefghijklmnopqr", "/home/x/worktrees/run_abc/task-implementation-details-here", "risk-assessment-for-the-new-release", "mask-all-the-things-in-the-log-now", "disk-usage-report-for-the-whole-volume", "flow: ask-the-planner-before-building"]) {
      expect(redact(s)).toBe(s);
    }
  });

  it("still redacts a token after punctuation, a space, a quote or the start of the text", () => {
    const key = "sk-ant-api03-abcdefghijklmnop";
    for (const s of [key, ` ${key}`, `=${key}`, `"${key}"`, `Bearer ${key}`, `(${key})`, `key:${key}`]) {
      expect(redact(s)).not.toContain("abcdefghijklmnop");
    }
    expect(redact("token ghp_abcdefghijklmnopqrstuvwx and AKIAABCDEFGHIJKLMNOP")).toBe("token [REDACTED] and [REDACTED]");
    expect(redact("xxxxghp_abcdefghijklmnopqrstuvwx")).toBe("xxxx[REDACTED]"); // glued to other text: still a token
  });
});

describe("redactDeep", () => {
  it("masks every string in a JSON value and returns a new value of the same shape", () => {
    const input = { a: "sk-ant-api03-abcdefghijklmnop", n: 3, ok: true, none: null, list: ["x", "ghp_abcdefghijklmnopqrstuvwx", { deep: "token=sk-ant-api03-abcdefghijklmnop" }] };
    const out = redactDeep(input);
    expect(JSON.stringify(out)).not.toMatch(/abcdefghijklmnop/);
    expect(out).toEqual({ a: "[REDACTED]", n: 3, ok: true, none: null, list: ["x", "[REDACTED]", { deep: "token=[REDACTED]" }] });
    expect(input.a).toBe("sk-ant-api03-abcdefghijklmnop"); // the input is not changed
  });
});
