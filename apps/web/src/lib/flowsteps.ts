import type { FlowDef, FlowNodeDef, Task } from "../api/types.ts";
import { taskBadge, type StatusInfo } from "./format.ts";

export type FlowStep = { id: string; title: string; info: StatusInfo | null; times: number; task: Task | undefined };

export const nodeTitle = (n: FlowNodeDef): string => (n.name ?? n.id).replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The Flow as a list of steps in order: a loop shows its body, with how many times each step ran and its latest task. */
export function flowSteps(flow: FlowDef, tasks: readonly Task[]): FlowStep[] {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const flat: FlowNodeDef[] = [];
  for (const id of flow.edges) {
    const n = byId.get(id);
    if (!n || n.type === "trigger") continue;
    if (n.type === "loop") flat.push(...(n.body ?? []));
    else flat.push(n);
  }
  return flat.map((n) => {
    const mine = tasks.filter((t) => t.node_id === n.id);
    const last = mine.at(-1);
    return { id: n.id, title: nodeTitle(n), info: last ? taskBadge(last) : null, times: mine.length, task: last };
  });
}

/** done / running / pending, for a checklist. */
export function stepState(s: FlowStep): "done" | "running" | "pending" | "problem" {
  if (!s.info) return "pending";
  if (s.info.tone === "ok") return "done";
  if (s.info.tone === "danger" || s.info.tone === "attention") return "problem";
  return s.info.tone === "active" ? "running" : "pending";
}
