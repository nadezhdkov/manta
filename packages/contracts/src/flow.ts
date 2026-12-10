// Ported and trimmed from Navarch (packages/contracts/src/flow.ts and `FlowProblem` in studio.ts, MIT, same owner).
// Only the node types Manta runs today: `trigger`, `agent`, `action`, `approval` and `loop`. Navarch's `team`, `compete`,
// `subflow`, `parallel` and `github` nodes are not here yet; a Flow that names one is refused with a clear message.
import { z } from "zod";

/**
 * Flow definition: versioned YAML, the source of truth for what a run does. A running instance is a graph of tasks the
 * orchestrator creates as nodes become due. Flows are linear (an `edges` chain); repeat steps with a `loop` node.
 */

const NodeId = z.string().regex(/^[a-z][a-z0-9_]*$/, "node ids are lowercase letters, digits and _");
/** A `${{ … }}` expression (see packages/flow-engine), or a plain value. */
const Expr = z.string().min(1);
const Inputs = z.record(z.string().regex(/^[a-z][a-z0-9_]*$/, "input names are lowercase letters, digits and _"), Expr);

const base = {
  id: NodeId,
  name: z.string().optional(),
  /** Runs the node only when this expression is true; otherwise it is skipped. */
  when: Expr.optional(),
};

export const TriggerNode = z.strictObject({
  ...base,
  type: z.literal("trigger"),
  /** Event names that start the flow. */
  on: z.array(z.string()).optional(),
  filter: z.record(z.string(), z.string()).optional(),
});

export const AgentNode = z.strictObject({
  ...base,
  type: z.literal("agent"),
  /** An agent profile: triager, planner, implementer, reviewer. */
  profile: z.string().min(1),
  /** Adapter for this node; defaults to the run's adapter. */
  adapter: z.string().optional(),
  /** Named inputs added to the agent's prompt as delimited data blocks. */
  inputs: Inputs.optional(),
});

export const ActionNode = z.strictObject({
  ...base,
  type: z.literal("action"),
  /** The deterministic operation, e.g. `verification.run`. */
  uses: z.string().min(1),
  with: z.record(z.string(), z.unknown()).optional(),
});

export const ApprovalNode = z.strictObject({
  ...base,
  type: z.literal("approval"),
  /** Outputs shown to whoever approves, e.g. `nodes.plan.outputs`. */
  show: z.array(z.string()).optional(),
});

/**
 * A step the human does in the workspace (M4, ADR 0014): the run pauses, the workspace is handed to the owner with these
 * instructions, and the Flow goes on when the owner hands it back. The owner may edit, run, review: nothing runs meanwhile.
 */
export const HumanNode = z.strictObject({
  ...base,
  type: z.literal("human"),
  /** What the owner is asked to do. Plain text, shown as is (never run or interpreted). */
  instructions: z.string().max(2000).optional(),
});

/** A node that can run inside a loop body. */
export const BodyNode = z.discriminatedUnion("type", [AgentNode, ActionNode]);
export type BodyNode = z.infer<typeof BodyNode>;

export const LoopNode = z.strictObject({
  ...base,
  type: z.literal("loop"),
  /** A number or an expression such as `${{ params.max_fix_iterations }}`. */
  max_iterations: z.union([z.number().int().positive(), Expr]),
  /** Evaluated after each iteration; the loop ends when it is true. */
  until: Expr,
  body: z.array(BodyNode).min(1),
});

export const FlowNode = z.discriminatedUnion("type", [TriggerNode, AgentNode, ActionNode, ApprovalNode, HumanNode, LoopNode]);
export type FlowNode = z.infer<typeof FlowNode>;

export const FlowParam = z.strictObject({
  type: z.enum(["int", "money", "string", "bool"]),
  default: z.union([z.number(), z.string(), z.boolean()]),
});

export const FlowDefinition = z.strictObject({
  apiVersion: z.literal("manta/v1"),
  kind: z.literal("Flow"),
  metadata: z.strictObject({
    name: z.string().regex(/^[a-z][a-z0-9-]*$/, "flow names are lowercase letters, digits and -"),
    description: z.string().optional(),
  }),
  params: z.record(z.string(), FlowParam).default({}),
  nodes: z.array(FlowNode).min(1),
  /** One chain, `a -> b -> c`, naming every top-level node once. */
  edges: z.array(z.string()).min(1),
});
export type FlowDefinition = z.infer<typeof FlowDefinition>;

/** Node types Navarch has that Manta does not run yet, and the ones its spec names but nobody runs. */
export const UNSUPPORTED_NODE_TYPES = ["github", "team", "compete", "subflow", "parallel", "switch", "fan-out", "judge", "llm", "join"] as const;

/** A problem found while checking a Flow; errors block loading it, warnings do not. */
export const FlowProblem = z.object({
  severity: z.enum(["error", "warning"]),
  message: z.string(),
  /** The node it concerns, when there is one. */
  node: z.string().optional(),
  /** The YAML path, e.g. `["nodes", 2, "profile"]`. */
  path: z.array(z.union([z.string(), z.number()])).optional(),
  /** 1-based line in the YAML text. */
  line: z.number().int().positive().optional(),
});
export type FlowProblem = z.infer<typeof FlowProblem>;
