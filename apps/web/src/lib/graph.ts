import type { FlowDef, FlowNodeDef, Run, Task } from "../api/types.ts";
import { changedFiles, runStatusInfo, taskBadge, type StatusInfo } from "./format.ts";

/**
 * The picture of a run: the Flow's nodes laid out left to right with the state of each, taken from the tasks that ran.
 * Pure data (no DOM): the component draws it, the tests read it. Flows are one chain (ADR 0002); a `loop` node is a group
 * whose body repeats, with an arc back for the next round.
 */

export const CARD_W = 196;
export const CARD_H = 92;
const GAP = 64;
const HUB_R = 34;
const PAD = 24;
const HEAD = 30;
const ARC = 52;
const MARGIN = 16;
/** Room right of the result circle's centre for its two lines of text. */
const END_LABEL = 84;

export type EdgeState = "idle" | "done" | "active";
export type Glyph = "agent" | "action" | "approval";
export type GCard = {
  id: string;
  x: number;
  y: number;
  title: string;
  sub: string;
  glyph: Glyph;
  status: StatusInfo;
  /** How many times it ran (rounds of its loop); shown when more than one. */
  runs: number;
  /** What a running agent is doing now. */
  activity: string;
};
export type GRound = { id: string; x: number; y: number; w: number; h: number; title: string; round: string; until: string };
export type GEdge = { id: string; d: string; head: string; state: EdgeState; loop: boolean };
export type GEnd = { cx: number; cy: number; r: number; status: StatusInfo; sub: string };
export type Graph = {
  width: number;
  height: number;
  hub: { cx: number; cy: number; r: number; label: string };
  cards: GCard[];
  groups: GRound[];
  edges: GEdge[];
  end: GEnd;
};
export type RunStats = { rounds: number; files: number; checks: "passed" | "failed" | "not run"; cost: number };

const WAITING: StatusInfo = { label: "Waiting", icon: "○", tone: "muted" };

const latest = (tasks: Task[], id: string): Task | undefined => tasks.filter((t) => t.node_id === id).sort((a, b) => a.iteration - b.iteration || a.attempt - b.attempt).at(-1);
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const humanize = (id: string): string => id.replace(/_/g, " ");
const glyphOf = (n: FlowNodeDef): Glyph => (n.type === "agent" ? "agent" : n.type === "approval" ? "approval" : "action");

/** `${{ nodes.verify.outputs.passed }}` as `nodes.verify.outputs.passed`. */
const bare = (expr: string): string => expr.replace(/^\$\{\{\s*|\s*\}\}$/g, "");

/** How many rounds a loop may run: a number, or `params.<name>`'s default; "?" when it cannot be told. */
function maxRounds(flow: FlowDef, n: FlowNodeDef): string {
  if (typeof n.max_iterations === "number") return String(n.max_iterations);
  const name = /params\.([a-z][a-z0-9_]*)/.exec(String(n.max_iterations ?? ""))?.[1];
  const value = name ? flow.params[name]?.default : undefined;
  return typeof value === "number" ? String(value) : "?";
}

export function runStats(run: Run, tasks: Task[]): RunStats {
  const agents = tasks.filter((t) => t.type === "agent");
  const lastAgent = agents.sort((a, b) => a.iteration - b.iteration).at(-1);
  const verify = tasks.filter((t) => t.uses === "verification.run").sort((a, b) => a.iteration - b.iteration).at(-1);
  const passed = verify?.outputs?.passed;
  return {
    rounds: Math.max(0, ...agents.map((t) => t.iteration)),
    files: lastAgent ? changedFiles(lastAgent).length : 0,
    checks: typeof passed === "boolean" ? (passed ? "passed" : "failed") : "not run",
    cost: run.cost_total,
  };
}

export function buildGraph(flow: FlowDef, run: Run, tasks: Task[]): Graph {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const chain = flow.edges.flatMap((id) => (byId.get(id) && byId.get(id)!.type !== "trigger" ? [byId.get(id)!] : []));
  const cy = MARGIN + HEAD + 8 + CARD_H / 2;
  const cards: GCard[] = [];
  const groups: GRound[] = [];
  const edges: GEdge[] = [];
  const stats = runStats(run, tasks);

  // Where each edge starts and ends: a chain of "ports" (right side of one, left side of the next).
  type Port = { id: string; left: number; right: number; status: StatusInfo };
  const ports: Port[] = [];
  const runStatus = runStatusInfo(run.status);
  let x = MARGIN;
  const hub = { cx: x + HUB_R, cy, r: HUB_R, label: run.name };
  ports.push({ id: "hub", left: x, right: x + 2 * HUB_R, status: { label: runStatus.label, icon: runStatus.icon, tone: "ok" } });
  x += 2 * HUB_R + GAP;

  const addCard = (n: FlowNodeDef, at: number): Port => {
    const t = latest(tasks, n.id);
    const status = t ? taskBadge(t) : WAITING;
    cards.push({
      id: n.id,
      x: at,
      y: cy - CARD_H / 2,
      title: clip(n.name ?? humanize(n.id), 22),
      sub: clip(n.type === "agent" ? (n.profile ?? "agent") : n.type === "action" ? (n.uses ?? "action") : n.type, 26),
      glyph: glyphOf(n),
      status,
      runs: tasks.filter((x2) => x2.node_id === n.id).length,
      activity: t?.status === "running" && t.last_activity ? clip(t.last_activity, 30) : "",
    });
    return { id: n.id, left: at, right: at + CARD_W, status };
  };

  const loops: Array<{ first: Port; last: Port; round: number; node: FlowNodeDef }> = [];
  for (const n of chain) {
    if (n.type === "loop" && n.body?.length) {
      const body = n.body;
      const innerW = body.length * CARD_W + (body.length - 1) * GAP;
      const gw = innerW + 2 * PAD;
      const current = Math.max(0, ...tasks.filter((t) => body.some((b) => b.id === t.node_id)).map((t) => t.iteration));
      groups.push({ id: n.id, x, y: cy - CARD_H / 2 - HEAD - 8, w: gw, h: HEAD + 8 + CARD_H + ARC, title: clip(n.name ?? humanize(n.id), 28), round: current ? `round ${current} of ${maxRounds(flow, n)}` : `up to ${maxRounds(flow, n)} rounds`, until: clip(bare(n.until ?? ""), 44) });
      let cx = x + PAD;
      const inner = body.map((b) => {
        const p = addCard(b, cx);
        cx += CARD_W + GAP;
        return p;
      });
      ports.push(...inner);
      loops.push({ first: inner[0]!, last: inner.at(-1)!, round: current, node: n });
      x += gw + GAP;
    } else {
      ports.push(addCard(n, x));
      x += CARD_W + GAP;
    }
  }

  const endStatus: StatusInfo =
    run.status === "done" || run.status === "pr_opened" || run.status === "ready_for_pr" ? { label: "Done", icon: "✓", tone: "ok" }
    : run.status === "failed" ? { label: "Failed", icon: "✕", tone: "danger" }
    : run.status === "cancelled" ? { label: "Cancelled", icon: "–", tone: "muted" }
    : run.status === "budget_exceeded" ? { label: "Over budget", icon: "◆", tone: "attention" }
    : WAITING;
  const end: GEnd = { cx: x + HUB_R, cy, r: HUB_R, status: endStatus, sub: tasks.length ? `${stats.files} file${stats.files === 1 ? "" : "s"} · checks ${stats.checks}` : "" };
  ports.push({ id: "end", left: x, right: x + 2 * HUB_R, status: endStatus });

  // Chain edges. One is "done" once the node it leaves has succeeded, "active" while the one it enters is working.
  const arrow = (x1: number, x2: number): { d: string; head: string } => ({ d: `M${x1} ${cy}H${x2 - 2}`, head: `M${x2 - 9} ${cy - 5}L${x2} ${cy}L${x2 - 9} ${cy + 5}` });
  for (let i = 0; i + 1 < ports.length; i++) {
    const a = ports[i]!;
    const b = ports[i + 1]!;
    const sourceDone = a.id === "hub" || a.status.icon === "✓";
    const targetBusy = b.id !== "end" && (b.status.tone === "active" || b.status.label === "Ready");
    const targetReached = b.id === "end" ? endStatus.tone === "ok" : b.status.label !== "Waiting";
    const state: EdgeState = sourceDone && targetBusy ? "active" : sourceDone && targetReached ? "done" : "idle";
    edges.push({ id: `${a.id}->${b.id}`, ...arrow(a.right, b.left), state, loop: false });
  }

  // The way back for the next round, under the loop body.
  for (const l of loops) {
    const x1 = l.last.left + CARD_W / 2;
    const x2 = l.first.left + CARD_W / 2;
    const y0 = cy + CARD_H / 2;
    const same = Math.abs(x1 - x2) < 1;
    const d = same ? `M${x1 + 24} ${y0}C${x1 + 70} ${y0 + 44} ${x1 - 70} ${y0 + 44} ${x1 - 24} ${y0 + 2}` : `M${x1} ${y0}C${x1} ${y0 + 46} ${x2} ${y0 + 46} ${x2} ${y0 + 4}`;
    const firstBusy = l.round > 1 && l.first.status.tone === "active";
    edges.push({ id: `${l.node.id}:again`, d, head: `M${(same ? x1 - 24 : x2) - 5} ${y0 + 11}L${same ? x1 - 24 : x2} ${y0 + 2}L${(same ? x1 - 24 : x2) + 5} ${y0 + 11}`, state: firstBusy ? "active" : l.round > 1 ? "done" : "idle", loop: true });
  }

  const hasLoop = loops.length > 0;
  return {
    width: x + HUB_R + END_LABEL + MARGIN,
    height: cy + CARD_H / 2 + (hasLoop ? ARC : 24) + MARGIN + 20,
    hub,
    cards,
    groups,
    edges,
    end,
  };
}
