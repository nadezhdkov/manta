// Ported from Navarch (packages/contracts/src/adapter.ts, MIT, same owner): the contract between the core and an agent
// adapter. Differences: a task runs in a workspace (a worktree), not a "sandbox", and there is no container kind yet.
import { z } from "zod";
import { Billing, TaskError, UsageRecord } from "./events.ts";
import type { ToolGrant } from "./grant.ts";

export const Confidence = z.enum(["confirmed", "inferred", "gap"]);
export type Confidence = z.infer<typeof Confidence>;

export const Claim = z.object({
  text: z.string(),
  confidence: Confidence,
  evidence: z
    .array(
      z.object({
        file: z.string().optional(),
        line: z.number().int().optional(),
        command: z.string().optional(),
        artifact: z.string().optional(),
      }),
    )
    .optional(),
});
export type Claim = z.infer<typeof Claim>;

export const TaskResult = z.object({
  status: z.enum(["succeeded", "failed", "needs_input"]),
  summary: z.string(),
  artifacts: z.array(z.string()),
  claims: z.array(Claim),
  usage: z.array(UsageRecord),
  error: TaskError.optional(),
  /** Structured results for later flow nodes; the runtime adds `summary` for agents. */
  outputs: z.record(z.string(), z.unknown()).optional(),
});
export type TaskResult = z.infer<typeof TaskResult>;

export type AgentProfile = {
  id: string;
  role: string;
  instructions: string;
};

/** The directory a task works in: a git worktree on a `manta/*` branch, created by the runner. */
export type WorkspaceHandle = {
  id: string;
  kind: "worktree";
  path: string;
  branch: string;
  baseCommit: string;
};

export type TaskContext = {
  taskId: string;
  runId: string;
  attempt: number;
  profile: AgentProfile;
  instructions: string;
  /** Model pinned for the run, if any. */
  model?: string;
  workspace: WorkspaceHandle;
  tools: ToolGrant;
  budget: { maxCost: number; maxTurns: number; timeoutMs: number };
  /** Opaque token from an earlier attempt, letting the adapter continue where it stopped. */
  resumeToken?: string;
  /**
   * The new turn to send when resuming with `resumeToken`; adapters fall back to their own "continue where you
   * stopped" prompt. Carries the user's instructions.
   */
  resumePrompt?: string;
};

export type AdapterEvent =
  | { kind: "progress"; message: string; tool?: string }
  | { kind: "log"; line: string }
  | { kind: "resume_token"; token: string }
  | { kind: "denied"; tool: string; input: string }
  | { kind: "quota"; window: string; utilization?: number; resetsAt?: string; exhausted?: boolean; modelPrefix?: string }
  /** A sub-agent the agent started on its own; part of the task, observed only. */
  | { kind: "subagent"; id: string; description: string; status: "started" | "finished" };

export type AdapterIO = {
  emit(event: AdapterEvent): void;
};

export type AdapterCapabilities = {
  streaming: boolean;
  ownTools: boolean;
  resumable: boolean;
  /**
   * How the grant's command allowlist is enforced:
   * - `exact`: every command is checked against the allowlist (rules or the adapter's own tools).
   * - `sandbox`: commands are not filtered one by one; an OS sandbox confines writes to the workspace and blocks
   *   network instead.
   */
  enforcement: "exact" | "sandbox";
  /**
   * How the adapter's use is paid for, for usage records that do not say: `metered` per call (API keys) or `plan`
   * (subscription or free tier). Budgets count `metered` only.
   */
  billing: Billing;
};

export type HealthStatus = { ok: boolean; detail: string };

export interface AgentAdapter {
  readonly id: string;
  capabilities(): AdapterCapabilities;
  healthcheck(): Promise<HealthStatus>;
  run(ctx: TaskContext, io: AdapterIO): Promise<TaskResult>;
  cancel(taskId: string): Promise<void>;
  /** Why this adapter cannot run `model` right now (for example its provider has no API key), or undefined when it can. */
  unavailableReason?(model?: string): string | undefined;
  /** Stops every running task without marking it cancelled (daemon shutdown). */
  stopAll(): Promise<void>;
}
