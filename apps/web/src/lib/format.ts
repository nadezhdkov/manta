import type { MantaEvent, RunStatus, Task, TaskStatus } from "../api/types.ts";

/** How a state is shown: a word and a glyph always, a tone for color on top. State is never color alone. */
export type Tone = "active" | "ok" | "attention" | "danger" | "muted";
export type StatusInfo = { label: string; icon: string; tone: Tone };

const RUN: Record<RunStatus, StatusInfo> = {
  created: { label: "Created", icon: "○", tone: "muted" },
  planning: { label: "Planning", icon: "◐", tone: "active" },
  awaiting_approval: { label: "Needs approval", icon: "◆", tone: "attention" },
  executing: { label: "Working", icon: "●", tone: "active" },
  verifying: { label: "Verifying", icon: "◐", tone: "active" },
  reviewing: { label: "Reviewing", icon: "◐", tone: "active" },
  ready_for_pr: { label: "Ready for PR", icon: "✓", tone: "ok" },
  pr_opened: { label: "PR opened", icon: "✓", tone: "ok" },
  done: { label: "Done", icon: "✓", tone: "ok" },
  failed: { label: "Failed", icon: "✕", tone: "danger" },
  cancelled: { label: "Cancelled", icon: "–", tone: "muted" },
  paused: { label: "Paused", icon: "❚❚", tone: "muted" },
  budget_exceeded: { label: "Over budget", icon: "◆", tone: "attention" },
};

const TASK: Record<TaskStatus, StatusInfo> = {
  pending: { label: "Waiting", icon: "○", tone: "muted" },
  ready: { label: "Ready", icon: "○", tone: "muted" },
  waiting_approval: { label: "Needs approval", icon: "◆", tone: "attention" },
  blocked: { label: "Blocked", icon: "◆", tone: "attention" },
  running: { label: "Running", icon: "●", tone: "active" },
  paused: { label: "Paused", icon: "❚❚", tone: "muted" },
  succeeded: { label: "Succeeded", icon: "✓", tone: "ok" },
  failed: { label: "Failed", icon: "✕", tone: "danger" },
  interrupted: { label: "Interrupted", icon: "◐", tone: "attention" },
  cancelled: { label: "Cancelled", icon: "–", tone: "muted" },
};

/**
 * How a task is shown. A verification that ran but found problems has "succeeded" as a task, which would read as good
 * news: it is shown by what its checks said.
 */
export function taskBadge(task: Task): StatusInfo {
  if (task.uses === "verification.run" && task.status === "succeeded" && typeof task.outputs?.passed === "boolean") {
    return task.outputs.passed ? { label: "Checks passed", icon: "✓", tone: "ok" } : { label: "Checks failed", icon: "✕", tone: "danger" };
  }
  return taskStatusInfo(task.status);
}

const UNKNOWN: StatusInfo = { label: "Unknown", icon: "?", tone: "muted" };
export const runStatusInfo = (s: string): StatusInfo => RUN[s as RunStatus] ?? UNKNOWN;
export const taskStatusInfo = (s: string): StatusInfo => TASK[s as TaskStatus] ?? UNKNOWN;

export const TERMINAL_RUN: readonly string[] = ["done", "failed", "cancelled"];
export const isTerminalRun = (s: string): boolean => TERMINAL_RUN.includes(s);

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (Number.isNaN(s)) return "";
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

export const money = (n: number): string => `$${n.toFixed(2)}`;

export function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** One line for an event in a run's log. `nodes` maps task ids to their node names. */
export function describeEvent(e: MantaEvent, nodes: ReadonlyMap<string, string> = new Map()): string {
  const p = e.payload as Record<string, any>;
  const node = e.task_id ? (nodes.get(e.task_id) ?? "task") : "";
  switch (e.type) {
    case "run.created":
      return "Run created";
    case "run.status_changed":
      return `Run ${runStatusInfo(p.to).label.toLowerCase()}${p.reason ? `: ${clip(String(p.reason), 140)}` : ""}`;
    case "task.created":
      return `${p.node_id} created${p.iteration > 1 ? ` (round ${p.iteration})` : ""}`;
    case "task.status_changed":
      return `${node} ${taskStatusInfo(p.to).label.toLowerCase()}${p.reason ? `: ${clip(String(p.reason), 120)}` : ""}${p.error ? `: ${clip(String(p.error.message), 140)}` : ""}`;
    case "task.progress":
      return clip(String(p.message), 160);
    case "task.completed":
      return `${node} finished (${p.status})${p.summary ? `: ${clip(String(p.summary), 140)}` : ""}`;
    case "team.member_finished":
      return `Member ${p.member_id} ${p.status}${p.summary ? `: ${clip(String(p.summary), 120)}` : ""}`;
    case "model.call.completed":
      return `Model call ${p.model}: ${money(Number(p.cost))}`;
    case "approval.requested":
      return `Approval requested: ${clip(String(p.summary), 140)}`;
    case "approval.decided":
      return `Approval ${p.decision}${p.reason ? `: ${clip(String(p.reason), 120)}` : ""}`;
    case "policy.denied":
      return `Denied ${p.action}: ${clip(String(p.reason), 120)}`;
    case "workspace.created":
      return `Workspace ${p.branch ?? p.name} created`;
    default:
      return e.type;
  }
}

export type Round = { iteration: number; tasks: Task[] };
/** Groups a run's tasks into rounds: the fix loop makes one per iteration. */
export function rounds(tasks: readonly Task[]): Round[] {
  const by = new Map<number, Task[]>();
  for (const t of tasks) by.set(t.iteration, [...(by.get(t.iteration) ?? []), t]);
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([iteration, list]) => ({ iteration, tasks: list }));
}

/** The blocking failures a verification task reported, if it is one. */
export function blockingFailures(task: Task): string[] {
  const f = task.outputs?.blocking_failures;
  return Array.isArray(f) ? f.map(String) : [];
}
export function changedFiles(task: Task): string[] {
  const f = task.outputs?.changed_files;
  return Array.isArray(f) ? f.map(String) : [];
}
