// Ported and trimmed from Navarch (packages/contracts/src/events.ts, MIT, same owner). Only the events the v1 core
// needs; new types are added here first (contracts first). Workspaces are new in Manta (ADR 0002, architecture overview).
import { z } from "zod";
import { RunStatus, TaskStatus } from "./status.ts";

/** Who caused an event. `device_id` names the paired device a mobile action came from. */
export const Actor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), via: z.enum(["cli", "web", "mobile", "api"]), device_id: z.string().optional() }),
  z.object({ kind: z.literal("system"), component: z.string() }),
  z.object({
    kind: z.literal("agent"),
    profile: z.string(),
    adapter: z.string(),
    model: z.string().optional(),
  }),
]);
export type Actor = z.infer<typeof Actor>;

export const ErrorKind = z.enum([
  "transient",
  "rate_limited",
  "fatal",
  "policy_denied",
  "budget_exceeded",
  "cancelled",
  "interrupted",
]);
export type ErrorKind = z.infer<typeof ErrorKind>;

/** Reason of `running → interrupted → ready` when the user interrupts an agent to give it an instruction; not an attempt. */
export const INSTRUCTION_INTERRUPT = "instruction";

/** Reason of `running → interrupted → ready` when the user pauses a run; not an attempt either. */
export const PAUSE_INTERRUPT = "pause";

export const TaskError = z.object({
  kind: ErrorKind,
  message: z.string(),
  /** For `rate_limited`: when the provider said the quota resets (ISO 8601), if it said so. */
  retry_at: z.string().optional(),
});
export type TaskError = z.infer<typeof TaskError>;

export const Billing = z.enum(["metered", "plan"]);
export type Billing = z.infer<typeof Billing>;

export const UsageRecord = z.object({
  model: z.string(),
  tokens_in: z.number().int().nonnegative(),
  tokens_out: z.number().int().nonnegative(),
  cached_tokens: z.number().int().nonnegative(),
  cost: z.number().nonnegative(),
  latency_ms: z.number().int().nonnegative().optional(),
  /**
   * `metered`: billed per use (API keys); `plan`: included in a subscription or free tier, where `cost` is only an
   * API-equivalent figure. Budgets count `metered` only; absent means `metered`.
   */
  billing: Billing.optional(),
});
export type UsageRecord = z.infer<typeof UsageRecord>;

/** Payload schema for each event type. */
export const EventPayloads = {
  /** A registered repository (or plain folder) on the daemon's machine. */
  "project.added": z.object({ project_id: z.string(), name: z.string(), repo: z.string().nullable(), path: z.string() }),
  "project.removed": z.object({ project_id: z.string() }),
  /**
   * A working copy of a project: a git worktree on its own branch, or a folder (no git assumptions: Orca's "folder
   * workspaces"). A run has exactly one workspace; a workspace may have no run (manual work).
   */
  "workspace.created": z.object({
    workspace_id: z.string(),
    project_id: z.string(),
    name: z.string(),
    kind: z.enum(["worktree", "folder"]),
    path: z.string(),
    /** Absent for folders. */
    branch: z.string().optional(),
    base_commit: z.string().optional(),
  }),
  "workspace.deleted": z.object({ workspace_id: z.string() }),
  /** Control of a workspace moved between an agent and the human (the "hand-off" of the architecture overview). */
  "workspace.handoff": z.object({
    workspace_id: z.string(),
    to: z.enum(["human", "agent"]),
    note: z.string().optional(),
  }),
  /**
   * A code editor (the VS Code server, ADR 0003) was started for a workspace. A terminal in it runs commands as the
   * owner, so the start is a policy decision and an event; the stop is one too.
   */
  // The VS Code editor was removed (ADR 0013); old logs still hold these two events, so they stay readable.
  "code.opened": z.object({ workspace_id: z.string(), server: z.string() }),
  "code.closed": z.object({ workspace_id: z.string(), reason: z.enum(["user", "idle", "shutdown", "exited"]) }),
  /** A terminal (a shell on a pseudo-terminal, M2) was opened in a workspace, or ended. What is typed in it is not recorded. */
  "terminal.opened": z.object({ workspace_id: z.string(), terminal_id: z.string() }),
  // A language server (TypeScript, ADR 0013 E5) started or stopped for a workspace: no file text, only that it ran.
  "lsp.started": z.object({ workspace_id: z.string() }),
  "lsp.stopped": z.object({ workspace_id: z.string(), reason: z.enum(["idle", "shutdown", "user", "exited"]) }),
  "terminal.closed": z.object({ workspace_id: z.string(), terminal_id: z.string(), reason: z.enum(["user", "exited", "shutdown"]) }),
  /**
   * A one-time pairing code was made by the owner (the code itself is never recorded). A phone that presents it becomes
   * a device (M1 #9).
   */
  "device.pairing_opened": z.object({ expires_at: z.string() }),
  /** A phone paired. Only the SHA-256 of its token is recorded: the token itself is shown once, to the phone. */
  /** `kind`: a phone (default) or an agent client such as the MCP server (ADR 0019), which is paired the same way but acts as an agent with a short list of allowed calls. */
  "device.paired": z.object({ device_id: z.string(), name: z.string(), token_hash: z.string().regex(/^[0-9a-f]{64}$/), kind: z.enum(["phone", "agent"]).optional() }),
  "device.revoked": z.object({ device_id: z.string() }),
  /** Flow Studio (ADR 0015): the owner saved the draft of a Flow they write; `revision` counts saves of this draft (1, 2, ...). */
  "flow.draft_saved": z.object({ name: z.string(), yaml: z.string(), revision: z.number().int().positive() }),
  "flow.draft_discarded": z.object({ name: z.string() }),
  /** A draft became an immutable version (1, 2, ...) that new runs use; the draft is gone. */
  "flow.published": z.object({ name: z.string(), version: z.number().int().positive(), yaml: z.string() }),
  /**
   * A paired phone turned on notifications, or changed which ones (opt-in, ADR 0012). The endpoint and keys are the push
   * service's address for this phone: needed to rebuild the projection, useless without the daemon's VAPID private key,
   * which is never in an event.
   */
  "device.push_subscribed": z.object({ device_id: z.string(), endpoint: z.string(), p256dh: z.string(), auth: z.string(), approval: z.boolean(), done: z.boolean(), failed: z.boolean() }),
  /** Notifications off for a phone: it asked, it was revoked, or the push service said the subscription is gone. */
  "device.push_unsubscribed": z.object({ device_id: z.string(), reason: z.enum(["requested", "gone"]) }),
  /** The daemon sent (or failed to send) one push: what kind, to whom; never the content. */
  "notification.sent": z.object({ device_id: z.string(), kind: z.enum(["approval", "done", "failed"]), ok: z.boolean(), status: z.number().int().optional() }),
  /**
   * The owner, at a computer, changed what a paired phone may do beyond the default: use terminals, edit files (ADR 0008).
   * `edit` is absent in events from before file edits existed: those leave it unchanged.
   */
  "device.grants_changed": z.object({ device_id: z.string(), terminal: z.boolean(), edit: z.boolean().optional() }),
  /** A file of a workspace was replaced from a phone's Files screen (M3 #5). The path and sizes, never the content. */
  /** The owner committed a run's work on its own manta/* branch (ADR 0018). Audit only: the sha and counts, not the diff. */
  "workspace.committed": z.object({ workspace_id: z.string(), sha: z.string(), branch: z.string(), files: z.number().int().nonnegative(), message: z.string() }),
  /** A draft pull request was opened for a run's branch (ADR 0018). The address and branch only. */
  "github.pr_opened": z.object({ workspace_id: z.string(), branch: z.string(), url: z.string() }),
  "workspace.file_edited": z.object({ workspace_id: z.string(), path: z.string(), bytes: z.number().int().nonnegative(), previous_bytes: z.number().int().nonnegative() }),
  /** The owner, at a computer, created, moved or deleted a file or folder of a workspace from the editor. Paths only, never content. */
  "workspace.file_created": z.object({ workspace_id: z.string(), path: z.string(), kind: z.enum(["file", "dir"]) }),
  "workspace.file_renamed": z.object({ workspace_id: z.string(), from: z.string(), to: z.string() }),
  "workspace.file_deleted": z.object({ workspace_id: z.string(), path: z.string(), kind: z.enum(["file", "dir"]) }),
  "run.created": z.object({
    /** The run's codename, e.g. "calm-manta"; derived from the id when absent. */
    name: z.string().optional(),
    workspace_id: z.string(),
    prompt: z.string(),
    budget: z.number().nonnegative(),
    adapter: z.string(),
    profile: z.string(),
    allow_commands: z.array(z.string()),
    setup_commands: z.array(z.string()).optional(),
    model: z.string().optional(),
    /** The Flow this run executes (the flow engine arrives in M1 #4). */
    flow_name: z.string().optional(),
    /** The published version of an owner's Flow (Flow Studio, ADR 0015); absent for a built-in Flow. */
    flow_version: z.number().int().positive().optional(),
    /** From `.manta/project.yaml` at the base commit, else the daemon's default. */
    autonomy_level: z.number().int().min(0).max(4).optional(),
    protected_paths: z.array(z.string()).optional(),
    /** Pictures the owner attached (ADR 0020): paths inside the workspace, shown to the agent as data. */
    attachments: z.array(z.string()).optional(),
  }),
  /** Team mode (ADR 0021): one member of a lead's plan ended. `goal` and `summary` are clipped and redacted. */
  "team.member_finished": z.object({ member_id: z.string(), goal: z.string(), status: z.enum(["succeeded", "failed"]), summary: z.string(), cost: z.number().nonnegative() }),
  "run.status_changed": z.object({ from: RunStatus, to: RunStatus, reason: z.string().optional() }),
  "task.created": z.object({
    node_id: z.string(),
    type: z.string(),
    profile: z.string(),
    adapter: z.string(),
    max_attempts: z.number().int().positive(),
    /** 1 for the first pass; loop nodes create one task per iteration. */
    iteration: z.number().int().positive().optional(),
    /** The run state while this task is in progress. */
    stage: RunStatus.optional(),
    /** For action nodes: the operation, e.g. `verification.run`. */
    uses: z.string().optional(),
    /** Inputs resolved when the task was created, rendered as text for the agent's prompt. */
    inputs: z.record(z.string(), z.string()).optional(),
  }),
  "task.status_changed": z.object({
    from: TaskStatus,
    to: TaskStatus,
    attempt: z.number().int().nonnegative(),
    reason: z.string().optional(),
    error: TaskError.optional(),
    /** On `failed → ready` after a rate limit: the task is not dispatched before this time (ISO 8601). */
    not_before: z.string().optional(),
  }),
  "task.progress": z.object({ message: z.string(), tool: z.string().optional() }),
  /** The agent's own handle on its session, so a later attempt can resume it (also after a daemon restart). */
  "task.resume_token": z.object({ adapter: z.string(), token: z.string() }),
  "task.completed": z.object({
    status: z.enum(["succeeded", "failed", "needs_input"]),
    summary: z.string(),
    cost: z.number().nonnegative(),
    duration_ms: z.number().int().nonnegative(),
    error: TaskError.optional(),
    /** What later nodes can read as `nodes.<id>.outputs`. */
    outputs: z.record(z.string(), z.unknown()).optional(),
  }),
  "model.call.completed": UsageRecord,
  /** What the agent's own tool reported about its plan limit (a window such as "5h"), as of this moment. Not a credential, not a bill. */
  "agent.quota": z.object({
    adapter: z.string(),
    window: z.string().max(40),
    utilization: z.number().optional(),
    resets_at: z.string().optional(),
    exhausted: z.boolean().optional(),
  }),
  "approval.requested": z.object({
    approval_id: z.string(),
    action: z.string(),
    resource: z.string(),
    reason: z.string(),
    /** What will happen, shown to whoever decides. */
    summary: z.string(),
    /** Options the approver may pick when approving, the default first. */
    choices: z.array(z.string()).min(1).optional(),
  }),
  "approval.decided": z.object({
    approval_id: z.string(),
    decision: z.enum(["approved", "rejected"]),
    reason: z.string().optional(),
    choice: z.string().optional(),
  }),
  "policy.denied": z.object({ action: z.string(), resource: z.string(), reason: z.string() }),
} as const;

export type EventType = keyof typeof EventPayloads;
export const EventType = z.enum(Object.keys(EventPayloads) as [EventType, ...EventType[]]);
export type EventPayload<T extends EventType> = z.infer<(typeof EventPayloads)[T]>;

/** The event schema version stored with every event; bump only with a migration. */
export const EVENT_SCHEMA_VERSION = 1;

export type MantaEvent<T extends EventType = EventType> = {
  [K in T]: {
    id: string;
    seq: number;
    ts: string;
    type: K;
    run_id: string | null;
    task_id: string | null;
    actor: Actor;
    payload: EventPayload<K>;
    schema_version: typeof EVENT_SCHEMA_VERSION;
  };
}[T];

/** An event before the store assigns `id`, `seq` and `ts`. */
export type NewEvent<T extends EventType = EventType> = {
  [K in T]: {
    type: K;
    run_id: string | null;
    task_id: string | null;
    actor: Actor;
    payload: EventPayload<K>;
  };
}[T];

export function parsePayload<T extends EventType>(type: T, payload: unknown): EventPayload<T> {
  return EventPayloads[type].parse(payload) as EventPayload<T>;
}
