/** Limits of team mode (ADR 0021). */
export const MAX_MEMBERS_PER_TURN = 6;
export const MAX_MEMBERS_PER_RUN = 12;
const MAX_GOAL = 2000;

export type TeamMember = { id: string; goal: string; depends_on: string[] };
export type TeamPlan = { done: boolean; summary: string; members: TeamMember[] };
export type Parsed = { ok: true; plan: TeamPlan } | { ok: false; error: string };

/** The last ```manta-plan block of the lead's answer, read as data: shape, limits, known dependencies, no cycles. Members come back in an order that respects `depends_on`. */
export function parseTeamPlan(answer: string): Parsed {
  const blocks = [...answer.matchAll(/```manta-plan[ \t]*\r?\n([\s\S]*?)```/g)];
  const raw = blocks.at(-1)?.[1];
  if (raw === undefined) return { ok: false, error: "the lead's answer has no ```manta-plan block" };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "the manta-plan block is not valid JSON" };
  }
  const bad = (why: string): Parsed => ({ ok: false, error: `the plan is not valid: ${why}` });
  if (typeof json !== "object" || json === null || Array.isArray(json)) return bad("it must be a JSON object");
  const o = json as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["done", "summary", "members"].includes(k)) return bad(`unknown field ${k}`);
  if (typeof o.done !== "boolean") return bad("done must be true or false");
  if (o.summary !== undefined && (typeof o.summary !== "string" || o.summary.length > 4000)) return bad("summary must be text of at most 4000 characters");
  const rawMembers = o.members ?? [];
  if (!Array.isArray(rawMembers) || rawMembers.length > MAX_MEMBERS_PER_TURN) return bad(`members must be a list of at most ${MAX_MEMBERS_PER_TURN}`);
  const members: TeamMember[] = [];
  for (const m of rawMembers as unknown[]) {
    if (typeof m !== "object" || m === null || Array.isArray(m)) return bad("each member must be an object");
    const r = m as Record<string, unknown>;
    for (const k of Object.keys(r)) if (!["id", "goal", "depends_on"].includes(k)) return bad(`unknown member field ${k}`);
    if (typeof r.id !== "string" || !/^[a-z][a-z0-9_]{0,23}$/.test(r.id)) return bad("member ids are lowercase letters, digits and _ (24 at most)");
    if (typeof r.goal !== "string" || !r.goal.trim() || r.goal.length > MAX_GOAL) return bad(`member ${r.id}: goal must be text of 1 to ${MAX_GOAL} characters`);
    const deps = r.depends_on ?? [];
    if (!Array.isArray(deps) || deps.length > MAX_MEMBERS_PER_TURN || deps.some((d) => typeof d !== "string")) return bad(`member ${r.id}: depends_on must be a list of member ids`);
    members.push({ id: r.id, goal: r.goal.trim(), depends_on: deps as string[] });
  }
  const plan = { done: o.done, summary: typeof o.summary === "string" ? o.summary : "", members };
  if (plan.done && plan.members.length) return { ok: false, error: "a plan that is done cannot list members" };
  if (!plan.done && !plan.members.length) return { ok: false, error: "a plan that is not done must list at least one member" };
  const ids = new Set<string>();
  for (const m of plan.members) {
    if (ids.has(m.id)) return { ok: false, error: `member id ${m.id} is used twice` };
    ids.add(m.id);
  }
  for (const m of plan.members) {
    for (const dep of m.depends_on) {
      if (!ids.has(dep)) return { ok: false, error: `member ${m.id} depends on unknown member ${dep}` };
      if (dep === m.id) return { ok: false, error: `member ${m.id} depends on itself` };
    }
  }
  const ordered: TeamMember[] = [];
  const left = [...plan.members];
  while (left.length) {
    const at = left.findIndex((m) => m.depends_on.every((d: string) => ordered.some((o) => o.id === d)));
    if (at < 0) return { ok: false, error: "the members depend on each other in a cycle" };
    ordered.push(left.splice(at, 1)[0]!);
  }
  return { ok: true, plan: { done: plan.done, summary: plan.summary, members: ordered } };
}
