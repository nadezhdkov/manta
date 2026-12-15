// Routes for starting a project from nothing. Adding an existing repository stays in server.ts.
import { basename } from "node:path";
import { newId, type Actor } from "@manta/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Daemon } from "../daemon.ts";
import { HttpError } from "../http-error.ts";
import { NewProjectError, createProjectFolder, defaultProjectsDir } from "../new-project.ts";
import { GitError } from "@manta/runner";

const CreateProject = z.strictObject({ name: z.string().min(1).max(100), parent: z.string().max(4096).optional() });

export function registerProjectRoutes(app: FastifyInstance, deps: { daemon: Daemon; actorOf: (req: FastifyRequest) => Actor }): void {
  const { daemon, actorOf } = deps;
  const { store } = daemon;
  const allow = (req: FastifyRequest, target: string, place: "default-folder" | "other"): void => {
    const decision = daemon.policy.decide(actorOf(req), "project.add", target, { autonomyLevel: 0, place });
    if (decision.effect !== "allow") throw new HttpError(403, "policy_denied", decision.reason);
  };

  app.get("/api/projects/folder", async (req) => {
    allow(req, "folder", "default-folder");
    return { dir: defaultProjectsDir(daemon.userHome) };
  });

  app.post("/api/projects/create", async (req, reply) => {
    const body = CreateProject.parse(req.body);
    const home = defaultProjectsDir(daemon.userHome);
    const parent = body.parent ?? home;
    allow(req, parent, parent === home ? "default-folder" : "other");
    let path: string;
    try {
      path = await createProjectFolder(daemon.userHome, body.name, parent);
    } catch (err) {
      if (err instanceof NewProjectError) throw new HttpError(err.code === "exists" ? 409 : 400, err.code, err.message);
      if (err instanceof GitError) throw new HttpError(500, "git_failed", err.message);
      throw err;
    }
    const project_id = newId("prj");
    store.append([{ type: "project.added", run_id: null, task_id: null, actor: actorOf(req), payload: { project_id, name: basename(path), repo: null, path } }]);
    return reply.code(201).send(store.getProject(project_id));
  });
}
