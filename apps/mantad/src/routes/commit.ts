// Commit from Review (ADR 0018): the owner commits a run's work on its own manta/* branch. Nothing is pushed here.
import type { Actor, RunStatus } from "@manta/contracts";
import { CommitError, GitError, PullRequestError, commitWorkspace, openDraftPr, suggestMessage } from "@manta/runner";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Daemon } from "../daemon.ts";
import { HttpError } from "../http-error.ts";

const Body = z.strictObject({ message: z.string().min(1).max(2000) });
const PrBody = z.strictObject({ title: z.string().trim().min(1).max(200), body: z.string().max(8000).default("") });
/** While a run is in one of these an agent may be writing files here. Paused, waiting for the owner, reviewing, or over: it is not. */
const WRITING: ReadonlySet<RunStatus> = new Set(["created", "planning", "executing", "verifying"]);

export function registerCommitRoutes(app: FastifyInstance, deps: { daemon: Daemon; actorOf: (req: FastifyRequest) => Actor }): void {
  const { daemon, actorOf } = deps;
  const { store } = daemon;
  const workspaceOf = (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    const ws = /^[A-Za-z0-9_-]{1,64}$/.test(id) ? store.getWorkspace(id) : undefined;
    if (!ws || ws.deleted_at) throw new HttpError(404, "unknown_workspace", `no workspace ${id}`);
    return ws;
  };
  const allow = (req: FastifyRequest, id: string): Actor => {
    const actor = actorOf(req);
    const decision = daemon.policy.decide(actor, "workspace.commit", id, { autonomyLevel: 0 });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
    return actor;
  };

  /** A message to start from, built from the newest run's prompt in this workspace. Text, labelled as a suggestion by the UI. */
  app.get("/api/workspaces/:id/commit-suggestion", async (req) => {
    const ws = workspaceOf(req);
    allow(req, ws.id);
    const run = store.listRuns(500).filter((r) => r.workspace_id === ws.id && r.flow_name !== "chat").sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    return { message: run ? suggestMessage(run.prompt) : "" };
  });

  app.post("/api/workspaces/:id/commit", async (req, reply) => {
    const ws = workspaceOf(req);
    const actor = allow(req, ws.id);
    const { message } = Body.parse(req.body);
    if (ws.kind !== "worktree") throw new HttpError(409, "not_a_worktree", "only a run's own worktree can be committed");
    // An agent still writing here would race the commit: wait until its run is over (a paused run is the owner's).
    if (store.listRuns(500).some((r) => r.workspace_id === ws.id && WRITING.has(r.status))) {
      throw new HttpError(409, "busy", "an agent is still working in this workspace; commit when it stops");
    }
    try {
      const done = await commitWorkspace(ws.path, message);
      store.append([{ type: "workspace.committed", run_id: null, task_id: null, actor, payload: { workspace_id: ws.id, ...done } }]);
      return reply.code(201).send(done);
    } catch (err) {
      if (err instanceof CommitError) throw new HttpError(err.code === "nothing_to_commit" ? 409 : 400, err.code, err.message);
      if (err instanceof GitError) throw new HttpError(409, "git_failed", err.message);
      throw err;
    }
  });

  /**
   * Push the run's own branch and open a draft pull request (ADR 0018). The owner asking is the approval; the GitHub login is
   * the owner's `gh` in the OS keyring, so Manta holds no token. Never merges, never marks the PR ready.
   */
  app.post("/api/workspaces/:id/pull-request", async (req, reply) => {
    const ws = workspaceOf(req);
    const actor = actorOf(req);
    const { title, body } = PrBody.parse(req.body);
    if (ws.kind !== "worktree") throw new HttpError(409, "not_a_worktree", "only a run's own worktree can be sent as a pull request");
    if (store.listRuns(500).some((r) => r.workspace_id === ws.id && WRITING.has(r.status))) throw new HttpError(409, "busy", "an agent is still working in this workspace");
    const pr = daemon.policy.decide(actor, "github.pr.create", ws.id, { autonomyLevel: 0 });
    if (pr.effect !== "allow") throw new HttpError(403, "policy_denied", pr.reason);
    const branch = ws.branch ?? "";
    const push = daemon.policy.decide(actor, "git.push", ws.id, { autonomyLevel: 0, branch });
    if (push.effect !== "allow") throw new HttpError(403, "policy_denied", push.reason);
    try {
      const opened = await openDraftPr(ws.path, { title, body });
      store.append([{ type: "github.pr_opened", run_id: null, task_id: null, actor, payload: { workspace_id: ws.id, branch: opened.branch, url: opened.url } }]);
      return reply.code(201).send(opened);
    } catch (err) {
      if (err instanceof PullRequestError) throw new HttpError(err.code === "no_gh" ? 501 : 409, err.code, err.message);
      if (err instanceof GitError) throw new HttpError(409, "git_failed", err.message);
      throw err;
    }
  });
}
