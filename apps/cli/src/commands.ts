import { parseArgs } from "node:util";
import { call, CliError, type Conn } from "./client.ts";

type Project = { id: string; name: string; path: string };
type Run = { id: string; name: string; status: string; prompt: string; cost_total: number; budget: number; flow_name: string | null; updated_at: string };
type Task = { node_id: string; status: string; attempt: number; summary: string | null; error: string | null };
type Approval = { id: string; run_id: string; action: string; resource: string; summary: string; status: string };
type Quota = { adapter: string; window: string; utilization: number | null; resets_at: string | null; exhausted: boolean };

export type Io = { out: (line: string) => void; err: (line: string) => void; sleep?: (ms: number) => Promise<void> };

const TERMINAL = new Set(["done", "failed", "cancelled", "budget_exceeded", "pr_opened"]);
const money = (n: number): string => `$${n.toFixed(2)}`;
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s.replace(/\s+/g, " "));

export const HELP = `manta: the command line of Manta (talks to the running daemon)

  manta status                       is Manta reachable, and who am I
  manta projects                     list projects
  manta runs [--all]                 list recent runs (--all: every run)
  manta run "<prompt>" [options]     start a run
      --project <name|id>            (default: the only project)
      --flow <name>  --budget <n>  --adapter <id>
      --wait                         follow it until it ends (exit 0 only if done)
  manta show <run>                   a run and its tasks
  manta approvals                    pending approvals
  manta approve <id> | reject <id>   decide an approval
  manta cancel <run>                 stop a run
  manta quota                        plan limits the agents last reported

  --json                             machine-readable output
  MANTA_URL (default http://127.0.0.1:7777), MANTA_TOKEN or the token file in the Manta home.
`;

async function projectOf(conn: Conn, ref: string | undefined): Promise<Project> {
  const all = (await call<Project[]>(conn, "GET", "/api/projects")).filter((p) => !(p as { removed_at?: unknown }).removed_at);
  if (!ref) {
    if (all.length === 1) return all[0]!;
    throw new CliError(all.length ? `several projects: pick one with --project (${all.map((p) => p.name).join(", ")})` : "no project yet: add one in Manta first");
  }
  const hit = all.find((p) => p.id === ref || p.name === ref);
  if (!hit) throw new CliError(`no project "${ref}" (${all.map((p) => p.name).join(", ") || "none"})`);
  return hit;
}

export async function dispatch(conn: Conn, argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      all: { type: "boolean" },
      wait: { type: "boolean" },
      project: { type: "string" },
      flow: { type: "string" },
      budget: { type: "string" },
      adapter: { type: "string" },
      reason: { type: "string" },
    },
  });
  const [cmd, ...rest] = positionals;
  const json = (v: unknown): number => (io.out(JSON.stringify(v, null, 2)), 0);

  switch (cmd) {
    case "status": {
      const projects = await call<Project[]>(conn, "GET", "/api/projects");
      const me = await call<{ role: string }>(conn, "GET", "/api/me").catch(() => ({ role: "owner" }));
      if (values.json) return json({ ok: true, url: conn.url, role: me.role, projects: projects.length });
      io.out(`Manta is up at ${conn.url} (${me.role}); ${projects.length} project${projects.length === 1 ? "" : "s"}.`);
      return 0;
    }
    case "projects": {
      const list = await call<Project[]>(conn, "GET", "/api/projects");
      if (values.json) return json(list);
      for (const p of list) io.out(`${p.name}\t${p.path}`);
      if (!list.length) io.out("No projects yet.");
      return 0;
    }
    case "runs": {
      const list = (await call<Run[]>(conn, "GET", "/api/runs")).filter((r) => r.flow_name !== "chat");
      const shown = values.all ? list : list.slice(0, 15);
      if (values.json) return json(shown);
      for (const r of shown) io.out(`${r.name}\t${r.status}\t${money(r.cost_total)}/${money(r.budget)}\t${clip(r.prompt, 60)}`);
      if (!list.length) io.out("No runs yet.");
      return 0;
    }
    case "run": {
      const prompt = rest.join(" ").trim();
      if (!prompt) throw new CliError('give the prompt: manta run "what the agent should do"');
      const project = await projectOf(conn, values.project);
      const budget = values.budget === undefined ? undefined : Number(values.budget);
      if (budget !== undefined && !(budget > 0)) throw new CliError("--budget must be a positive number");
      const run = await call<Run>(conn, "POST", "/api/runs", {
        project_id: project.id,
        prompt,
        ...(values.flow ? { flow: values.flow } : {}),
        ...(budget !== undefined ? { budget } : {}),
        ...(values.adapter ? { adapter: values.adapter } : {}),
      });
      if (!values.wait) {
        if (values.json) return json(run);
        io.out(`${run.name}\t${run.status}`);
        return 0;
      }
      io.err(`started ${run.name}; waiting (Ctrl+C leaves it running)`);
      const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      let last = "";
      for (;;) {
        const detail = await call<{ run: Run; approvals: Approval[] }>(conn, "GET", `/api/runs/${encodeURIComponent(run.id)}`);
        if (detail.run.status !== last) (last = detail.run.status), io.err(`${run.name}: ${last}`);
        if (detail.run.status === "awaiting_approval") {
          const p = detail.approvals.find((a) => a.status === "pending");
          if (p) io.err(`needs your approval: manta approve ${p.id}   (${clip(p.summary, 80)})`);
        }
        if (TERMINAL.has(detail.run.status)) {
          if (values.json) json(detail.run);
          else io.out(`${run.name}\t${detail.run.status}\t${money(detail.run.cost_total)}`);
          return detail.run.status === "done" || detail.run.status === "pr_opened" ? 0 : 1;
        }
        await sleep(2000);
      }
    }
    case "show": {
      const ref = rest[0];
      if (!ref) throw new CliError("which run? manta show <run>");
      const d = await call<{ run: Run; tasks: Task[]; approvals: Approval[] }>(conn, "GET", `/api/runs/${encodeURIComponent(ref)}`);
      if (values.json) return json(d);
      io.out(`${d.run.name}\t${d.run.status}\t${money(d.run.cost_total)} of ${money(d.run.budget)}`);
      io.out(`prompt: ${clip(d.run.prompt, 200)}`);
      for (const t of d.tasks) io.out(`  ${t.node_id}\t${t.status}${t.attempt > 1 ? ` (attempt ${t.attempt})` : ""}${t.error ? `\t${clip(t.error, 80)}` : t.summary ? `\t${clip(t.summary, 80)}` : ""}`);
      for (const a of d.approvals.filter((x) => x.status === "pending")) io.out(`  needs approval ${a.id}: ${clip(a.summary, 100)}`);
      return 0;
    }
    case "approvals": {
      const list = await call<Approval[]>(conn, "GET", "/api/approvals?status=pending");
      if (values.json) return json(list);
      for (const a of list) io.out(`${a.id}\t${a.action}\t${clip(a.summary, 80)}`);
      if (!list.length) io.out("Nothing waiting for you.");
      return 0;
    }
    case "approve":
    case "reject": {
      const id = rest[0];
      if (!id) throw new CliError(`which approval? manta ${cmd} <id> (see: manta approvals)`);
      const done = await call<Approval>(conn, "POST", `/api/approvals/${encodeURIComponent(id)}/decide`, { decision: cmd === "approve" ? "approved" : "rejected", ...(values.reason ? { reason: values.reason } : {}) });
      if (values.json) return json(done);
      io.out(`${done.id}\t${done.status}`);
      return 0;
    }
    case "cancel": {
      const ref = rest[0];
      if (!ref) throw new CliError("which run? manta cancel <run>");
      const run = await call<Run>(conn, "POST", `/api/runs/${encodeURIComponent(ref)}/cancel`, {});
      if (values.json) return json(run);
      io.out(`${run.name}\t${run.status}`);
      return 0;
    }
    case "quota": {
      const rows = await call<Quota[]>(conn, "GET", "/api/quota");
      if (values.json) return json(rows);
      for (const q of rows) io.out(`${q.adapter}\t${q.window}\t${q.utilization === null ? "?" : `${Math.round(q.utilization)}%`}${q.resets_at ? `\tresets ${q.resets_at}` : ""}${q.exhausted ? "\texhausted" : ""}`);
      if (!rows.length) io.out("No limit reported yet: it appears after an agent has run.");
      return 0;
    }
    case undefined:
    case "help":
      io.out(HELP);
      return 0;
    default:
      throw new CliError(`unknown command "${cmd}"\n\n${HELP}`);
  }
}
