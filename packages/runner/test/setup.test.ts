import { mkdtempSync, existsSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerSecret } from "@manta/contracts";
import { MAX_OUTPUT_BYTES, runSetup } from "../src/index.ts";

const allowAll = () => true;

describe("runSetup", () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "manta-setup-")));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("runs the commands in order, in the given directory", async () => {
    const result = await runSetup({
      cwd: dir,
      commands: ["node -e process.stdout.write(process.cwd())", "node -e require('fs').writeFileSync('marker','x')"],
      authorize: allowAll,
    });
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(result.steps[0]?.output).toBe(dir);
    expect(existsSync(join(dir, "marker"))).toBe(true);
    expect(result.skipped).toEqual([]);
  });

  it("succeeds with no commands", async () => {
    expect(await runSetup({ cwd: dir, commands: [], authorize: allowAll })).toEqual({ ok: true, steps: [], skipped: [] });
  });

  it("stops at the first failure and lists what it skipped", async () => {
    const result = await runSetup({
      cwd: dir,
      commands: ["node -e process.exit(3)", "node -e require('fs').writeFileSync('marker','x')"],
      authorize: allowAll,
    });
    expect(result.ok).toBe(false);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({ status: "failed", code: 3 });
    expect(result.skipped).toEqual(["node -e require('fs').writeFileSync('marker','x')"]);
    expect(existsSync(join(dir, "marker"))).toBe(false);
  });

  it("never runs a command the authorizer refuses", async () => {
    const result = await runSetup({
      cwd: dir,
      commands: ["node -e require('fs').writeFileSync('marker','x')"],
      authorize: () => false,
    });
    expect(result.ok).toBe(false);
    expect(result.steps[0]).toMatchObject({ status: "denied", output: "" });
    expect(existsSync(join(dir, "marker"))).toBe(false);
  });

  it("treats an authorizer that throws as a refusal", async () => {
    const result = await runSetup({
      cwd: dir,
      commands: ["node --version"],
      authorize: () => {
        throw new Error("policy down");
      },
    });
    expect(result.steps[0]?.status).toBe("denied");
  });

  it("asks the authorizer about the normalised command", async () => {
    const seen: string[] = [];
    await runSetup({
      cwd: dir,
      commands: ["  node   --version  "],
      authorize: (c) => {
        seen.push(c);
        return true;
      },
    });
    expect(seen).toEqual(["node --version"]);
  });

  it("refuses an empty command", async () => {
    const result = await runSetup({ cwd: dir, commands: ["   "], authorize: allowAll });
    expect(result.steps[0]?.status).toBe("denied");
  });

  it("does not use a shell: operators are plain arguments", async () => {
    const result = await runSetup({
      cwd: dir,
      commands: ["node -e require('fs').writeFileSync('first','x') && node -e require('fs').writeFileSync('second','x')"],
      authorize: allowAll,
    });
    expect(result.ok).toBe(true);
    expect(existsSync(join(dir, "first"))).toBe(true);
    expect(existsSync(join(dir, "second"))).toBe(false);
  });

  it("reports a command that cannot start", async () => {
    const result = await runSetup({ cwd: dir, commands: ["manta-no-such-binary --x"], authorize: allowAll });
    expect(result.steps[0]?.status).toBe("error");
  });

  it("kills a command that runs too long", async () => {
    const result = await runSetup({ cwd: dir, commands: ["node -e setTimeout(()=>{},60000)"], authorize: allowAll, timeoutMs: 300 });
    expect(result.steps[0]?.status).toBe("timeout");
    expect(result.ok).toBe(false);
  });

  it("keeps only the tail of long output", async () => {
    const result = await runSetup({ cwd: dir, commands: ["node -e process.stdout.write('a'.repeat(20000)+'END')"], authorize: allowAll });
    const output = result.steps[0]!.output;
    expect(output.endsWith("END")).toBe(true);
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES + 4);
  });

  it("gives commands a minimal environment, without the daemon's tokens", async () => {
    process.env.MANTA_TEST_SECRET = "hunter2";
    try {
      const result = await runSetup({
        cwd: dir,
        commands: ["node -e process.stdout.write(String(process.env.MANTA_TEST_SECRET)+'|'+process.env.CI+'|'+process.env.EXTRA)"],
        authorize: allowAll,
        env: { EXTRA: "yes" },
      });
      expect(result.steps[0]?.output).toBe("undefined|1|yes");
    } finally {
      delete process.env.MANTA_TEST_SECRET;
    }
  });

  it("redacts secrets in the output, the command text and the skipped list", async () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(3)}`;
    const result = await runSetup({
      cwd: dir,
      commands: [`node -e process.stdout.write('${token}');process.exit(1)`, `echo ${token}`],
      authorize: allowAll,
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain(token);
    expect(result.steps[0]?.output).toBe("[REDACTED]");
    expect(result.steps[0]?.command).toContain("[REDACTED]");
    expect(result.skipped[0]).toBe("echo [REDACTED]");
  });

  it("redacts a secret that sits at the edge of the kept tail", async () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(3)}`;
    const result = await runSetup({
      cwd: dir,
      commands: [`node -e process.stdout.write('x'.repeat(${MAX_OUTPUT_BYTES - 10})+'${token}')`],
      authorize: allowAll,
    });
    expect(result.steps[0]?.output).not.toContain("a1B2c3D4e5");
  });

  it("redacts a secret registered at runtime", async () => {
    registerSecret("hunter2-hunter2");
    const result = await runSetup({ cwd: dir, commands: ["node -e process.stdout.write('pw=hunter2-hunter2')"], authorize: allowAll });
    expect(result.steps[0]?.output).toBe("pw=[REDACTED]");
  });

  it("throws if the directory does not exist", async () => {
    await expect(runSetup({ cwd: join(dir, "missing"), commands: ["node --version"], authorize: allowAll })).rejects.toThrow(/does not exist/);
  });
});
