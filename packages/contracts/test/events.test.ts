import { describe, expect, it } from "vitest";
import { parsePayload } from "../src/index.ts";

describe("event payloads", () => {
  it("accepts a valid payload and rejects a missing field", () => {
    expect(parsePayload("project.removed", { project_id: "prj_1" })).toEqual({ project_id: "prj_1" });
    expect(() => parsePayload("project.removed", {})).toThrow();
  });

  it("rejects a task transition to an unknown state", () => {
    expect(() => parsePayload("task.status_changed", { from: "pending", to: "flying", attempt: 0 })).toThrow();
  });

  it("keeps the workspace kind to worktree or folder", () => {
    const ok = { workspace_id: "ws_1", project_id: "prj_1", name: "x", kind: "folder", path: "/p" };
    expect(parsePayload("workspace.created", ok).kind).toBe("folder");
    expect(() => parsePayload("workspace.created", { ...ok, kind: "container" })).toThrow();
    expect(parsePayload("code.closed", { workspace_id: "ws_1", reason: "idle" }).reason).toBe("idle");
    expect(() => parsePayload("code.closed", { workspace_id: "ws_1", reason: "bored" })).toThrow();
  });
});
