// Ported and trimmed from Navarch (packages/flow-engine/src/flow.ts, MIT, same owner): `trigger`, `agent`, `action`,
// `approval` and `loop` nodes only. No team, compete, subflow or parallel nodes, no plan revision, and no GitHub step
// (so `done` does not say whether a PR was opened).
import { type BodyNode, type FlowDefinition, type FlowNode, type RunStatus } from "@manta/contracts";
import { checkFlow } from "./check.ts";
import { evaluate, isExpression, parseExpr, truthy, type Scope } from "./expr.ts";

export class FlowError extends Error {}

/** Parses and validates a Flow YAML document; throws the first error. */
export function parseFlow(text: string, source = "flow"): FlowDefinition {
  const { flow, problems } = checkFlow(text);
  const first = problems.find((p) => p.severity === "error");
  if (first || !flow) throw new FlowError(`${source}: ${first?.message ?? "invalid flow"}`);
  return flow;
}

/** Top-level nodes in execution order (the `edges` chain). */
export function chain(flow: FlowDefinition): FlowNode[] {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const ids = flow.edges.flatMap((e) => e.split("->").map((s) => s.trim()));
  const ordered: string[] = [];
  for (const id of ids) if (ordered.at(-1) !== id) ordered.push(id);
  return ordered.map((id) => byId.get(id)!);
}

/** Default param values, overridden by the caller's. */
export function resolveParams(flow: FlowDefinition, given: Record<string, number | string | boolean> = {}): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  for (const [name, p] of Object.entries(flow.params)) out[name] = given[name] ?? p.default;
  return out;
}

// --- execution ---

/** What the engine needs to know about one task of the run. */
export type TaskState = {
  node_id: string;
  iteration: number;
  status: "pending" | "ready" | "waiting_approval" | "blocked" | "running" | "paused" | "succeeded" | "failed" | "interrupted" | "cancelled";
  outputs: Record<string, unknown> | null;
};

export type RunContext = {
  params: Record<string, number | string | boolean>;
  project: Record<string, unknown>;
  tasks: TaskState[];
  /** Nodes already recorded as skipped. */
  skipped: string[];
};

export type NodeToStart = {
  node: FlowNode | BodyNode;
  iteration: number;
  /** The run state while it runs. */
  stage: RunStatus;
  /** Raw input values, rendered by the caller. */
  inputs: Record<string, unknown>;
  /** Text shown to an approver (approval nodes). */
  show: { path: string; value: unknown }[];
};

export type Step =
  | { kind: "start"; start: NodeToStart }
  | { kind: "skip"; nodeId: string; reason: string }
  | { kind: "wait" }
  | { kind: "done" }
  | { kind: "fail"; reason: string };

const ACTIVE = new Set(["pending", "ready", "waiting_approval", "blocked", "running", "paused", "interrupted"]);

const whenFalse = (nodeId: string, when: string): Step => ({ kind: "skip", nodeId, reason: `when ${when.replace(/^\$\{\{\s*|\s*\}\}$/g, "")} is false` });

/**
 * The next step of a run: start a node, skip one whose `when` is false, wait for a task in progress, finish, or fail.
 * Pure: the orchestrator records whatever it returns as events and calls again, so a restart resumes from the event log.
 */
export function next(flow: FlowDefinition, ctx: RunContext): Step {
  const scope = scopeOf(ctx);
  const nodes = chain(flow);
  for (const node of nodes) {
    if (node.type === "trigger" || ctx.skipped.includes(node.id)) continue;
    if (node.type === "loop") {
      const step = loopStep(node, ctx, scope);
      if (step) return step;
      continue;
    }
    const latest = latestTask(ctx, node.id);
    if (!latest) {
      if (node.when && !truthy(evaluate(parseExpr(node.when), scope))) return whenFalse(node.id, node.when);
      return { kind: "start", start: toStart(node, 1, scope) };
    }
    if (ACTIVE.has(latest.status)) return { kind: "wait" };
    if (latest.status !== "succeeded") return { kind: "fail", reason: `node ${node.id} ${latest.status}` };
    if (latest.outputs?.passed === false) return { kind: "fail", reason: `node ${node.id} reported a failed result` };
  }
  return nodes.length ? { kind: "done" } : { kind: "fail", reason: "empty flow" };
}

/**
 * Step progress of a run: Flow nodes the engine has passed, in chain order, over all nodes but the trigger. A loop
 * counts its body nodes, and only those finished in its current iteration, so a fix iteration counts once.
 */
export function progress(flow: FlowDefinition, ctx: RunContext): { done: number; total: number } {
  const steps = chain(flow).filter((n) => n.type !== "trigger");
  const width = (n: FlowNode) => (n.type === "loop" ? n.body.length : 1);
  const total = steps.reduce((sum, n) => sum + width(n), 0);
  const scope = scopeOf(ctx);
  let done = 0;
  for (const node of steps) {
    if (ctx.skipped.includes(node.id)) {
      done += width(node);
      continue;
    }
    if (node.type === "loop") {
      const iterations = ctx.tasks.filter((t) => node.body.some((b) => b.id === t.node_id)).map((t) => t.iteration);
      if (!iterations.length) break;
      if (safely(() => loopStep(node, ctx, scope)) === undefined) {
        done += width(node);
        continue;
      }
      const current = Math.max(...iterations);
      done += node.body.filter((b) => ctx.tasks.some((t) => t.node_id === b.id && t.iteration === current && t.status === "succeeded" && t.outputs?.passed !== false)).length;
      break;
    }
    const latest = latestTask(ctx, node.id);
    if (latest?.status !== "succeeded" || latest.outputs?.passed === false) break;
    done++;
  }
  return { done, total };
}

/** A step, or a placeholder when an expression cannot be evaluated from what the caller knows. */
function safely(step: () => Step | undefined): Step | undefined {
  try {
    return step();
  } catch {
    return { kind: "wait" };
  }
}

function loopStep(node: Extract<FlowNode, { type: "loop" }>, ctx: RunContext, scope: Scope): Step | undefined {
  const iterations = ctx.tasks.filter((t) => node.body.some((b) => b.id === t.node_id)).map((t) => t.iteration);
  const current = iterations.length ? Math.max(...iterations) : 0;
  if (current === 0) {
    if (node.when && !truthy(evaluate(parseExpr(node.when), scope))) return whenFalse(node.id, node.when);
    return { kind: "start", start: toStart(node.body[0]!, 1, scope) };
  }
  for (const body of node.body) {
    const t = ctx.tasks.find((x) => x.node_id === body.id && x.iteration === current);
    if (!t) return { kind: "start", start: toStart(body, current, scope) };
    if (ACTIVE.has(t.status)) return { kind: "wait" };
    if (t.status !== "succeeded") return { kind: "fail", reason: `node ${body.id} ${t.status} in iteration ${current}` };
  }
  if (truthy(evaluate(parseExpr(node.until), scope))) return undefined;
  const max = typeof node.max_iterations === "number" ? node.max_iterations : Number(evaluate(parseExpr(node.max_iterations), scope));
  if (!Number.isFinite(max) || current >= max) {
    return { kind: "fail", reason: `${node.id} stopped after ${current} iteration(s): ${node.until.replace(/^\$\{\{\s*|\s*\}\}$/g, "")} is still false` };
  }
  return { kind: "start", start: toStart(node.body[0]!, current + 1, scope) };
}

function latestTask(ctx: RunContext, nodeId: string): TaskState | undefined {
  return ctx.tasks.filter((t) => t.node_id === nodeId).sort((a, b) => a.iteration - b.iteration).at(-1);
}

/** `nodes.<id>.outputs` is the latest finished task of each node. */
function scopeOf(ctx: RunContext): Scope {
  const nodes: Record<string, { outputs: Record<string, unknown>; status: string; iteration: number }> = {};
  for (const t of [...ctx.tasks].sort((a, b) => a.iteration - b.iteration)) {
    if (t.status === "succeeded" || !nodes[t.node_id]) nodes[t.node_id] = { outputs: t.outputs ?? {}, status: t.status, iteration: t.iteration };
  }
  return { nodes, params: ctx.params, project: ctx.project };
}

function toStart(node: FlowNode | BodyNode, iteration: number, scope: Scope): NodeToStart {
  const inputs: Record<string, unknown> = {};
  if (node.type === "agent") {
    for (const [name, value] of Object.entries(node.inputs ?? {})) inputs[name] = isExpression(value) ? evaluate(parseExpr(value), scope) : value;
  }
  const show = node.type === "approval" ? (node.show ?? []).map((path) => ({ path, value: evaluate(parseExpr(`\${{ ${path} }}`), scope) })) : [];
  return { node, iteration, stage: stageOf(node), inputs, show };
}

/** The run state a node puts the run in. */
export function stageOf(node: FlowNode | BodyNode): RunStatus {
  switch (node.type) {
    case "approval":
      return "awaiting_approval";
    case "action":
      return node.uses === "verification.run" ? "verifying" : "executing";
    case "agent":
      return ["triager", "planner", "explorer"].includes(node.profile) ? "planning" : node.profile === "reviewer" ? "reviewing" : "executing";
    default:
      return "executing";
  }
}
