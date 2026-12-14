// Ported from Navarch (packages/agent-runtime/src/runtime.ts, MIT, same owner), without the container hardening, the
// model router, summary artifacts and setup (the orchestrator runs setup once per workspace, before any agent).
import { redact, type Actor, type AgentAdapter, type NewEvent, type TaskResult, type ToolGrant, type WorkspaceHandle } from "@manta/contracts";
import { changedFiles } from "@manta/runner";
import type { Profile } from "./profiles.ts";

export type RuntimeDeps = {
  adapters: ReadonlyMap<string, AgentAdapter>;
  /** Records an event. Everything the agent does that matters is one. */
  publish: (event: NewEvent) => void;
  /** Raw agent log lines, already redacted. */
  onLog?: (runId: string, taskId: string, line: string) => void;
};

export type TaskSpec = {
  runId: string;
  taskId: string;
  attempt: number;
  workspace: WorkspaceHandle;
  adapter: string;
  profile: Profile;
  instructions: string;
  model?: string;
  tools: ToolGrant;
  budget: { maxCost: number; maxTurns: number; timeoutMs: number };
  resumeToken?: string;
  resumePrompt?: string;
  /** Aborted when the task is cancelled or the daemon stops. */
  signal?: AbortSignal;
};

export type TaskOutcome = TaskResult & {
  durationMs: number;
  /** Billed cost of this attempt (metered use only). */
  cost: number;
  /** Paths the workspace changed since its base commit, after the attempt. */
  changedFiles: string[];
};

/**
 * Runs one agent task: calls the adapter, turns what it reports into events, and returns the outcome with the files
 * the workspace changed. It never decides what is allowed (the grant comes from the caller, which asked the Policy
 * Engine) and never throws for an agent's failure: that is a `failed` outcome.
 */
export class AgentRuntime {
  private readonly deps: RuntimeDeps;

  constructor(deps: RuntimeDeps) {
    this.deps = deps;
  }

  async execute(spec: TaskSpec): Promise<TaskOutcome> {
    const started = Date.now();
    const adapter = this.deps.adapters.get(spec.adapter);
    const failed = (kind: "fatal" | "cancelled", message: string): TaskOutcome => ({
      status: "failed",
      summary: "",
      artifacts: [],
      claims: [],
      usage: [],
      error: { kind, message: redact(message) },
      cost: 0,
      durationMs: Date.now() - started,
      changedFiles: [],
    });
    if (!adapter) return failed("fatal", `unknown adapter: ${spec.adapter}`);
    if (spec.signal?.aborted) return failed("cancelled", "cancelled before the agent started");

    const actor: Actor = { kind: "agent", profile: spec.profile.id, adapter: adapter.id, ...(spec.model ? { model: spec.model } : {}) };
    const publish = (event: Omit<NewEvent, "run_id" | "task_id" | "actor">) =>
      this.deps.publish({ ...event, run_id: spec.runId, task_id: spec.taskId, actor } as NewEvent);
    // The adapter can only kill a process it started; a cancel that arrives while it is starting reaches it here.
    const stop = () => void adapter.cancel(spec.taskId);

    const seen = new Map<string, string>();
    let result: TaskResult;
    try {
      const running = adapter.run(
        {
          taskId: spec.taskId,
          runId: spec.runId,
          attempt: spec.attempt,
          profile: spec.profile,
          instructions: spec.instructions,
          ...(spec.model ? { model: spec.model } : {}),
          workspace: spec.workspace,
          tools: spec.tools,
          budget: spec.budget,
          ...(spec.resumeToken ? { resumeToken: spec.resumeToken } : {}),
          ...(spec.resumePrompt ? { resumePrompt: spec.resumePrompt } : {}),
        },
        {
          emit: (event) => {
            if (event.kind === "log") this.deps.onLog?.(spec.runId, spec.taskId, redact(event.line));
            else if (event.kind === "progress") {
              publish({ type: "task.progress", payload: { message: redact(event.message), ...(event.tool ? { tool: event.tool } : {}) } });
            } else if (event.kind === "denied") {
              publish({ type: "policy.denied", payload: { action: `tool.${event.tool}`, resource: redact(event.input), reason: "the agent was denied this tool call (by the tool grant or by the agent's own permission rules)" } });
            } else if (event.kind === "resume_token") {
              publish({ type: "task.resume_token", payload: { adapter: adapter.id, token: event.token } });
            }
            else if (event.kind === "quota") {
              // Agents repeat the same reading many times a run: record it when it changes.
              const key = `${event.window}|${event.utilization === undefined ? "" : Math.round(event.utilization)}|${event.resetsAt ?? ""}|${event.exhausted ? 1 : 0}`;
              if (seen.get(event.window) !== key) {
                seen.set(event.window, key);
                publish({ type: "agent.quota", payload: { adapter: adapter.id, window: event.window, ...(event.utilization === undefined ? {} : { utilization: event.utilization }), ...(event.resetsAt ? { resets_at: event.resetsAt } : {}), ...(event.exhausted ? { exhausted: true } : {}) } });
              }
            }
            // `subagent` has no Manta event yet; it is observed by the adapter only.
          },
        },
      );
      spec.signal?.addEventListener("abort", stop, { once: true });
      if (spec.signal?.aborted) stop();
      result = await running;
    } catch (err) {
      return failed(spec.signal?.aborted ? "cancelled" : "fatal", err instanceof Error ? err.message : String(err));
    } finally {
      spec.signal?.removeEventListener("abort", stop);
    }

    // Records that do not say how they are paid for take the adapter's own billing.
    const billing = adapter.capabilities().billing;
    for (const usage of result.usage) publish({ type: "model.call.completed", payload: { ...usage, billing: usage.billing ?? billing } });
    const summary = redact(result.summary);
    let files: string[] = [];
    try {
      files = await changedFiles(spec.workspace.path, spec.workspace.baseCommit);
    } catch {
      // The workspace vanished or git failed: the task result still stands; verification will say what is wrong.
    }
    return {
      ...result,
      summary,
      ...(result.error ? { error: { ...result.error, message: redact(result.error.message) } } : {}),
      outputs: { ...result.outputs, summary },
      cost: result.usage.reduce((sum, u) => ((u.billing ?? billing) === "metered" ? sum + u.cost : sum), 0),
      durationMs: Date.now() - started,
      changedFiles: files,
    };
  }
}
