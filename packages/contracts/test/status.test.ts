import { describe, expect, it } from "vitest";
import { canTransitionRun, canTransitionTask, isTerminalRun, isTerminalTask } from "../src/index.ts";

describe("task machine", () => {
  it("runs the happy path and nothing else out of order", () => {
    expect(canTransitionTask("pending", "ready")).toBe(true);
    expect(canTransitionTask("ready", "running")).toBe(true);
    expect(canTransitionTask("running", "succeeded")).toBe(true);
    expect(canTransitionTask("pending", "running")).toBe(false);
    expect(canTransitionTask("succeeded", "ready")).toBe(false);
  });

  it("lets a failed task be retried but not a cancelled one", () => {
    expect(canTransitionTask("failed", "ready")).toBe(true);
    expect(canTransitionTask("cancelled", "ready")).toBe(false);
    expect(isTerminalTask("cancelled")).toBe(true);
  });
});

describe("run machine", () => {
  it("moves forward along the sequence and may skip stages", () => {
    expect(canTransitionRun("created", "planning")).toBe(true);
    expect(canTransitionRun("created", "executing")).toBe(true);
    expect(canTransitionRun("executing", "planning")).toBe(false);
  });

  it("allows the fix loop back from verifying to executing", () => {
    expect(canTransitionRun("verifying", "executing")).toBe(true);
  });

  it("asks for an approval at any active stage, and returns to the stage after it", () => {
    for (const stage of ["planning", "executing", "verifying", "reviewing"] as const) expect(canTransitionRun(stage, "awaiting_approval")).toBe(true);
    expect(canTransitionRun("created", "awaiting_approval")).toBe(true);
    expect(canTransitionRun("done", "awaiting_approval")).toBe(false);
    expect(canTransitionRun("ready_for_pr", "awaiting_approval")).toBe(false);
    expect(canTransitionRun("awaiting_approval", "verifying")).toBe(true);
  });

  it("leaves through side exits and returns from pause, never from done or cancelled", () => {
    expect(canTransitionRun("executing", "paused")).toBe(true);
    expect(canTransitionRun("paused", "executing")).toBe(true);
    expect(canTransitionRun("done", "failed")).toBe(false);
    expect(canTransitionRun("cancelled", "executing")).toBe(false);
    expect(isTerminalRun("done")).toBe(true);
  });

  it("returns from failed only on a retry, to a stage that is not created or done", () => {
    expect(canTransitionRun("failed", "executing")).toBe(true);
    expect(canTransitionRun("failed", "created")).toBe(false);
    expect(canTransitionRun("failed", "done")).toBe(false);
  });
});
