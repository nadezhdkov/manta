// Written for Manta (Flow Studio, ADR 0015): a dry run of a Flow with no agents, no workspace and no side effects.
import type { FlowDefinition } from "@manta/contracts";
import { next, resolveParams, type RunContext, type TaskState } from "./flow.ts";

/** What a dry run did, in order. `iteration` counts the rounds of a loop's body (1 for a node outside a loop). */
export type SimStep =
  | { kind: "run"; node: string; type: string; iteration: number; passed: boolean }
  | { kind: "skip"; node: string; reason: string };

export type Simulation = {
  steps: SimStep[];
  /** `done` the Flow finished; `failed` the engine stopped it (a node failed, or a loop ran out of rounds); `stuck` the dry run gave up. */
  result: "done" | "failed" | "stuck";
  reason?: string;
};

export type SimOptions = {
  /** Values for the Flow's params, over their defaults. */
  params?: Record<string, number | string | boolean>;
  /**
   * What each node reports, as `passed`, on each of its runs: `{ verify: [false, false, true] }` fails the checks twice, then passes.
   * A node with no entry always passes; after the list ends its last value repeats. Only these `passed` values are simulated:
   * what an agent writes, or whether a check would really pass, depends on the code and the model.
   */
  outcomes?: Record<string, boolean[]>;
};

/** More steps than any real Flow takes: a guard so a bad Flow cannot spin forever. */
const MAX_STEPS = 200;

/**
 * Runs the engine's own step function (`next`) with every started node finishing at once, so it takes exactly the paths a run
 * would take. A `human` or `approval` node counts as done immediately (what the person does is not simulated).
 */
export function simulateFlow(flow: FlowDefinition, options: SimOptions = {}): Simulation {
  const tasks: TaskState[] = [];
  const skipped: string[] = [];
  const steps: SimStep[] = [];
  const runs = new Map<string, number>();
  const ctx = (): RunContext => ({ params: resolveParams(flow, options.params), project: {}, tasks, skipped });

  for (let i = 0; i < MAX_STEPS; i++) {
    let step;
    try {
      step = next(flow, ctx());
    } catch (err) {
      return { steps, result: "failed", reason: err instanceof Error ? err.message : String(err) };
    }
    if (step.kind === "done") return { steps, result: "done" };
    if (step.kind === "fail") return { steps, result: "failed", reason: step.reason };
    if (step.kind === "wait") return { steps, result: "stuck", reason: "the engine is waiting for a task that never finishes" };
    if (step.kind === "skip") {
      skipped.push(step.nodeId);
      steps.push({ kind: "skip", node: step.nodeId, reason: step.reason });
      continue;
    }
    const { node, iteration } = step.start;
    const count = runs.get(node.id) ?? 0;
    runs.set(node.id, count + 1);
    const list = options.outcomes?.[node.id];
    const passed = list?.length ? (list[Math.min(count, list.length - 1)] as boolean) : true;
    tasks.push({ node_id: node.id, iteration, status: "succeeded", outputs: { passed } });
    steps.push({ kind: "run", node: node.id, type: node.type, iteration, passed });
  }
  return { steps, result: "stuck", reason: `no end after ${MAX_STEPS} steps` };
}
