import { describe, expect, it } from "vitest";
import { RUN_STATUSES, TASK_STATUSES, type MantaEvent, type Task } from "../src/api/types.ts";
import { ago, blockingFailures, changedFiles, clip, describeEvent, isTerminalRun, money, rounds, runStatusInfo, taskBadge, taskStatusInfo } from "../src/lib/format.ts";

const task = (over: Partial<Task>): Task => ({ id: "t", run_id: "r", node_id: "implement", type: "agent", status: "succeeded", attempt: 1, max_attempts: 2, profile: "implementer", adapter: "fake", cost: 0, summary: null, error: null, iteration: 1, stage: null, uses: null, last_activity: null, inputs: null, outputs: null, updated_at: "", ...over });
const event = (type: string, payload: Record<string, unknown>, task_id: string | null = null): MantaEvent => ({ id: "e", seq: 1, ts: "", type, run_id: "r", task_id, actor: { kind: "system" }, payload });

describe("status presentation", () => {
  it("gives every status a word and a glyph, so state is never color alone", () => {
    for (const s of RUN_STATUSES) expect(runStatusInfo(s)).toMatchObject({ label: expect.stringMatching(/\w/), icon: expect.stringMatching(/\S/) });
    for (const s of TASK_STATUSES) expect(taskStatusInfo(s)).toMatchObject({ label: expect.stringMatching(/\w/), icon: expect.stringMatching(/\S/) });
    expect(runStatusInfo("something-new").label).toBe("Unknown");
  });

  it("marks what needs a human as attention, failures as danger, finished work as ok", () => {
    expect(runStatusInfo("awaiting_approval").tone).toBe("attention");
    expect(runStatusInfo("failed").tone).toBe("danger");
    expect(runStatusInfo("done").tone).toBe("ok");
    expect(taskStatusInfo("waiting_approval").tone).toBe("attention");
  });

  it("knows which runs are over", () => {
    expect(["done", "failed", "cancelled"].every(isTerminalRun)).toBe(true);
    expect(["executing", "awaiting_approval", "created"].some(isTerminalRun)).toBe(false);
  });
});

describe("taskBadge", () => {
  it("shows a verification by what its checks said, not by the fact that it ran", () => {
    const verify = (over: Partial<Task>) => task({ uses: "verification.run", type: "action", ...over });
    expect(taskBadge(verify({ outputs: { passed: false } }))).toMatchObject({ label: "Checks failed", tone: "danger" });
    expect(taskBadge(verify({ outputs: { passed: true } }))).toMatchObject({ label: "Checks passed", tone: "ok" });
    expect(taskBadge(verify({ status: "running", outputs: null })).label).toBe("Running");
    expect(taskBadge(task({ outputs: { passed: false } })).label).toBe("Succeeded"); // only verification gets this
  });
});

describe("helpers", () => {
  it("says how long ago, and formats money and long text", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    expect(ago("2026-12-08T11:59:58Z", now)).toBe("just now");
    expect(ago("2026-12-08T11:59:00Z", now)).toBe("1 min ago");
    expect(ago("2026-12-08T09:00:00Z", now)).toBe("3 h ago");
    expect(ago("2026-12-05T12:00:00Z", now)).toBe("3 d ago");
    expect(ago("garbage", now)).toBe("");
    expect(money(0.5)).toBe("$0.50");
    expect(clip("a  b\n c", 10)).toBe("a b c");
    expect(clip("x".repeat(20), 10)).toBe("xxxxxxxxx…");
  });

  it("groups tasks into rounds of the fix loop, in order", () => {
    const r = rounds([task({ id: "a", iteration: 2 }), task({ id: "b", iteration: 1 }), task({ id: "c", iteration: 1, node_id: "verify" })]);
    expect(r.map((x) => [x.iteration, x.tasks.map((t) => t.id)])).toEqual([[1, ["b", "c"]], [2, ["a"]]]);
  });

  it("reads what a verification and an agent reported, tolerating anything else", () => {
    expect(blockingFailures(task({ outputs: { blocking_failures: ["lint: exited with 1"] } }))).toEqual(["lint: exited with 1"]);
    expect(blockingFailures(task({ outputs: { blocking_failures: "nope" } }))).toEqual([]);
    expect(blockingFailures(task({ outputs: null }))).toEqual([]);
    expect(changedFiles(task({ outputs: { changed_files: ["a.ts"] } }))).toEqual(["a.ts"]);
  });
});

describe("describeEvent", () => {
  const nodes = new Map([["t1", "verify"]]);
  it("writes one readable line per kind of event", () => {
    expect(describeEvent(event("run.status_changed", { from: "executing", to: "verifying", reason: "verify started" }))).toBe("Run verifying: verify started");
    expect(describeEvent(event("task.status_changed", { from: "ready", to: "running", attempt: 1 }, "t1"), nodes)).toBe("verify running");
    expect(describeEvent(event("task.status_changed", { from: "running", to: "failed", attempt: 1, error: { kind: "fatal", message: "bad" } }, "t1"), nodes)).toBe("verify failed: bad");
    expect(describeEvent(event("team.member_finished", { member_id: "api", status: "failed", summary: "could not build" }), nodes)).toBe("Member api failed: could not build");
    expect(describeEvent(event("task.completed", { status: "succeeded", summary: "all checks passed" }, "t1"), nodes)).toBe("verify finished (succeeded): all checks passed");
    expect(describeEvent(event("task.progress", { message: "Edit a.ts" }))).toBe("Edit a.ts");
    expect(describeEvent(event("model.call.completed", { model: "m", cost: 0.25 }))).toBe("Model call m: $0.25");
    expect(describeEvent(event("approval.requested", { summary: "Start the implementer" }))).toBe("Approval requested: Start the implementer");
    expect(describeEvent(event("policy.denied", { action: "tool.Bash", reason: "not in the tool grant" }))).toBe("Denied tool.Bash: not in the tool grant");
    expect(describeEvent(event("task.created", { node_id: "implement", iteration: 2 }))).toBe("implement created (round 2)");
    expect(describeEvent(event("something.new", {}))).toBe("something.new");
  });
});

import { groupQuota, untilReset } from "../src/lib/quota.ts";
describe("plan limits", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  it("formats the time to a reset, and nothing for a missing or past one", () => {
    expect(untilReset("2026-12-14T13:01:30Z", now)).toBe("1h 1m");
    expect(untilReset("2026-12-14T12:12:00Z", now)).toBe("12m");
    expect(untilReset("2026-12-19T21:00:00Z", now)).toBe("5d 9h");
    expect(untilReset("2026-12-14T11:00:00Z", now)).toBeNull();
    expect(untilReset(null, now)).toBeNull();
  });
  it("groups by agent, rounds, and marks a window whose reset has passed as stale", () => {
    const row = (adapter: string, window: string, utilization: number | null, resets_at: string | null, exhausted = false) => ({ adapter, window, utilization, resets_at, exhausted, seen_at: "x" });
    const out = groupQuota([row("claude-code", "5h", 46.4, "2026-12-14T13:00:00Z"), row("claude-code", "7d", 62, null), row("codex", "5h", 100, "2026-12-14T09:00:00Z", true), row("other", "1d", null, null)], now);
    expect(out.map((a) => [a.name, a.windows.length])).toEqual([["Claude", 2], ["Codex", 1], ["other", 1]]);
    expect(out[0]!.windows[0]).toMatchObject({ percent: 46, reset: "1h 0m", exhausted: false, stale: false });
    expect(out[1]!.windows[0]).toMatchObject({ percent: 100, reset: null, exhausted: false, stale: true });
    expect(out[2]!.windows[0]).toMatchObject({ percent: null, stale: false });
  });
});
