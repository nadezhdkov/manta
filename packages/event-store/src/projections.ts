// Adapted from Navarch (apps/daemon/src/events/projections.ts, MIT, same owner), trimmed to the v1 core.
import type { DatabaseSync } from "node:sqlite";
import {
  canTransitionRun,
  canTransitionTask,
  codename,
  INSTRUCTION_INTERRUPT,
  isTerminalRun,
  PAUSE_INTERRUPT,
  type EventType,
  type MantaEvent,
  type RunStatus,
  type TaskStatus,
} from "@manta/contracts";

/** An event that cannot be applied to the current state (unknown parent, invalid transition). The store rejects it. */
export class ProjectionError extends Error {}

function payloadOf<T extends EventType>(event: MantaEvent): MantaEvent<T>["payload"] {
  return event.payload as MantaEvent<T>["payload"];
}

function runId(event: MantaEvent): string {
  if (!event.run_id) throw new ProjectionError(`${event.type} needs a run_id`);
  return event.run_id;
}

function taskId(event: MantaEvent): string {
  if (!event.task_id) throw new ProjectionError(`${event.type} needs a task_id`);
  return event.task_id;
}

function touchRun(db: DatabaseSync, id: string | null, ts: string): void {
  if (id) db.prepare("UPDATE runs SET updated_at = ? WHERE id = ?").run(ts, id);
}

/**
 * Applies one event to the projection tables. Runs inside the same transaction as the event insert, so an invalid
 * transition rejects the event instead of corrupting state.
 */
export function applyEvent(db: DatabaseSync, event: MantaEvent): void {
  const ts = event.ts;
  switch (event.type) {
    case "project.added": {
      const p = payloadOf<"project.added">(event);
      db.prepare("INSERT INTO projects (id, name, repo, path, added_at) VALUES (?, ?, ?, ?, ?)").run(p.project_id, p.name, p.repo, p.path, ts);
      return;
    }
    case "project.removed": {
      const p = payloadOf<"project.removed">(event);
      const live = db.prepare("SELECT COUNT(*) AS n FROM workspaces WHERE project_id = ? AND deleted_at IS NULL").get(p.project_id) as { n: number };
      if (live.n > 0) throw new ProjectionError(`project ${p.project_id} still has ${live.n} workspace(s)`);
      const info = db.prepare("UPDATE projects SET removed_at = COALESCE(removed_at, ?) WHERE id = ?").run(ts, p.project_id);
      if (info.changes === 0) throw new ProjectionError(`unknown project ${p.project_id}`);
      return;
    }
    case "workspace.created": {
      const p = payloadOf<"workspace.created">(event);
      const project = db.prepare("SELECT removed_at FROM projects WHERE id = ?").get(p.project_id) as { removed_at: string | null } | undefined;
      if (!project || project.removed_at) throw new ProjectionError(`unknown or removed project ${p.project_id}`);
      db.prepare("INSERT INTO workspaces (id, project_id, name, kind, path, branch, base_commit, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
        p.workspace_id,
        p.project_id,
        p.name,
        p.kind,
        p.path,
        p.branch ?? null,
        p.base_commit ?? null,
        ts,
      );
      return;
    }
    case "workspace.deleted": {
      const p = payloadOf<"workspace.deleted">(event);
      const row = db.prepare("SELECT deleted_at FROM workspaces WHERE id = ?").get(p.workspace_id) as { deleted_at: string | null } | undefined;
      if (!row || row.deleted_at) throw new ProjectionError(`unknown or deleted workspace ${p.workspace_id}`);
      const active = db.prepare("SELECT status FROM runs WHERE workspace_id = ?").all(p.workspace_id) as { status: RunStatus }[];
      if (active.some((r) => !isTerminalRun(r.status))) throw new ProjectionError(`workspace ${p.workspace_id} still has an unfinished run`);
      db.prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?").run(ts, p.workspace_id);
      return;
    }
    case "workspace.handoff": {
      const p = payloadOf<"workspace.handoff">(event);
      const info = db.prepare("UPDATE workspaces SET holder = ? WHERE id = ? AND deleted_at IS NULL").run(p.to === "human" ? "human" : "agent", p.workspace_id);
      if (info.changes === 0) throw new ProjectionError(`unknown or deleted workspace ${p.workspace_id}`);
      return;
    }
    case "run.created": {
      const p = payloadOf<"run.created">(event);
      const ws = db.prepare("SELECT deleted_at FROM workspaces WHERE id = ?").get(p.workspace_id) as { deleted_at: string | null } | undefined;
      if (!ws || ws.deleted_at) throw new ProjectionError(`unknown or deleted workspace ${p.workspace_id}`);
      const id = runId(event);
      db.prepare(
        `INSERT INTO runs (id, name, status, workspace_id, prompt, budget, adapter, profile, allow_commands, setup_commands, model, flow_name, flow_version, autonomy_level, protected_paths, created_at, updated_at)
         VALUES (?, ?, 'created', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        p.name ?? codename(id),
        p.workspace_id,
        p.prompt,
        p.budget,
        p.adapter,
        p.profile,
        JSON.stringify(p.allow_commands),
        JSON.stringify(p.setup_commands ?? []),
        p.model ?? null,
        p.flow_name ?? null,
        p.flow_version ?? null,
        p.autonomy_level ?? null,
        JSON.stringify(p.protected_paths ?? []),
        ts,
        ts,
      );
      return;
    }
    case "run.status_changed": {
      const p = payloadOf<"run.status_changed">(event);
      const id = runId(event);
      const row = db.prepare("SELECT status FROM runs WHERE id = ?").get(id) as { status: RunStatus } | undefined;
      if (!row) throw new ProjectionError(`unknown run ${id}`);
      if (row.status !== p.from || !canTransitionRun(p.from, p.to)) {
        throw new ProjectionError(`invalid run transition ${row.status} -> ${p.to} (event says from ${p.from})`);
      }
      db.prepare("UPDATE runs SET status = ?, updated_at = ?, ended_at = ? WHERE id = ?").run(p.to, ts, isTerminalRun(p.to) ? ts : null, id);
      return;
    }
    case "task.created": {
      const p = payloadOf<"task.created">(event);
      const rid = runId(event);
      if (!db.prepare("SELECT 1 FROM runs WHERE id = ?").get(rid)) throw new ProjectionError(`unknown run ${rid}`);
      db.prepare(
        `INSERT INTO tasks (id, run_id, node_id, type, status, max_attempts, profile, adapter, iteration, stage, uses, inputs, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        taskId(event),
        rid,
        p.node_id,
        p.type,
        p.max_attempts,
        p.profile,
        p.adapter,
        p.iteration ?? 1,
        p.stage ?? null,
        p.uses ?? null,
        p.inputs ? JSON.stringify(p.inputs) : null,
        ts,
      );
      touchRun(db, event.run_id, ts);
      return;
    }
    case "task.status_changed": {
      const p = payloadOf<"task.status_changed">(event);
      const id = taskId(event);
      const row = db.prepare("SELECT status FROM tasks WHERE id = ?").get(id) as { status: TaskStatus } | undefined;
      if (!row) throw new ProjectionError(`unknown task ${id}`);
      if (row.status !== p.from || !canTransitionTask(p.from, p.to)) {
        throw new ProjectionError(`invalid task transition ${row.status} -> ${p.to} (event says from ${p.from})`);
      }
      db.prepare(
        `UPDATE tasks SET status = ?, attempt = ?, error = ?, not_before = ?,
           rate_limit_waits = rate_limit_waits + ?, instruction_interrupts = instruction_interrupts + ?, updated_at = ? WHERE id = ?`,
      ).run(
        p.to,
        p.attempt,
        p.error ? `${p.error.kind}: ${p.error.message}` : null,
        p.not_before ?? null,
        p.not_before ? 1 : 0,
        p.from === "interrupted" && p.to === "ready" && (p.reason === INSTRUCTION_INTERRUPT || p.reason === PAUSE_INTERRUPT) ? 1 : 0,
        ts,
        id,
      );
      touchRun(db, event.run_id, ts);
      return;
    }
    case "task.progress": {
      const p = payloadOf<"task.progress">(event);
      db.prepare("UPDATE tasks SET last_activity = ?, updated_at = ? WHERE id = ?").run(p.message, ts, taskId(event));
      return;
    }
    case "task.resume_token": {
      const p = payloadOf<"task.resume_token">(event);
      db.prepare("UPDATE tasks SET resume_token = ?, updated_at = ? WHERE id = ?").run(p.token, ts, taskId(event));
      return;
    }
    case "task.completed": {
      const p = payloadOf<"task.completed">(event);
      db.prepare("UPDATE tasks SET summary = ?, outputs = ?, updated_at = ? WHERE id = ?").run(p.summary, p.outputs ? JSON.stringify(p.outputs) : null, ts, taskId(event));
      return;
    }
    case "model.call.completed": {
      const p = payloadOf<"model.call.completed">(event);
      // Budgets count billed use only; plan use keeps its API-equivalent figure apart.
      const billing = p.billing ?? "metered";
      const taskColumn = billing === "plan" ? "plan_cost" : "cost";
      const runColumn = billing === "plan" ? "plan_cost" : "cost_total";
      db.prepare(`UPDATE tasks SET ${taskColumn} = ${taskColumn} + ? WHERE id = ?`).run(p.cost, taskId(event));
      db.prepare(`UPDATE runs SET ${runColumn} = ${runColumn} + ?, updated_at = ? WHERE id = ?`).run(p.cost, ts, runId(event));
      db.prepare(
        "INSERT INTO usage (seq, ts, run_id, task_id, model, billing, tokens_in, tokens_out, cached_tokens, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(event.seq, ts, event.run_id, event.task_id, p.model, billing, p.tokens_in, p.tokens_out, p.cached_tokens, p.cost);
      return;
    }
    case "approval.requested": {
      const p = payloadOf<"approval.requested">(event);
      db.prepare(
        `INSERT INTO approvals (id, run_id, task_id, action, resource, reason, summary, status, choices, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      ).run(p.approval_id, runId(event), taskId(event), p.action, p.resource, p.reason, p.summary, p.choices ? JSON.stringify(p.choices) : null, ts);
      return;
    }
    case "approval.decided": {
      const p = payloadOf<"approval.decided">(event);
      const row = db.prepare("SELECT status, choices FROM approvals WHERE id = ?").get(p.approval_id) as { status: string; choices: string | null } | undefined;
      if (!row) throw new ProjectionError(`unknown approval ${p.approval_id}`);
      if (row.status !== "pending") throw new ProjectionError(`approval ${p.approval_id} is already ${row.status}`);
      if (p.choice !== undefined && !(row.choices && (JSON.parse(row.choices) as string[]).includes(p.choice))) {
        throw new ProjectionError(`choice "${p.choice}" is not one of approval ${p.approval_id}'s choices`);
      }
      db.prepare("UPDATE approvals SET status = ?, decision_reason = ?, choice = ?, decided_at = ? WHERE id = ?").run(p.decision, p.reason ?? null, p.choice ?? null, ts, p.approval_id);
      return;
    }
    case "agent.quota": {
      const p = payloadOf<"agent.quota">(event);
      db.prepare(
        `INSERT INTO agent_quota (adapter, window, utilization, resets_at, exhausted, seen_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(adapter, window) DO UPDATE SET utilization = excluded.utilization, resets_at = excluded.resets_at, exhausted = excluded.exhausted, seen_at = excluded.seen_at`,
      ).run(p.adapter, p.window, p.utilization ?? null, p.resets_at ?? null, p.exhausted ? 1 : 0, ts);
      return;
    }
    case "device.pairing_opened":
      return; // audit only
    case "device.paired": {
      const p = payloadOf<"device.paired">(event);
      db.prepare("INSERT INTO devices (id, name, token_hash, paired_at, kind) VALUES (?, ?, ?, ?, ?)").run(p.device_id, p.name, p.token_hash, ts, p.kind ?? "phone");
      return;
    }
    case "device.grants_changed": {
      const p = payloadOf<"device.grants_changed">(event);
      const info = db.prepare("UPDATE devices SET terminal = ?, edit = COALESCE(?, edit) WHERE id = ? AND revoked_at IS NULL").run(p.terminal ? 1 : 0, p.edit === undefined ? null : p.edit ? 1 : 0, p.device_id);
      if (info.changes === 0) throw new ProjectionError(`unknown or revoked device ${p.device_id}`);
      return;
    }
    case "device.push_subscribed": {
      const p = payloadOf<"device.push_subscribed">(event);
      const live = db.prepare("SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NULL").get(p.device_id);
      if (!live) throw new ProjectionError(`unknown or revoked device ${p.device_id}`);
      db.prepare("INSERT OR REPLACE INTO push_subs (device_id, endpoint, p256dh, auth, approval, done, failed, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(p.device_id, p.endpoint, p.p256dh, p.auth, p.approval ? 1 : 0, p.done ? 1 : 0, p.failed ? 1 : 0, ts);
      return;
    }
    case "device.push_unsubscribed": {
      const p = payloadOf<"device.push_unsubscribed">(event);
      db.prepare("DELETE FROM push_subs WHERE device_id = ?").run(p.device_id);
      return;
    }
    case "notification.sent":
      return; // audit only
    case "flow.draft_saved": {
      const p = payloadOf<"flow.draft_saved">(event);
      const row = db.prepare("SELECT revision FROM flow_drafts WHERE name = ?").get(p.name) as { revision: number } | undefined;
      if (p.revision !== (row?.revision ?? 0) + 1) throw new ProjectionError(`draft ${p.name} is at revision ${row?.revision ?? 0}, not ${p.revision - 1}`);
      db.prepare("INSERT OR REPLACE INTO flow_drafts (name, yaml, revision, updated_at) VALUES (?, ?, ?, ?)").run(p.name, p.yaml, p.revision, ts);
      return;
    }
    case "flow.draft_discarded": {
      const p = payloadOf<"flow.draft_discarded">(event);
      if (db.prepare("DELETE FROM flow_drafts WHERE name = ?").run(p.name).changes === 0) throw new ProjectionError(`no draft of ${p.name}`);
      return;
    }
    case "flow.published": {
      const p = payloadOf<"flow.published">(event);
      const last = db.prepare("SELECT MAX(version) AS v FROM flow_versions WHERE name = ?").get(p.name) as { v: number | null };
      if (p.version !== (last.v ?? 0) + 1) throw new ProjectionError(`flow ${p.name} is at version ${last.v ?? 0}, not ${p.version - 1}`);
      db.prepare("INSERT INTO flow_versions (name, version, yaml, published_at) VALUES (?, ?, ?, ?)").run(p.name, p.version, p.yaml, ts);
      db.prepare("DELETE FROM flow_drafts WHERE name = ?").run(p.name);
      return;
    }
    case "device.revoked": {
      const p = payloadOf<"device.revoked">(event);
      db.prepare("DELETE FROM push_subs WHERE device_id = ?").run(p.device_id);
      const info = db.prepare("UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(ts, p.device_id);
      if (info.changes === 0) throw new ProjectionError(`unknown device ${p.device_id}`);
      return;
    }
    case "code.opened":
    case "code.closed":
    case "terminal.opened":
    case "lsp.started":
    case "lsp.stopped":
    case "terminal.closed":
    case "github.pr_opened":
    case "workspace.committed":
      return; // audit only
    case "workspace.file_edited":
    case "workspace.file_created":
    case "workspace.file_renamed":
    case "workspace.file_deleted":
    case "policy.denied":
    case "team.member_finished":
      // Recorded for the audit trail only; no projection.
      return;
    default: {
      const unhandled: never = event;
      throw new ProjectionError(`no projection for ${(unhandled as MantaEvent).type}`);
    }
  }
}
