import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { parentPidFrom, processAlive, watchParent } from "../src/parent-watch.ts";

describe("parent watch", () => {
  it("sees a live process and a dead one", async () => {
    expect(processAlive(process.pid)).toBe(true);
    const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
    await new Promise((r) => child.on("exit", r));
    expect(processAlive(child.pid!)).toBe(false);
  });

  it("treats EPERM as alive (it exists, it is just not ours)", () => {
    expect(processAlive(1, () => { throw Object.assign(new Error("x"), { code: "EPERM" }); })).toBe(true);
  });

  it("calls onGone once when the parent disappears, and stops watching", async () => {
    vi.useFakeTimers();
    let alive = true;
    const onGone = vi.fn();
    watchParent(4242, onGone, 100, () => alive);
    vi.advanceTimersByTime(350);
    expect(onGone).not.toHaveBeenCalled();
    alive = false;
    vi.advanceTimersByTime(1000);
    expect(onGone).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("accepts only a sensible pid", () => {
    expect(parentPidFrom("1234")).toBe(1234);
    expect([parentPidFrom(undefined), parentPidFrom(""), parentPidFrom("abc"), parentPidFrom("-5"), parentPidFrom("1"), parentPidFrom("0"), parentPidFrom(String(process.pid))]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});
