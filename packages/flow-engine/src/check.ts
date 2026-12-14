// Ported and trimmed from Navarch (packages/flow-engine/src/check.ts, MIT, same owner): only the node types Manta runs
// (no `github`, `team`, `compete`, `subflow` or `parallel`); no catalog of subflows or Studio drafts.
import { FlowDefinition, UNSUPPORTED_NODE_TYPES, type BodyNode, type FlowNode, type FlowProblem } from "@manta/contracts";
import { isNode, LineCounter, parseDocument, type Document } from "yaml";
import { exprPaths, isExpression, parseExpr } from "./expr.ts";

/** Operations an `action` node may name; the daemon registers an executor for each. */
export const KNOWN_USES: readonly string[] = ["verification.run", "github.pr.create", "team.delegate"];

/** What a Flow may name, from the daemon; a check is skipped when its list is not given. */
export type FlowCatalog = {
  profiles?: readonly string[];
  adapters?: readonly string[];
};

export type FlowCheck = {
  flow: FlowDefinition | null;
  problems: FlowProblem[];
  /** The Flow as written when it has the right shape, even if it has problems a run could not live with (an unknown action, a missing node): enough to draw it. */
  readable?: FlowDefinition;
};

type Path = (string | number)[];

/** Fields that hold a count, so a param they read must be an `int`. */
const COUNT_FIELDS = ["max_iterations"];

/**
 * Every problem of a Flow YAML document, each with its node, path and line when known. Errors block loading;
 * `flow` is the parsed Flow only when there are none.
 */
export function checkFlow(text: string, catalog: FlowCatalog = {}): FlowCheck {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false });
  const problems: FlowProblem[] = [];
  const lineOf = (path: Path) => lineAt(doc, lines, path);
  if (doc.errors.length) {
    for (const err of doc.errors) {
      problems.push({ severity: "error", message: `invalid YAML: ${err.message.split("\n")[0]}`, line: lines.linePos(err.pos[0]).line });
    }
    return { flow: null, problems };
  }
  const raw = doc.toJS() as unknown;
  const unsupported = unsupportedNodeType(raw);
  if (unsupported) {
    const message =
      unsupported.type === "join"
        ? `node type "join" does not exist on its own`
        : `node type "${unsupported.type}" is not supported yet`;
    problems.push({ severity: "error", message, path: unsupported.path, line: lineOf(unsupported.path) });
    return { flow: null, problems };
  }
  const parsed = FlowDefinition.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.filter((p): p is string | number => typeof p !== "symbol");
      problems.push({ severity: "error", message: `${path.join(".") || "flow"}: ${issue.message}`, path, line: lineOf(path), ...nodeAt(raw, path) });
    }
    return { flow: null, problems };
  }
  const flow = parsed.data;
  checkStructure(flow, catalog, (severity, message, at = {}) => {
    const path = at.path ?? (at.node ? nodePath(flow, at.node) : undefined);
    problems.push({ severity, message, ...(at.node ? { node: at.node } : {}), ...(path ? { path, line: lineOf(path) } : {}) });
  });
  return { flow: problems.some((p) => p.severity === "error") ? null : flow, problems, readable: flow };
}

type Report = (severity: FlowProblem["severity"], message: string, at?: { node?: string; path?: Path }) => void;

function checkStructure(flow: FlowDefinition, catalog: FlowCatalog, report: Report): void {
  const error = (message: string, at?: { node?: string; path?: Path }) => report("error", message, at);
  const all = flow.nodes.flatMap((n): (FlowNode | BodyNode)[] => [n, ...innerNodes(n)]);
  const ids = new Set<string>();
  for (const n of all) {
    if (ids.has(n.id)) error(`duplicate node id "${n.id}"`, { path: nodePath(flow, n.id, true) });
    ids.add(n.id);
  }

  // One linear chain naming every top-level node once.
  const seen: string[] = [];
  flow.edges.forEach((edge, i) => {
    const order = edge.split("->").map((s) => s.trim());
    if (order.some((id) => !id)) return error("edges must look like `a -> b -> c`", { path: ["edges", i] });
    for (const id of order) {
      if (!flow.nodes.some((n) => n.id === id)) {
        error(`edge names unknown top-level node "${id}"`, { path: ["edges", i] });
        continue;
      }
      if (seen.at(-1) === id) continue;
      if (seen.includes(id)) {
        error(`node "${id}" appears twice in edges: a cycle; repeat steps with a loop node`, { path: ["edges", i] });
        continue;
      }
      seen.push(id);
    }
  });
  for (const n of flow.nodes) if (!seen.includes(n.id)) error(`node "${n.id}" is not in edges`, { node: n.id });
  const triggers = flow.nodes.filter((n) => n.type === "trigger");
  if (triggers.length > 1 || (triggers.length === 1 && seen[0] !== triggers[0]!.id)) error("a flow has at most one trigger, and it comes first", { node: triggers.at(-1)!.id });

  // What each node may read: the nodes before it in the chain, and its own loop's body.
  const before = new Map<string, Set<string>>();
  const done = new Set<string>();
  for (const id of seen) {
    const node = flow.nodes.find((n) => n.id === id)!;
    const body = node.type === "loop" ? node.body.map((b) => b.id) : [];
    const visible = new Set([...done, ...body]);
    before.set(id, visible);
    for (const b of body) before.set(b, visible);
    done.add(id);
    for (const b of innerNodes(node)) done.add(b.id);
  }

  for (const n of all) {
    const at = (...field: Path) => ({ node: n.id, path: [...nodePath(flow, n.id), ...field] });
    if (n.type === "action" && !KNOWN_USES.includes(n.uses)) {
      error(`node "${n.id}": unknown action "${n.uses}" (known: ${KNOWN_USES.join(", ")})`, at("uses"));
    }
    if (n.type === "agent" && n.adapter && catalog.adapters && !catalog.adapters.includes(n.adapter)) {
      error(`node "${n.id}": unknown adapter "${n.adapter}" (known: ${catalog.adapters.join(", ")})`, at("adapter"));
    }
    if (n.type === "agent" && catalog.profiles && !catalog.profiles.includes(n.profile)) {
      error(`node "${n.id}": unknown agent profile "${n.profile}" (known: ${catalog.profiles.join(", ")})`, at("profile"));
    }

    for (const [text, field] of expressionsOf(n)) {
      let expr;
      try {
        expr = parseExpr(text);
      } catch (err) {
        error(`node "${n.id}": ${(err as Error).message}`, at(...field));
        continue;
      }
      for (const path of exprPaths(expr)) {
        const [root, name] = path;
        if (root === "nodes") {
          if (!ids.has(name ?? "")) error(`node "${n.id}" refers to unknown node "${name}"`, at(...field));
          else if (name === n.id && !before.get(n.id)?.has(n.id)) error(`node "${n.id}" reads its own outputs before it runs`, at(...field));
          else if (before.has(n.id) && !before.get(n.id)!.has(name!) && name !== n.id) error(`node "${n.id}" reads "${name}", which runs later`, at(...field));
        }
        if (root === "params") {
          const param = flow.params[name!];
          if (!param) error(`node "${n.id}" refers to unknown param "${name}"`, at(...field));
          else if (COUNT_FIELDS.includes(String(field[0])) && !expr.op && param.type !== "int") {
            error(`node "${n.id}": param "${name}" is a ${param.type}, and ${field[0]} needs an int`, at(...field));
          }
        }
      }
    }
  }

  // Warnings: never block loading.
  if (!all.some((n) => n.type === "agent")) report("warning", "the flow has no agent node, so nothing would do the work");
}

/** Every expression of a node, with the field it is in. */
function expressionsOf(n: FlowNode | BodyNode): [string, Path][] {
  const out: [string, Path][] = [];
  if (n.when) out.push([n.when, ["when"]]);
  if (n.type === "agent") for (const [k, v] of Object.entries(n.inputs ?? {})) if (isExpression(v)) out.push([v, ["inputs", k]]);
  if (n.type === "loop") {
    out.push([n.until, ["until"]]);
    if (typeof n.max_iterations === "string") out.push([n.max_iterations, ["max_iterations"]]);
  }
  if (n.type === "approval") (n.show ?? []).forEach((p, i) => out.push([`\${{ ${p} }}`, ["show", i]]));
  return out;
}

/** The first node (top level or in a loop body) whose type Manta does not run. */
function unsupportedNodeType(raw: unknown): { type: string; path: Path } | undefined {
  const nodes = (raw as { nodes?: unknown })?.nodes;
  if (!Array.isArray(nodes)) return undefined;
  const unsupported = (n: unknown) => (UNSUPPORTED_NODE_TYPES as readonly string[]).includes((n as { type?: string })?.type ?? "");
  for (const [i, n] of nodes.entries()) {
    if (unsupported(n)) return { type: n.type, path: ["nodes", i] };
    for (const [j, b] of (Array.isArray(n?.body) ? n.body : []).entries()) if (unsupported(b)) return { type: b.type, path: ["nodes", i, "body", j] };
  }
  return undefined;
}

/** A node's loop body. */
export function innerNodes(n: FlowNode): BodyNode[] {
  return n.type === "loop" ? n.body : [];
}

/** The YAML path of a node, top-level or in a loop body; the last one with the id when `last`. */
function nodePath(flow: FlowDefinition, id: string, last = false): Path {
  const found: Path[] = [];
  flow.nodes.forEach((n, i) => {
    if (n.id === id) found.push(["nodes", i]);
    if (n.type === "loop") n.body.forEach((b, j) => b.id === id && found.push(["nodes", i, "body", j]));
  });
  return (last ? found.at(-1) : found[0]) ?? [];
}

/** The node a schema issue is in, from the raw document. */
function nodeAt(raw: unknown, path: Path): { node?: string } {
  if (path[0] !== "nodes" || typeof path[1] !== "number") return {};
  let n = (raw as { nodes: unknown[] }).nodes[path[1]] as { id?: unknown; body?: unknown[] } | undefined;
  if (path[2] === "body" && typeof path[3] === "number") n = n?.body?.[path[3]] as typeof n;
  return typeof n?.id === "string" ? { node: n.id } : {};
}

/** The line of the deepest part of `path` the document has. */
function lineAt(doc: Document, lines: LineCounter, path: Path): number | undefined {
  for (let p = path; ; p = p.slice(0, -1)) {
    const node = p.length ? doc.getIn(p, true) : doc.contents;
    if (isNode(node) && node.range) return lines.linePos(node.range[0]).line;
    if (!p.length) return undefined;
  }
}
