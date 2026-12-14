import type { FlowDef, FlowNodeDef, FlowProblem } from "../api/types.ts";

/**
 * The picture of a Flow being edited (Flow Studio, ADR 0015): its chain left to right, a loop as a box around its body.
 * Pure data like `graph.ts`, but with no run: the state of a card is whether the checker has a problem with it.
 */
export const W = 168;
export const H = 64;
const GAP = 44;
const PAD = 14;
const HEAD = 24;
const MARGIN = 16;

export type CCard = {
  id: string;
  x: number;
  y: number;
  type: string;
  title: string;
  sub: string;
  /** Inside a loop's body: it moves with the text order of the body, not along the chain. */
  inLoop: boolean;
  problem: "" | "error" | "warning";
  /** `when` makes it conditional. */
  conditional: boolean;
};
export type CGroup = { id: string; x: number; y: number; w: number; h: number; title: string; sub: string; problem: "" | "error" | "warning" };
export type CArrow = { id: string; from: string; to: string; x1: number; x2: number; y: number };
export type CGraph = { width: number; height: number; cards: CCard[]; groups: CGroup[]; arrows: CArrow[] };

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const humanize = (id: string): string => id.replace(/_/g, " ");
const bare = (expr: string): string => expr.replace(/^\$\{\{\s*|\s*\}\}$/g, "");

function subOf(n: FlowNodeDef): string {
  switch (n.type) {
    case "agent":
      return n.profile ?? "agent";
    case "action":
      return n.uses ?? "action";
    case "human":
      return "you do this step";
    case "approval":
      return "waits for approval";
    default:
      return n.type;
  }
}

/** The chain in order: `edges` entries are `a` or `a -> b -> c`. A name that comes twice (a cycle, which the checker reports) is drawn once. */
export function chainIds(flow: FlowDef): string[] {
  const out: string[] = [];
  for (const id of flow.edges.flatMap((e) => e.split("->").map((s) => s.trim()))) if (id && !out.includes(id)) out.push(id);
  return out;
}

/** The worst problem the checker found on a node, from its `node` field. */
export function problemOf(problems: readonly FlowProblem[], id: string): "" | "error" | "warning" {
  const mine = problems.filter((p) => p.node === id);
  return mine.some((p) => p.severity === "error") ? "error" : mine.length ? "warning" : "";
}

export function buildCanvas(flow: FlowDef, problems: readonly FlowProblem[] = []): CGraph {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const cards: CCard[] = [];
  const groups: CGroup[] = [];
  const arrows: CArrow[] = [];
  const top = MARGIN + HEAD + 6;
  const cy = top + H / 2;
  let x = MARGIN;
  let prev: { id: string; right: number } | undefined;

  const card = (n: FlowNodeDef, at: number, inLoop: boolean): void => {
    cards.push({ id: n.id, x: at, y: top, type: n.type, title: clip(n.name ?? humanize(n.id), 22), sub: clip(subOf(n), 26), inLoop, problem: problemOf(problems, n.id), conditional: !!n.when });
  };
  const link = (from: string, x1: number, to: string, x2: number): void => void arrows.push({ id: `${from}>${to}`, from, to, x1, x2, y: cy });

  for (const id of chainIds(flow)) {
    const n = byId.get(id);
    if (!n) continue;
    if (n.type === "loop" && n.body?.length) {
      const inner = n.body.length * W + (n.body.length - 1) * GAP;
      const w = inner + 2 * PAD;
      groups.push({
        id: n.id,
        x,
        y: top - HEAD - 4,
        w,
        h: H + HEAD + 4 + PAD,
        title: clip(n.name ?? humanize(n.id), 26),
        sub: n.until ? `repeats until ${clip(bare(n.until), 40)}` : "repeats",
        problem: problemOf(problems, n.id),
      });
      let cx = x + PAD;
      let last: { id: string; right: number } | undefined;
      for (const b of n.body) {
        card(b, cx, true);
        if (last) link(last.id, last.right, b.id, cx);
        last = { id: b.id, right: cx + W };
        cx += W + GAP;
      }
      if (prev) link(prev.id, prev.right, n.body[0]!.id, x + PAD);
      prev = { id: n.body.at(-1)!.id, right: cx - GAP };
      x += w + GAP;
    } else {
      card(n, x, false);
      if (prev) link(prev.id, prev.right, n.id, x);
      prev = { id: n.id, right: x + W };
      x += W + GAP;
    }
  }
  return { width: Math.max(x - GAP + MARGIN, 2 * MARGIN), height: top + H + PAD + MARGIN, cards, groups, arrows };
}
