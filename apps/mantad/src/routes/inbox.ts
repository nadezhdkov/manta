// The GitHub Inbox: open issues and pull requests of a project's repository, read with the owner's `gh` (no token in Manta),
// and a run that starts from an issue (ADR 0018, third part). Read-only toward GitHub.
import type { Actor } from "@manta/contracts";
import { GithubError, getIssue, listIssues, listPrs } from "@manta/runner";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Daemon } from "../daemon.ts";
import { HttpError } from "../http-error.ts";
import { issuePrompt } from "../issue-prompt.ts";

const StartFromIssue = z.strictObject({ note: z.string().max(1000).optional(), budget: z.number().positive().optional(), adapter: z.string().max(60).optional() });

export function registerInboxRoutes(app: FastifyInstance, deps: { daemon: Daemon; actorOf: (req: FastifyRequest) => Actor }): void {
  const { daemon, actorOf } = deps;
  const { store } = daemon;
  const projectOf = (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    const p = /^[A-Za-z0-9_-]{1,64}$/.test(id) ? store.getProject(id) : undefined;
    if (!p || p.removed_at) throw new HttpError(404, "unknown_project", `no project ${id}`);
    return p;
  };
  const allow = (req: FastifyRequest, target: string): void => {
    const d = daemon.policy.decide(actorOf(req), "github.read", target, { autonomyLevel: 0 });
    if (d.effect !== "allow") throw new HttpError(403, "policy_denied", d.reason);
  };
  const wrap = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (err) {
      if (err instanceof GithubError) throw new HttpError(err.code === "no_gh" ? 501 : 502, err.code, err.message);
      throw err;
    }
  };

  app.get("/api/projects/:id/inbox", async (req) => {
    const p = projectOf(req);
    allow(req, p.id);
    const [issues, prs] = await wrap(() => Promise.all([listIssues(p.path), listPrs(p.path)]));
    return { issues, prs };
  });

  app.post("/api/projects/:id/issues/:number/run", async (req, reply) => {
    const p = projectOf(req);
    allow(req, p.id);
    const n = Number((req.params as { number: string }).number);
    if (!Number.isInteger(n) || n < 1 || n > 10_000_000) throw new HttpError(400, "invalid_request", "bad issue number");
    const body = StartFromIssue.parse(req.body ?? {});
    const issue = await wrap(() => getIssue(p.path, n));
    const run = await daemon.orchestrator.startRun({ project_id: p.id, prompt: issuePrompt(issue, body.note), ...(body.budget ? { budget: body.budget } : {}), ...(body.adapter ? { adapter: body.adapter } : {}) }, actorOf(req));
    daemon.driveInBackground(run.id);
    return reply.code(202).send(run);
  });
}
