// The Flow routes of the Core API (Flow Studio, ADR 0015): what a run does, and the owner's drafts and versions.
// Moved out of server.ts as it was; every route still calls the store, the engine or the policy (architecture rule 1).
import type { Actor, FlowDefinition } from "@manta/contracts";
import { checkFlow, editFlow, parseFlow, simulateFlow } from "@manta/flow-engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Daemon } from "../daemon.ts";
import { HttpError } from "../http-error.ts";

export function registerFlowRoutes(app: FastifyInstance, deps: { daemon: Daemon; actorOf: (req: FastifyRequest) => Actor }): void {
  const { daemon, actorOf } = deps;
  const { store } = daemon;

  // --- flows: what a run does, so a client can draw it ---
  // The built-in Flows (files) and the owner's published ones (Flow Studio, ADR 0015); a built-in shadows a published one.
  const publishedFlow = (name: string, version?: number) => {
    const row = daemon.flows.has(name) ? undefined : store.getFlowVersion(name, version);
    return row ? { row, flow: parseFlow(row.yaml, `${name}@${row.version}`) } : undefined;
  };
  const flowSummary = (f: FlowDefinition, source: { source: "builtin" } | { source: "studio"; version: number }) =>
    ({ name: f.metadata.name, description: f.metadata.description ?? "", human_steps: f.nodes.filter((n) => n.type === "human").length, ...source });
  app.get("/api/flows", async () => [
    ...[...daemon.flows.values()].map((f) => flowSummary(f, { source: "builtin" })),
    ...store.listPublishedFlows().filter((r) => !daemon.flows.has(r.name)).map((r) => flowSummary(parseFlow(r.yaml, r.name), { source: "studio", version: r.version })),
  ]);
  app.get("/api/flows/:name", async (req) => {
    const { name } = req.params as { name: string };
    const flow = daemon.flows.get(name) ?? publishedFlow(name)?.flow;
    if (!flow) throw new HttpError(404, "unknown_flow", `no flow named ${name}`);
    return flow;
  });

  // The YAML text of a Flow a run can use: a built-in's file, or the latest published version (read-only; the Studio starts copies from it).
  app.get("/api/flows/:name/source", async (req) => {
    const { name } = req.params as { name: string };
    const builtin = daemon.flowTexts.get(name);
    if (builtin !== undefined) return { name, source: "builtin", yaml: builtin };
    const row = store.getFlowVersion(name);
    if (!row) throw new HttpError(404, "unknown_flow", `no flow named ${name}`);
    return { name, source: "studio", version: row.version, yaml: row.yaml };
  });

  // Checks a Flow's YAML text (Flow Studio, ADR 0015): nothing is stored or run, so it needs no policy decision beyond signing in.
  app.post("/api/flows/validate", async (req) => {
    const { yaml } = z.strictObject({ yaml: z.string().max(64 * 1024) }).parse(req.body);
    const { flow, problems, readable } = checkFlow(yaml, daemon.flowCatalog);
    return { valid: !problems.some((p) => p.severity === "error"), problems, flow, readable: readable ?? null, catalog: daemon.flowCatalog };
  });

  // One gesture of the canvas as an edit of the YAML text (ADR 0015, decision 5): the text comes back with only that change, and the
  // canvas puts it in the editor. Nothing is stored; saving and publishing stay owner-only and go through their own routes.
  const Edit = z.strictObject({
    yaml: z.string().max(64 * 1024),
    edit: z.discriminatedUnion("op", [
      z.strictObject({ op: z.literal("set"), node: z.string().max(60), field: z.enum(["name", "when", "profile", "uses", "instructions", "until", "max_iterations"]), value: z.union([z.string().max(2000), z.number().int().positive(), z.null()]) }),
      z.strictObject({ op: z.literal("move"), node: z.string().max(60), by: z.union([z.literal(-1), z.literal(1)]) }),
      z.strictObject({ op: z.literal("add"), type: z.enum(["agent", "action", "human"]), after: z.string().max(60).nullable() }),
      z.strictObject({ op: z.literal("remove"), node: z.string().max(60) }),
    ]),
  });
  app.post("/api/flows/edit", async (req) => {
    const body = Edit.parse(req.body);
    const result = editFlow(body.yaml, body.edit);
    if (!result.ok) throw new HttpError(422, "cannot_edit", result.error);
    return { yaml: result.yaml, node: result.node ?? null };
  });

  // --- Flow Studio: the owner's Flows, drafts and versions (ADR 0015) ---
  const StudioName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, "a Flow name is lowercase letters, digits and -, up to 40 characters");
  const studioName = (req: FastifyRequest): string => {
    const name = StudioName.parse((req.params as { name: string }).name);
    if (daemon.flows.has(name)) throw new HttpError(409, "builtin_flow", `${name} is a built-in Flow and cannot be changed; save a copy under another name`);
    return name;
  };
  const studioPolicy = (req: FastifyRequest, action: "flow.save" | "flow.publish", name: string): void => {
    const decision = daemon.policy.decide(actorOf(req), action, name, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
  };
  const Revision = z.strictObject({ base_revision: z.number().int().min(0) });
  const draftView = (d: { name: string; revision: number; updated_at: string; yaml?: string }) => ({ name: d.name, revision: d.revision, updated_at: d.updated_at, ...(d.yaml === undefined ? {} : { yaml: d.yaml }) });
  app.get("/api/studio/flows", async () => {
    const names = new Set([...store.listFlowDrafts().map((d) => d.name), ...store.listPublishedFlows().map((r) => r.name)]);
    return [...names].filter((n) => !daemon.flows.has(n)).sort().map((name) => {
      const draft = store.getFlowDraft(name);
      return { name, draft: draft ? draftView(draft) : null, latest_version: store.getFlowVersion(name)?.version ?? null };
    });
  });
  app.get("/api/studio/flows/:name", async (req) => {
    const name = studioName(req);
    const draft = store.getFlowDraft(name);
    const latest = store.getFlowVersion(name);
    if (!draft && !latest) throw new HttpError(404, "unknown_flow", `no Flow named ${name} in the Studio`);
    return { name, draft: draft ? draftView(draft) : null, versions: store.listFlowVersions(name), latest };
  });
  app.put("/api/studio/flows/:name", async (req) => {
    const name = studioName(req);
    const body = Revision.extend({ yaml: z.string().min(1).max(64 * 1024) }).parse(req.body);
    studioPolicy(req, "flow.save", name);
    // A draft may be invalid while it is being written; only publishing needs it valid.
    const current = store.getFlowDraft(name)?.revision ?? 0;
    if (body.base_revision !== current) throw new HttpError(409, "stale_revision", `the draft is at revision ${current}, not ${body.base_revision}: reload it`);
    store.append([{ type: "flow.draft_saved", run_id: null, task_id: null, actor: actorOf(req), payload: { name, yaml: body.yaml, revision: current + 1 } }]);
    return draftView(store.getFlowDraft(name)!);
  });
  app.delete("/api/studio/flows/:name", async (req) => {
    const name = studioName(req);
    const body = Revision.parse(req.body);
    studioPolicy(req, "flow.save", name);
    const draft = store.getFlowDraft(name);
    if (!draft) throw new HttpError(404, "no_draft", `no draft of ${name}`);
    if (body.base_revision !== draft.revision) throw new HttpError(409, "stale_revision", `the draft is at revision ${draft.revision}, not ${body.base_revision}: reload it`);
    store.append([{ type: "flow.draft_discarded", run_id: null, task_id: null, actor: actorOf(req), payload: { name } }]);
    return { ok: true };
  });
  app.post("/api/studio/flows/:name/publish", async (req) => {
    const name = studioName(req);
    const body = Revision.parse(req.body);
    studioPolicy(req, "flow.publish", name);
    const draft = store.getFlowDraft(name);
    if (!draft) throw new HttpError(404, "no_draft", `no draft of ${name} to publish`);
    if (body.base_revision !== draft.revision) throw new HttpError(409, "stale_revision", `the draft is at revision ${draft.revision}, not ${body.base_revision}: reload it`);
    const { flow, problems } = checkFlow(draft.yaml, daemon.flowCatalog);
    if (!flow) throw new HttpError(422, "invalid_flow", problems.find((p) => p.severity === "error")?.message ?? "the Flow is invalid");
    if (flow.metadata.name !== name) throw new HttpError(422, "invalid_flow", `metadata.name is "${flow.metadata.name}", but the draft is named "${name}"`);
    const version = (store.getFlowVersion(name)?.version ?? 0) + 1;
    store.append([{ type: "flow.published", run_id: null, task_id: null, actor: actorOf(req), payload: { name, version, yaml: draft.yaml } }]);
    return { name, version, problems };
  });

  // A dry run of a Flow's YAML (Flow Studio, ADR 0015): the engine's own step function, no agent and no workspace, nothing stored.
  const Simulate = z.strictObject({
    yaml: z.string().max(64 * 1024),
    params: z.record(z.string().max(60), z.union([z.number(), z.string().max(200), z.boolean()])).refine((r) => Object.keys(r).length <= 50).optional(),
    outcomes: z.record(z.string().max(60), z.array(z.boolean()).max(20)).refine((r) => Object.keys(r).length <= 50).optional(),
  });
  app.post("/api/flows/simulate", async (req) => {
    const body = Simulate.parse(req.body);
    const { flow, problems } = checkFlow(body.yaml, daemon.flowCatalog);
    if (!flow) return { valid: false, problems, simulation: null };
    return { valid: true, problems, simulation: simulateFlow(flow, { ...(body.params ? { params: body.params } : {}), ...(body.outcomes ? { outcomes: body.outcomes } : {}) }) };
  });
}
