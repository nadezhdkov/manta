import { describe, expect, it } from "vitest";
import { redact, registerSecret } from "../src/index.ts";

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
