// Adapted from Navarch (apps/daemon/src/api/server.ts, MIT, same owner), reduced to the M1 Core API: projects, runs,
// approvals and events. Surfaces hold no logic (architecture rule 1): every route calls the store or the orchestrator.
import { basename, isAbsolute } from "node:path";
import { isTerminalRun, newId, type Actor, type FlowDefinition, type MantaEvent } from "@manta/contracts";
import { checkFlow, editFlow, parseFlow, simulateFlow } from "@manta/flow-engine";
import { OrchestratorError } from "@manta/orchestrator";
import { LspError } from "@manta/lsp";
import { FileError, GitError, cleanPath, createEntry, deleteEntry, fileAtCommit, fileCommitPatch, fileHistory, listDir, listPaths, readText, renameEntry, searchText, toplevel, workspaceDiff, writeText } from "@manta/runner";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import { TerminalError } from "@manta/terminal";
import type { Daemon } from "./daemon.ts";
import { ReviewError, parseNotes, reviewPrompt } from "./review-prompt.ts";
import { RateLimiter } from "./rate-limit.ts";
import { DEVICE_TOKEN, hashToken, newDeviceToken } from "./pairing.ts";
import { safeEqual } from "./token.ts";
import { BrowseError, listDirectory, suggestRepos } from "./onboarding.ts";
import { CSP, SECURITY_HEADERS, openStatic } from "./web.ts";
import { PushKeyError, checkSubscriptionKeys, endpointAllowed } from "./webpush.ts";

/** The daemon token's holder: the CLI or a browser on this machine. A paired phone is `{ via: "mobile", device_id }`. */
const OWNER: Actor = { kind: "user", via: "api" };
/** A workspace id as it appears in a URL. */
const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const BODY_LIMIT = 64 * 1024;
const STREAM_BACKLOG_LIMIT = 1024 * 1024;
const HEARTBEAT_MS = 15_000;

const AddProject = z.strictObject({ path: z.string().min(1), name: z.string().min(1).max(100).optional() });
const StartRun = z.strictObject({
  project_id: z.string().min(1),
  prompt: z.string().min(1).max(100_000),
  flow: z.string().min(1).optional(),
  adapter: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  budget: z.number().nonnegative().optional(),
});
const Pair = z.strictObject({
  code: z.string().min(1).max(32),
  name: z.string().trim().min(1).max(60).regex(/^[^\x00-\x1f\x7f]+$/, "no control characters"),
});
const PushSub = z.strictObject({
  endpoint: z.string().max(2048),
  keys: z.strictObject({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  approval: z.boolean(),
  done: z.boolean(),
  failed: z.boolean(),
});
const Decide = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().max(2000).optional(), choice: z.string().optional() });
const Paging = z.object({ after: z.coerce.number().int().nonnegative().optional(), limit: z.coerce.number().int().min(1).max(1000).optional() });

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * `behindProxy`: nginx faces the clients, so every request comes from its address and the per-address rate limits here
 * would punish everyone for one client. nginx does that work then; the token is still checked here.
 */
export async function buildServer(daemon: Daemon, opts: { now?: () => number; behindProxy?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT, forceCloseConnections: true });
  const { store, orchestrator } = daemon;
  // Failed sign-ins are counted per address and block it for the rest of the minute; everything else is capped too.
  const failures = new RateLimiter(10, 60_000, opts.now);
  const actors = new WeakMap<object, Actor>();
  /** Who is calling: decided by which token the request carried. */
  const actorOf = (req: FastifyRequest): Actor => actors.get(req.raw) ?? OWNER;
  const traffic = new RateLimiter(600, 60_000, opts.now);

  app.addHook("onRequest", async (req, reply) => {
    // A browser pointed at another name that resolves to this address (DNS rebinding) must not reach the daemon.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
    if (!ALLOWED_HOSTS.has(host) && !daemon.extraHosts.has(host)) return reply.code(403).send({ error: "forbidden", message: "unexpected Host header" });
    const ip = req.ip;
    if (!opts.behindProxy && (failures.blocked(ip) || !traffic.hit(ip))) return reply.code(429).send({ error: "rate_limited", message: "too many requests" });
    // Only the API and the health check are the daemon's business to protect: the web UI is public files (the app asks
    // for the token itself), and anything else is a 404 that tells nothing.
    const path = req.url.split("?")[0]!;
    if (req.method === "GET" && path === "/health") return;
    if (path !== "/api" && !path.startsWith("/api/")) return;
    if (req.method === "POST" && path === "/api/pair") return; // presents a pairing code instead of a token
    // EventSource cannot set headers, so only the event stream accepts the token in the query string.
    const header = req.headers.authorization ?? "";
    const query = req.routeOptions.url === "/api/events" ? ((req.query as { token?: string }).token ?? "") : "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : query;
    if (safeEqual(given, daemon.token)) {
      actors.set(req.raw, OWNER);
      return;
    }
    // A paired phone's token: found by its hash, so the lookup reveals nothing about the token. Header only.
    const device = header.startsWith("Bearer ") && DEVICE_TOKEN.test(given) ? store.deviceByTokenHash(hashToken(given)) : undefined;
    if (device) {
      actors.set(req.raw, { kind: "user", via: "mobile", device_id: device.id });
      return;
    }
    failures.hit(ip);
    return reply.code(401).send({ error: "unauthorized", message: "missing or invalid token" });
  });

  // Every response, static or not, says it is not to be sniffed, framed or cached unless a route says otherwise.
  app.addHook("onSend", async (_req, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    if (!reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
  });

  // What no route names: the web UI when the daemon serves it, otherwise a plain 404 in the API's JSON.
  app.setNotFoundHandler(async (req, reply) => {
    const path = req.url.split("?")[0]!;
    const isApi = path === "/api" || path.startsWith("/api/");
    if (!isApi && daemon.webRoot) {
      if (req.method !== "GET" && req.method !== "HEAD") return reply.code(405).header("allow", "GET, HEAD").send({ error: "method_not_allowed", message: "the web UI is read-only" });
      const file = openStatic(daemon.webRoot, path);
      if (file) return reply.type(file.type).header("content-length", file.size).header("cache-control", file.cache).header("content-security-policy", CSP).send(req.method === "HEAD" ? undefined : file.stream);
    }
    return reply.code(404).send({ error: "not_found", message: "no such route" });
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "invalid_request", message: err.issues[0] ? `${err.issues[0].path.join(".") || "(body)"}: ${err.issues[0].message}` : "invalid request" });
    if (err instanceof OrchestratorError) {
      const status = err.code.startsWith("unknown_") ? 404 : err.code === "policy_denied" ? 403 : err.code === "already_decided" || err.code === "invalid_state" ? 409 : 400;
      return reply.code(status).send({ error: err.code, message: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: "bad_request", message: (err as Error).message });
    // Never leak internals (paths, stack traces) to a client.
    console.error(`mantad: ${(err as Error).stack ?? err}`);
    return reply.code(500).send({ error: "internal", message: "internal error" });
  });

  // Open event streams end with the server, at once, instead of waiting for their clients to hang up.
  const streams = new Map<{ end(): void }, string | undefined>(); // an open stream, and the device it belongs to
  app.addHook("onClose", async () => {
    for (const [s] of streams) s.end();
  });

  app.get("/health", async () => ({ ok: true }));

  // --- getting started (the Welcome screen): read-only looks at this computer, for the owner at a computer ---
  const allowOwner = (req: FastifyRequest, action: string): void => {
    const decision = daemon.policy.decide(actorOf(req), action, "welcome", { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
  };
  app.get("/api/fs/dirs", async (req) => {
    allowOwner(req, "project.browse");
    const { path } = z.object({ path: z.string().max(4096).optional() }).parse(req.query);
    try {
      return await listDirectory(daemon.userHome, path);
    } catch (err) {
      if (err instanceof BrowseError) throw new HttpError(err.code === "not_found" ? 404 : 400, err.code, err.message);
      throw err;
    }
  });
  app.get("/api/fs/repos", async (req) => {
    allowOwner(req, "project.browse");
    return suggestRepos(daemon.userHome);
  });
  app.get("/api/setup/agents", async (req) => {
    allowOwner(req, "setup.read");
    return daemon.agentHealth();
  });
  app.get("/api/setup/connect", async (req) => {
    allowOwner(req, "setup.read");
    const { info, restart } = await daemon.connectInfo((req.query as { refresh?: string } | undefined)?.refresh === "1");
    return { tailscale: info.state, name: info.name ?? null, publicUrl: daemon.publicUrl ?? null, port: Number(new URL(daemon.url).port) || null, restart };
  });

  // --- projects ---
  app.get("/api/projects", async () => store.listProjects());
  app.post("/api/projects", async (req, reply) => {
    const body = AddProject.parse(req.body);
    if (!isAbsolute(body.path)) throw new HttpError(400, "invalid_request", "path must be absolute");
    const decision = daemon.policy.decide(actorOf(req), "project.add", body.path, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    let root: string;
    try {
      root = await toplevel(body.path);
    } catch {
      throw new HttpError(400, "invalid_repo", `${body.path} is not inside a git repository`);
    }
    if (store.listProjects().some((p) => p.path === root)) throw new HttpError(409, "conflict", `${root} is already a project`);
    const project_id = newId("prj");
    store.append([{ type: "project.added", run_id: null, task_id: null, actor: actorOf(req), payload: { project_id, name: body.name ?? basename(root), repo: null, path: root } }]);
    return reply.code(201).send(store.getProject(project_id));
  });

  // --- workspaces ---
  app.get("/api/workspaces", async (req) => {
    const { project } = z.object({ project: z.string().optional() }).parse(req.query);
    return store.listWorkspaces(project);
  });

  // --- paired phones (M1 #9) ---
  app.get("/api/me", async (req) => {
    const a = actorOf(req);
    const device = a.kind === "user" && a.device_id ? store.getDevice(a.device_id) : undefined;
    return device ? { role: "device", device } : { role: "owner" };
  });
  app.get("/api/devices", async () => store.listDevices());
  app.post("/api/devices/pairing", async (req, reply) => {
    const actor = actorOf(req);
    const decision = daemon.policy.decide(actor, "device.pair", "pairing", { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    const { code, expiresAt } = daemon.pairing.create();
    const expires_at = new Date(expiresAt).toISOString();
    store.append([{ type: "device.pairing_opened", run_id: null, task_id: null, actor, payload: { expires_at } }]);
    // The link a phone is told to open (and a QR code encodes), when the daemon knows its own public address.
    const link = daemon.publicUrl ? `${daemon.publicUrl}/sign-in?code=${encodeURIComponent(code)}` : undefined;
    return reply.code(201).send({ code, expires_at, ...(link ? { link } : {}) });
  });
  // Public: the code is the credential. Wrong ones are counted per address here and, behind nginx, for everyone by the
  // codes themselves (too many burn them all).
  app.post("/api/pair", async (req, reply) => {
    const body = Pair.parse(req.body);
    const result = daemon.pairing.redeem(body.code);
    if (!result.ok) {
      failures.hit(req.ip);
      if (result.reason === "locked") throw new HttpError(429, "pairing_locked", "too many wrong codes; ask for a new code on the computer in a minute");
      throw new HttpError(401, "invalid_code", "that code is wrong or has expired");
    }
    const device_id = newId("dev");
    const token = newDeviceToken();
    store.append([{ type: "device.paired", run_id: null, task_id: null, actor: { kind: "user", via: "mobile", device_id }, payload: { device_id, name: body.name, token_hash: hashToken(token) } }]);
    return reply.code(201).send({ device_id, token });
  });
  // What a phone may do beyond the default: the owner, at a computer, grants or takes back the terminal (ADR 0008).
  app.post("/api/devices/:id/grants", async (req) => {
    const { id } = req.params as { id: string };
    const device = store.getDevice(id);
    if (!device || device.revoked_at) throw new HttpError(404, "unknown_device", `no device ${id}`);
    const actor = actorOf(req);
    const decision = daemon.policy.decide(actor, "device.grant", id, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    const grants = z.strictObject({ terminal: z.boolean().optional(), edit: z.boolean().optional() }).refine((g) => g.terminal !== undefined || g.edit !== undefined, "say which grant to change").parse(req.body ?? {});
    const terminal = grants.terminal ?? device.terminal;
    const edit = grants.edit ?? device.edit;
    if (terminal !== device.terminal || edit !== device.edit) {
      store.append([{ type: "device.grants_changed", run_id: null, task_id: null, actor, payload: { device_id: id, terminal, edit } }]);
      if (!terminal && device.terminal) for (const [s, owner] of streams) if (owner === id) s.end(); // an open terminal stream or event stream ends with the grant
    }
    return store.getDevice(id);
  });
  // Opt-in notifications (ADR 0012): a phone sets up its own, over HTTPS only.
  app.get("/api/push", async (req) => {
    const a = actorOf(req);
    const sub = a.kind === "user" && a.device_id ? store.getPushSub(a.device_id) : undefined;
    return { https: daemon.https, public_key: daemon.https ? daemon.vapid().publicKey : null, subscribed: !!sub, ...(sub ? { approval: sub.approval, done: sub.done, failed: sub.failed } : {}) };
  });
  app.put("/api/push", async (req) => {
    const actor = actorOf(req);
    const id = actor.kind === "user" && actor.device_id ? actor.device_id : "owner";
    const decision = daemon.policy.decide(actor, "push.subscribe", id, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    if (!daemon.https) throw new HttpError(409, "needs_https", "notifications need Manta to be reached over HTTPS (tailscale serve, MANTA_HTTPS=1)");
    const body = PushSub.parse(req.body);
    if (!endpointAllowed(body.endpoint, daemon.pushAllowHosts)) throw new HttpError(400, "bad_endpoint", "that is not the address of a known push service");
    try {
      checkSubscriptionKeys(body.keys.p256dh, body.keys.auth);
    } catch (err) {
      if (err instanceof PushKeyError) throw new HttpError(400, "bad_keys", err.message);
      throw err;
    }
    store.append([{ type: "device.push_subscribed", run_id: null, task_id: null, actor, payload: { device_id: id, endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth, approval: body.approval, done: body.done, failed: body.failed } }]);
    return { subscribed: true, approval: body.approval, done: body.done, failed: body.failed };
  });
  app.delete("/api/push", async (req) => {
    const actor = actorOf(req);
    const id = actor.kind === "user" && actor.device_id ? actor.device_id : "owner";
    const decision = daemon.policy.decide(actor, "push.subscribe", id, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    if (store.getPushSub(id)) store.append([{ type: "device.push_unsubscribed", run_id: null, task_id: null, actor, payload: { device_id: id, reason: "requested" } }]);
    return { subscribed: false };
  });
  app.delete("/api/devices/:id", async (req) => {
    const { id } = req.params as { id: string };
    const device = store.getDevice(id);
    if (!device || device.revoked_at) throw new HttpError(404, "unknown_device", `no device ${id}`);
    const actor = actorOf(req);
    const decision = daemon.policy.decide(actor, "device.revoke", id, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    store.append([{ type: "device.revoked", run_id: null, task_id: null, actor, payload: { device_id: id } }]);
    for (const [s, owner] of streams) if (owner === id) s.end(); // its open event streams end with it
    return { revoked: true };
  });

  // --- review: what a workspace changed since its base, file by file (M2) ---
  app.get("/api/workspaces/:id/diff", async (req) => {
    const ws = workspaceOf(req);
    try {
      return await workspaceDiff(ws.path, ws.base_commit ?? "HEAD");
    } catch (err) {
      if (err instanceof GitError) throw new HttpError(409, "no_diff", `cannot diff this workspace: ${err.message}`);
      throw err;
    }
  });

  /**
   * The owner's review notes, sent back to the agent: a new run in the same workspace whose prompt is the notes. (A run that
   * has ended is not reopened; its workspace, with the changes in it, carries on in a new one.)
   */
  app.post("/api/workspaces/:id/review", async (req, reply) => {
    const ws = workspaceOf(req);
    const actor = actorOf(req);
    const decision = daemon.policy.decide(actor, "run.message", ws.id, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    const body = (req.body ?? {}) as { notes?: unknown; message?: unknown; budget?: unknown; adapter?: unknown };
    let prompt: string;
    try {
      const notes = parseNotes(body.notes ?? []);
      const message = typeof body.message === "string" ? body.message.slice(0, 4000) : undefined;
      if (!notes.length && !message?.trim()) throw new ReviewError("send at least one note or a message");
      prompt = reviewPrompt(notes, message);
    } catch (err) {
      if (err instanceof ReviewError) throw new HttpError(400, "bad_notes", err.message);
      throw err;
    }
    const run = await orchestrator.startRun({ project_id: ws.project_id, workspace_id: ws.id, prompt, ...(typeof body.budget === "number" ? { budget: body.budget } : {}), ...(typeof body.adapter === "string" ? { adapter: body.adapter } : {}) }, actor);
    daemon.driveInBackground(run.id);
    return reply.code(202).send(run);
  });

  /**
   * Chat with the agent in a workspace (M2 #6). A turn is a run of the `chat` Flow whose prompt is the message; it resumes
   * the agent's earlier session in this workspace. The turns are those runs, oldest first, with the agent's reply.
   */
  app.get("/api/workspaces/:id/chat", async (req) => {
    const ws = workspaceOf(req);
    return store
      .listRuns(500)
      .filter((r) => r.workspace_id === ws.id && r.flow_name === "chat")
      .reverse()
      .map((r) => {
        const task = store.tasksOfRun(r.id).at(-1);
        // While the turn works, what the agent has said and done so far (the adapters report whole messages and tool steps, not tokens).
        const progress = isTerminalRun(r.status) ? [] : store.events({ runId: r.id, limit: 500 }).filter((e) => e.type === "task.progress").slice(-30).map((e) => e.payload as { message: string; tool?: string });
        return { run_id: r.id, run: r.name, status: r.status, message: r.prompt, reply: task?.summary ?? null, error: task?.error ?? null, cost: r.cost_total, created_at: r.created_at, progress };
      });
  });
  app.post("/api/workspaces/:id/chat", async (req, reply) => {
    const ws = workspaceOf(req);
    const actor = actorOf(req);
    const decision = daemon.policy.decide(actor, "run.message", ws.id, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    const body = (req.body ?? {}) as { message?: unknown; adapter?: unknown };
    if (typeof body.message !== "string" || !body.message.trim()) throw new HttpError(400, "bad_message", "write a message");
    const run = await orchestrator.startRun({ project_id: ws.project_id, workspace_id: ws.id, flow: "chat", prompt: body.message.slice(0, 20_000), ...(typeof body.adapter === "string" ? { adapter: body.adapter } : {}) }, actor);
    daemon.driveInBackground(run.id);
    return reply.code(202).send(run);
  });

  // --- files of a workspace, for a phone's Files screen (M3 #5, ADR 0008) ---
  const isPhone = (req: FastifyRequest): boolean => {
    const a = actorOf(req);
    return a.kind === "user" && a.via === "mobile";
  };
  const fileFailure = (err: unknown): never => {
    if (!(err instanceof FileError)) throw err;
    const status = { bad_path: 400, not_found: 404, not_a_file: 400, not_a_directory: 400, binary_file: 415, not_text: 415, hidden_file: 403, too_large: 413, changed: 409, exists: 409, bad_query: 400 }[err.code];
    throw new HttpError(status, err.code, err.message);
  };
  app.get("/api/workspaces/:id/files", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.file.read", ws.id);
    try {
      return await listDir(ws.path, (req.query as { dir?: string }).dir ?? "", { phone: isPhone(req) });
    } catch (err) {
      return fileFailure(err);
    }
  });
  app.get("/api/workspaces/:id/file", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.file.read", ws.id);
    try {
      return { ...readText(ws.path, (req.query as { path?: string }).path, { phone: isPhone(req) }), holder: ws.holder };
    } catch (err) {
      return fileFailure(err);
    }
  });
  app.put("/api/workspaces/:id/file", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.file.edit", ws.id);
    // A workspace an agent holds is the agent's: the owner takes it over first, so a phone never edits under a running agent.
    if (ws.holder !== "human") throw new HttpError(409, "not_held", "this workspace is held by an agent; take it over before editing");
    const body = (req.body ?? {}) as { path?: unknown; text?: unknown; version?: unknown };
    try {
      const done = writeText(ws.path, body.path, body.text, body.version, { phone: isPhone(req) });
      store.append([{ type: "workspace.file_edited", run_id: null, task_id: null, actor: actorOf(req), payload: { workspace_id: ws.id, path: done.path, bytes: done.bytes, previous_bytes: done.previous_bytes } }]);
      return done;
    } catch (err) {
      return fileFailure(err);
    }
  });

  // Creating, moving and deleting (E3 of the own editor, ADR 0013): the owner at a computer; a workspace an agent holds is the agent's.
  const manageable = (req: FastifyRequest) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.file.manage", ws.id);
    if (ws.holder !== "human") throw new HttpError(409, "not_held", "this workspace is held by an agent; take it over before changing its files");
    return ws;
  };
  app.post("/api/workspaces/:id/files", async (req, reply) => {
    const ws = manageable(req);
    const body = (req.body ?? {}) as { path?: unknown; kind?: unknown };
    try {
      const made = createEntry(ws.path, body.path, body.kind);
      store.append([{ type: "workspace.file_created", run_id: null, task_id: null, actor: actorOf(req), payload: { workspace_id: ws.id, path: made.path, kind: made.kind } }]);
      return reply.code(201).send(made);
    } catch (err) {
      return fileFailure(err);
    }
  });
  app.post("/api/workspaces/:id/files/move", async (req) => {
    const ws = manageable(req);
    const body = (req.body ?? {}) as { from?: unknown; to?: unknown };
    try {
      const moved = renameEntry(ws.path, body.from, body.to);
      store.append([{ type: "workspace.file_renamed", run_id: null, task_id: null, actor: actorOf(req), payload: { workspace_id: ws.id, from: moved.from, to: moved.to } }]);
      return moved;
    } catch (err) {
      return fileFailure(err);
    }
  });
  app.delete("/api/workspaces/:id/file", async (req) => {
    const ws = manageable(req);
    try {
      const gone = deleteEntry(ws.path, (req.query as { path?: string }).path);
      store.append([{ type: "workspace.file_deleted", run_id: null, task_id: null, actor: actorOf(req), payload: { workspace_id: ws.id, path: gone.path, kind: gone.kind } }]);
      return gone;
    } catch (err) {
      return fileFailure(err);
    }
  });
  // Finding things: every path (the client filters them as you type) and a text search.
  app.get("/api/workspaces/:id/paths", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.file.read", ws.id);
    return await listPaths(ws.path, { phone: isPhone(req) });
  });
  app.get("/api/workspaces/:id/search", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.file.read", ws.id);
    const q = req.query as { q?: string; case?: string; regex?: string; word?: string };
    try {
      return await searchText(ws.path, q.q, { caseSensitive: q.case === "1", regex: q.regex === "1", word: q.word === "1", phone: isPhone(req) });
    } catch (err) {
      return fileFailure(err);
    }
  });

  // A file's history (E4): the commits that touched it, and what one of them did to it. Read-only.
  app.get("/api/workspaces/:id/history", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.file.read", ws.id);
    const q = req.query as { path?: string; rev?: string; content?: string };
    try {
      if (q.rev !== undefined && q.content === "1") return await fileAtCommit(ws.path, q.path, q.rev, { phone: isPhone(req) });
      if (q.rev !== undefined) return await fileCommitPatch(ws.path, q.path, q.rev, { phone: isPhone(req) });
      return await fileHistory(ws.path, q.path, { phone: isPhone(req) });
    } catch (err) {
      return fileFailure(err);
    }
  });

  // The language server (E5): a few typed operations on one open file. The page names a workspace-relative path; the daemon
  // builds the address, so nothing the page sends can point the server outside the workspace.
  app.post("/api/workspaces/:id/lsp", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "workspace.lsp.use", ws.id);
    const b = (req.body ?? {}) as { op?: unknown; path?: unknown; text?: unknown; line?: unknown; character?: unknown };
    let path: string;
    try {
      path = cleanPath(b.path);
    } catch (err) {
      return fileFailure(err);
    }
    const pos = (): [number, number] => {
      if (!Number.isInteger(b.line) || !Number.isInteger(b.character) || (b.line as number) < 0 || (b.character as number) < 0) throw new HttpError(400, "bad_position", "line and character are whole numbers from 0");
      return [b.line as number, b.character as number];
    };
    const text = (): string => {
      if (typeof b.text !== "string") throw new HttpError(400, "bad_text", "the file's text is needed");
      return b.text;
    };
    try {
      switch (b.op) {
        case "open": await daemon.lsp.open(ws.id, ws.path, path, text());
          return {};
        case "change": await daemon.lsp.change(ws.id, ws.path, path, text());
          return {};
        case "close": await daemon.lsp.close(ws.id, path);
          return {};
        case "diagnostics": return { items: await daemon.lsp.diagnostics(ws.id, ws.path, path) };
        case "hover": return { text: await daemon.lsp.hover(ws.id, ws.path, path, ...pos()) };
        case "completion": return { items: await daemon.lsp.completion(ws.id, ws.path, path, ...pos()) };
        case "definition": return { places: await daemon.lsp.definition(ws.id, ws.path, path, ...pos()) };
        default: throw new HttpError(400, "bad_op", "unknown operation");
      }
    } catch (err) {
      if (err instanceof LspError) {
        const status = { unsupported: 415, not_installed: 503, start_failed: 502, timeout: 504, server_error: 502, too_large: 413 }[err.code];
        throw new HttpError(status, `lsp_${err.code}`, err.message);
      }
      throw err;
    }
  });

  // --- terminals of a workspace (M2) ---
  const terminalOf = (req: FastifyRequest) => {
    const { tid } = req.params as { tid: string };
    try {
      return daemon.terminals.info(tid);
    } catch (err) {
      if (err instanceof TerminalError) throw new HttpError(404, err.code, err.message);
      throw err;
    }
  };
  const allow = (req: FastifyRequest, action: string, resource: string): void => {
    const actor = actorOf(req);
    const device = actor.kind === "user" && actor.device_id ? store.getDevice(actor.device_id) : undefined;
    const decision = daemon.policy.decide(actor, action, resource, { autonomyLevel: 0, deviceTerminal: device?.terminal === true, deviceEdit: device?.edit === true });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
  };
  app.get("/api/workspaces/:id/terminals", async (req) => {
    const ws = workspaceOf(req);
    allow(req, "terminal.use", ws.id);
    return daemon.terminals.list(ws.id);
  });
  app.post("/api/workspaces/:id/terminals", async (req, reply) => {
    const ws = workspaceOf(req);
    allow(req, "terminal.open", ws.id);
    const body = (req.body ?? {}) as { cols?: number; rows?: number };
    try {
      const info = daemon.terminals.open(ws.id, ws.path, body.cols ?? 80, body.rows ?? 24);
      store.append([{ type: "terminal.opened", run_id: null, task_id: null, actor: actorOf(req), payload: { workspace_id: ws.id, terminal_id: info.id } }]);
      return reply.code(201).send(info);
    } catch (err) {
      if (err instanceof TerminalError) throw new HttpError(err.code === "too_many" ? 429 : err.code === "bad_size" ? 400 : 502, err.code, err.message);
      throw err;
    }
  });
  app.post("/api/terminals/:tid/input", async (req) => {
    const t = terminalOf(req);
    allow(req, "terminal.use", t.workspace_id);
    const data = (req.body as { data?: unknown } | undefined)?.data;
    if (typeof data !== "string" || data.length === 0 || data.length > 65536) throw new HttpError(400, "bad_input", "send `data`, a string of up to 64 KiB");
    daemon.terminals.write(t.id, data);
    return { ok: true };
  });
  app.post("/api/terminals/:tid/resize", async (req) => {
    const t = terminalOf(req);
    allow(req, "terminal.use", t.workspace_id);
    const { cols, rows } = (req.body ?? {}) as { cols?: number; rows?: number };
    try {
      return daemon.terminals.resize(t.id, Number(cols), Number(rows));
    } catch (err) {
      if (err instanceof TerminalError) throw new HttpError(400, err.code, err.message);
      throw err;
    }
  });
  app.delete("/api/terminals/:tid", async (req) => {
    const t = terminalOf(req);
    allow(req, "terminal.close", t.workspace_id);
    daemon.terminals.close(t.id, "user");
    return { closing: true };
  });
  /** The terminal's output as server-sent events: what it kept after `after` (or Last-Event-ID), then live. `exit` ends it. */
  app.get("/api/terminals/:tid/stream", async (req, reply) => {
    const t = terminalOf(req);
    allow(req, "terminal.use", t.workspace_id);
    const header = Number(req.headers["last-event-id"]);
    const after = Number((req.query as { after?: string }).after ?? (Number.isFinite(header) ? header : 0)) || 0;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
    const a = actorOf(req);
    streams.set(res, a.kind === "user" ? a.device_id : undefined);
    res.write(": connected\n\n");
    const off = daemon.terminals.attach(t.id, after, (c) => {
      if (c.data === "") {
        res.write(`id: ${c.seq}\nevent: exit\ndata: {}\n\n`);
        res.end();
        return;
      }
      res.write(`id: ${c.seq}\nevent: output\ndata: ${JSON.stringify(c.data)}\n\n`);
      if (res.writableLength > STREAM_BACKLOG_LIMIT) res.destroy();
    });
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
    req.raw.on("close", () => {
      streams.delete(res);
      clearInterval(heartbeat);
      off();
    });
  });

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

  // --- usage (read-only; the Overview page) ---
  app.get("/api/usage", async (req) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(84) }).parse(req.query);
    return store.usageOverview(q.days);
  });

  // --- runs ---
  app.get("/api/runs", async () => store.listRuns());
  app.post("/api/runs", async (req, reply) => {
    const run = await orchestrator.startRun(StartRun.parse(req.body), actorOf(req));
    daemon.driveInBackground(run.id);
    return reply.code(202).send(run);
  });
  app.get("/api/runs/:ref", async (req) => {
    const run = runOf(req);
    return { run, workspace: store.getWorkspace(run.workspace_id), tasks: store.tasksOfRun(run.id), approvals: store.listApprovals().filter((a) => a.run_id === run.id) };
  });
  app.get("/api/runs/:ref/events", async (req) => {
    const run = runOf(req);
    const q = Paging.parse(req.query);
    return store.events({ runId: run.id, afterSeq: q.after ?? 0, limit: q.limit ?? 500 });
  });
  app.post("/api/runs/:ref/cancel", async (req, reply) => {
    await orchestrator.cancel(runOf(req).id, actorOf(req));
    return reply.code(200).send(runOf(req));
  });

  // Take over a run (M2 #5): the agent stops, the workspace is the owner's until it is handed back.
  app.post("/api/runs/:ref/pause", async (req, reply) => {
    const note = ((req.body ?? {}) as { note?: unknown }).note;
    await orchestrator.pause(runOf(req).id, actorOf(req), typeof note === "string" ? note : undefined);
    return reply.code(200).send(runOf(req));
  });
  app.post("/api/runs/:ref/resume", async (req, reply) => {
    const run = runOf(req);
    const note = ((req.body ?? {}) as { note?: unknown }).note;
    orchestrator.resume(run.id, actorOf(req), typeof note === "string" ? note : undefined);
    daemon.driveInBackground(run.id);
    return reply.code(202).send(runOf(req));
  });

  // --- approvals ---
  app.get("/api/approvals", async (req) => {
    const status = z.enum(["pending", "approved", "rejected"]).optional().parse((req.query as { status?: string }).status);
    return store.listApprovals(status);
  });
  app.post("/api/approvals/:id/decide", async (req) => {
    const { id } = req.params as { id: string };
    const body = Decide.parse(req.body);
    const approval = store.getApproval(id);
    if (!approval) throw new HttpError(404, "unknown_approval", `no approval ${id}`);
    orchestrator.decide(id, body.decision, actorOf(req), body.reason, body.choice);
    daemon.driveInBackground(approval.run_id);
    return store.getApproval(id);
  });

  // --- events (server-sent events) ---
  app.get("/api/events", async (req, reply) => {
    const q = z.object({ after: z.coerce.number().int().nonnegative().optional(), run: z.string().optional() }).parse(req.query);
    const lastId = Number(req.headers["last-event-id"]);
    const runId = q.run ? runOf({ params: { ref: q.run } } as unknown as FastifyRequest).id : undefined;
    stream(req, reply, q.after ?? (Number.isInteger(lastId) && lastId > 0 ? lastId : 0), runId);
  });

  function workspaceOf(req: FastifyRequest) {
    const { id } = req.params as { id: string };
    const ws = WORKSPACE_ID.test(id) ? store.getWorkspace(id) : undefined;
    if (!ws || ws.deleted_at) throw new HttpError(404, "unknown_workspace", `no workspace ${id}`);
    return ws;
  }

  function runOf(req: FastifyRequest) {
    const { ref } = req.params as { ref: string };
    const run = store.getRun(ref);
    if (!run) throw new HttpError(404, "unknown_run", `no run ${ref}`);
    return run;
  }

  /** Replays what the client missed, then follows live. The replay is synchronous, so no event can fall between. */
  function stream(req: FastifyRequest, reply: FastifyReply, after: number, runId: string | undefined): void {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
    const a = actorOf(req);
    streams.set(res, a.kind === "user" ? a.device_id : undefined);
    res.write(": connected\n\n"); // flushes the headers now, not at the first event
    let last = after;
    const send = (e: MantaEvent) => {
      if (e.seq <= last || (runId && e.run_id !== runId)) return;
      last = e.seq;
      res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      // A client that stops reading must not make the daemon hold its backlog.
      if (res.writableLength > STREAM_BACKLOG_LIMIT) res.destroy();
    };
    for (let page = store.events({ ...(runId ? { runId } : {}), afterSeq: last, limit: 500 }); page.length; page = store.events({ ...(runId ? { runId } : {}), afterSeq: last, limit: 500 })) {
      for (const e of page) send(e);
    }
    const unsubscribe = store.subscribe(send);
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
    req.raw.on("close", () => {
      streams.delete(res);
      clearInterval(heartbeat);
      unsubscribe();
    });
  }

  return app;
}
