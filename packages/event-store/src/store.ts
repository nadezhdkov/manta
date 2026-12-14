// Adapted from Navarch (apps/daemon/src/events/store.ts, MIT, same owner), trimmed to the v1 core.
import { DatabaseSync } from "node:sqlite";
import {
  EVENT_SCHEMA_VERSION,
  newId,
  parsePayload,
  redactDeep,
  type MantaEvent,
  type NewEvent,
  type RunStatus,
  type TaskStatus,
} from "@manta/contracts";
import { chainHash, chainTip, verifyChain, type ChainReport } from "./chain.ts";
import { applyEvent } from "./projections.ts";
import { dropProjections, eventsTable, PROJECTION_VERSION, projectionTables, runPromptsTable } from "./schema.ts";

export type EventListener = (event: MantaEvent) => void;

type Row = Record<string, unknown>;

/** A paired phone. The token is never stored, only its hash. */
/** `terminal`, `edit`: what the owner let this phone do beyond the default, terminals and file edits (off by default). */
/** A phone's notification subscription: where the push service delivers, and which events it wants. */
export type FlowDraftRecord = { name: string; yaml: string; revision: number; updated_at: string };
export type FlowVersionRecord = { name: string; version: number; yaml: string; published_at: string };
export type PushSubRecord = { device_id: string; endpoint: string; p256dh: string; auth: string; approval: boolean; done: boolean; failed: boolean };
export type DeviceRecord = { id: string; name: string; paired_at: string; revoked_at: string | null; terminal: boolean; edit: boolean; kind: "phone" | "agent" };
export type ProjectRecord = { id: string; name: string; repo: string | null; path: string; added_at: string; removed_at: string | null };
export type WorkspaceRecord = {
  id: string;
  project_id: string;
  name: string;
  kind: "worktree" | "folder";
  path: string;
  branch: string | null;
  base_commit: string | null;
  /** Who has control: the agent (default) or the human after a hand-off. */
  holder: "agent" | "human";
  created_at: string;
  deleted_at: string | null;
};
export type RunRecord = {
  id: string;
  name: string;
  status: RunStatus;
  workspace_id: string;
  prompt: string;
  budget: number;
  cost_total: number;
  plan_cost: number;
  adapter: string;
  profile: string;
  allow_commands: string[];
  setup_commands: string[];
  model: string | null;
  flow_name: string | null;
  flow_version: number | null;
  autonomy_level: number | null;
  protected_paths: string[];
  created_at: string;
  updated_at: string;
  ended_at: string | null;
};
export type TaskRecord = {
  id: string;
  run_id: string;
  node_id: string;
  type: string;
  status: TaskStatus;
  attempt: number;
  max_attempts: number;
  profile: string;
  adapter: string;
  cost: number;
  plan_cost: number;
  summary: string | null;
  error: string | null;
  not_before: string | null;
  /** How many times the task waited for a plan limit to reset. */
  rate_limit_waits: number;
  iteration: number;
  stage: string | null;
  uses: string | null;
  last_activity: string | null;
  /** Inputs the task was created with, rendered as text for the agent's prompt. */
  inputs: Record<string, string> | null;
  /** What later nodes read as `nodes.<id>.outputs`; set when the task completed. */
  outputs: Record<string, unknown> | null;
  /** The agent session an earlier attempt opened, to resume. */
  resume_token: string | null;
  updated_at: string;
};
export type ApprovalRecord = {
  id: string;
  run_id: string;
  task_id: string;
  action: string;
  resource: string;
  reason: string;
  summary: string;
  status: "pending" | "approved" | "rejected";
  decision_reason: string | null;
  choices: string[] | null;
  choice: string | null;
  created_at: string;
  decided_at: string | null;
};

const json = <T>(value: unknown): T => JSON.parse(String(value)) as T;
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const jsonOrNull = <T>(v: unknown): T | null => (v === null || v === undefined ? null : json<T>(v));

/**
 * The event store: events are validated, written, hash-chained and projected in one transaction, and published to
 * listeners only after the commit. Projections are derived data and can be rebuilt from the log at any time.
 */
export class EventStore {
  readonly db: DatabaseSync;
  private readonly listeners = new Set<EventListener>();
  /** Where event timestamps come from; tests drive it to make time-based services deterministic. */
  private readonly clock: () => Date;

  constructor(path: string, opts: { now?: () => Date } = {}) {
    this.clock = opts.now ?? (() => new Date());
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
    this.db.exec(eventsTable);
    this.db.exec(runPromptsTable);
    const version = Number((this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (version === PROJECTION_VERSION) {
      this.db.exec(projectionTables);
    } else {
      // A new database, or projections from another version: derive them again from the log.
      this.rebuildProjections();
      this.db.exec(`PRAGMA user_version = ${PROJECTION_VERSION}`);
    }
  }

  close(): void {
    this.listeners.clear();
    this.db.close();
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The run's prompt as written, when the log holds a masked one (ADR 0017). */
  rawPrompt(runId: string): string | undefined {
    return (this.db.prepare("SELECT prompt FROM run_prompts WHERE run_id = ?").get(runId) as { prompt: string } | undefined)?.prompt;
  }

  setRawPrompt(runId: string, prompt: string): void {
    this.db.prepare("INSERT OR REPLACE INTO run_prompts (run_id, prompt) VALUES (?, ?)").run(runId, prompt);
  }

  dropRawPrompt(runId: string): void {
    this.db.prepare("DELETE FROM run_prompts WHERE run_id = ?").run(runId);
  }

  /** Appends events atomically; throws (and writes nothing) if any is invalid or cannot be applied. */
  append(events: NewEvent[]): MantaEvent[] {
    const stored: MantaEvent[] = [];
    const insert = this.db.prepare(
      "INSERT INTO events (id, ts, type, run_id, task_id, actor, payload, schema_version, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let tip = chainTip(this.db);
      for (const e of events) {
        // Secrets never reach the log, whoever appends (ADR 0017): masked before the hash is taken and before listeners see it.
        const payload = redactDeep(parsePayload(e.type, e.payload));
        const id = newId("evt");
        const ts = this.clock().toISOString();
        const actorJson = JSON.stringify(e.actor);
        const payloadJson = JSON.stringify(payload);
        tip = chainHash(tip, { id, ts, type: e.type, run_id: e.run_id, task_id: e.task_id, actor: actorJson, payload: payloadJson, schema_version: EVENT_SCHEMA_VERSION });
        const info = insert.run(id, ts, e.type, e.run_id, e.task_id, actorJson, payloadJson, EVENT_SCHEMA_VERSION, tip);
        const event = {
          id,
          seq: Number(info.lastInsertRowid),
          ts,
          type: e.type,
          run_id: e.run_id,
          task_id: e.task_id,
          actor: e.actor,
          payload,
          schema_version: EVENT_SCHEMA_VERSION,
        } as MantaEvent;
        applyEvent(this.db, event);
        stored.push(event);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    for (const event of stored) {
      for (const listener of this.listeners) {
        try {
          listener(event);
        } catch {
          // A failing subscriber must not affect the writer or other subscribers.
        }
      }
    }
    return stored;
  }

  events(filter: { runId?: string; afterSeq?: number; limit?: number } = {}): MantaEvent[] {
    const rows = filter.runId
      ? this.db.prepare("SELECT * FROM events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(filter.runId, filter.afterSeq ?? 0, filter.limit ?? 10_000)
      : this.db.prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?").all(filter.afterSeq ?? 0, filter.limit ?? 10_000);
    return rows.map(rowToEvent);
  }

  /** The latest events of one type, newest first. */
  eventsOfType(type: string, limit = 20): MantaEvent[] {
    return this.db.prepare("SELECT * FROM events WHERE type = ? ORDER BY seq DESC LIMIT ?").all(type, limit).map(rowToEvent);
  }

  /** Whether the log has an event whose hash is `hash` (a head the owner kept earlier). */
  hasHash(hash: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM events WHERE hash = ? LIMIT 1").get(hash);
  }

  /** Recomputes the hash chain of the whole log. */
  verifyChain(): ChainReport {
    return verifyChain(this.db);
  }

  /** Rebuilds every projection from the event log (replay). */
  rebuildProjections(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(dropProjections);
      this.db.exec(projectionTables);
      for (const row of this.db.prepare("SELECT * FROM events ORDER BY seq").all()) applyEvent(this.db, rowToEvent(row));
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  // --- projection queries ---

  /** Registered projects, oldest first; removed ones only with `withRemoved`. */
  listProjects(withRemoved = false): ProjectRecord[] {
    const rows = this.db.prepare(`SELECT * FROM projects ${withRemoved ? "" : "WHERE removed_at IS NULL"} ORDER BY added_at, rowid`).all();
    return rows.map(toProject);
  }

  getProject(id: string): ProjectRecord | undefined {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
    return row ? toProject(row) : undefined;
  }

  /** Paired devices, oldest first; revoked ones only with `withRevoked`. */
  listDevices(withRevoked = false): DeviceRecord[] {
    return this.db
      .prepare(`SELECT id, name, paired_at, revoked_at, terminal, edit, kind FROM devices ${withRevoked ? "" : "WHERE revoked_at IS NULL"} ORDER BY paired_at, rowid`)
      .all()
      .map(toDevice);
  }

  getDevice(id: string): DeviceRecord | undefined {
    const row = this.db.prepare("SELECT id, name, paired_at, revoked_at, terminal, edit, kind FROM devices WHERE id = ?").get(id);
    return row ? toDevice(row) : undefined;
  }

  // --- Flow Studio: the owner's Flows (ADR 0015) ---

  getFlowDraft(name: string): FlowDraftRecord | undefined {
    const row = this.db.prepare("SELECT name, yaml, revision, updated_at FROM flow_drafts WHERE name = ?").get(name);
    return row ? toDraft(row) : undefined;
  }

  listFlowDrafts(): FlowDraftRecord[] {
    return this.db.prepare("SELECT name, yaml, revision, updated_at FROM flow_drafts ORDER BY name").all().map(toDraft);
  }

  /** The published versions of one Flow, oldest first (without the text). */
  listFlowVersions(name: string): { version: number; published_at: string }[] {
    return this.db.prepare("SELECT version, published_at FROM flow_versions WHERE name = ? ORDER BY version").all(name).map((r) => ({ version: Number(r.version), published_at: String(r.published_at) }));
  }

  /** One version of a Flow, or the latest when `version` is not given. */
  getFlowVersion(name: string, version?: number): FlowVersionRecord | undefined {
    const row = version === undefined
      ? this.db.prepare("SELECT name, version, yaml, published_at FROM flow_versions WHERE name = ? ORDER BY version DESC LIMIT 1").get(name)
      : this.db.prepare("SELECT name, version, yaml, published_at FROM flow_versions WHERE name = ? AND version = ?").get(name, version);
    return row ? { name: String(row.name), version: Number(row.version), yaml: String(row.yaml), published_at: String(row.published_at) } : undefined;
  }

  /** The latest version of every published Flow. */
  listPublishedFlows(): FlowVersionRecord[] {
    return this.db.prepare("SELECT f.name, f.version, f.yaml, f.published_at FROM flow_versions f WHERE f.version = (SELECT MAX(version) FROM flow_versions WHERE name = f.name) ORDER BY f.name").all()
      .map((row) => ({ name: String(row.name), version: Number(row.version), yaml: String(row.yaml), published_at: String(row.published_at) }));
  }

  getPushSub(deviceId: string): PushSubRecord | undefined {
    const row = this.db.prepare("SELECT device_id, endpoint, p256dh, auth, approval, done, failed FROM push_subs WHERE device_id = ?").get(deviceId);
    return row ? toPushSub(row) : undefined;
  }

  listPushSubs(): PushSubRecord[] {
    return this.db.prepare("SELECT device_id, endpoint, p256dh, auth, approval, done, failed FROM push_subs ORDER BY updated_at, rowid").all().map(toPushSub);
  }

  /** The live (not revoked) device whose token hashes to `tokenHash`. */
  deviceByTokenHash(tokenHash: string): DeviceRecord | undefined {
    const row = this.db.prepare("SELECT id, name, paired_at, revoked_at, terminal, edit, kind FROM devices WHERE token_hash = ? AND revoked_at IS NULL").get(tokenHash);
    return row ? toDevice(row) : undefined;
  }

  /** A project's workspaces, oldest first; deleted ones only with `withDeleted`. */
  listWorkspaces(projectId?: string, withDeleted = false): WorkspaceRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM workspaces WHERE (? IS NULL OR project_id = ?) ${withDeleted ? "" : "AND deleted_at IS NULL"} ORDER BY created_at, rowid`)
      .all(projectId ?? null, projectId ?? null);
    return rows.map(toWorkspace);
  }

  getWorkspace(id: string): WorkspaceRecord | undefined {
    const row = this.db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id);
    return row ? toWorkspace(row) : undefined;
  }

  /** Newest first. */
  listRuns(limit = 50): RunRecord[] {
    return this.db.prepare("SELECT * FROM runs ORDER BY created_at DESC, id DESC LIMIT ?").all(limit).map(toRun);
  }

  /** A run by id or codename. */
  getRun(ref: string): RunRecord | undefined {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ? OR name = ? LIMIT 1").get(ref, ref);
    return row ? toRun(row) : undefined;
  }

  /** The runs of a workspace, newest first. */
  runsOfWorkspace(workspaceId: string): RunRecord[] {
    return this.db.prepare("SELECT * FROM runs WHERE workspace_id = ? ORDER BY created_at DESC, id DESC").all(workspaceId).map(toRun);
  }

  tasksOfRun(runId: string): TaskRecord[] {
    return this.db.prepare("SELECT * FROM tasks WHERE run_id = ? ORDER BY rowid").all(runId).map(toTask);
  }

  getTask(id: string): TaskRecord | undefined {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    return row ? toTask(row) : undefined;
  }

  tasksWithStatus(status: TaskStatus): TaskRecord[] {
    return this.db.prepare("SELECT * FROM tasks WHERE status = ? ORDER BY rowid").all(status).map(toTask);
  }

  listApprovals(status?: ApprovalRecord["status"]): ApprovalRecord[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM approvals WHERE status = ? ORDER BY created_at, rowid").all(status)
      : this.db.prepare("SELECT * FROM approvals ORDER BY created_at, rowid").all();
    return rows.map(toApproval);
  }

  getApproval(id: string): ApprovalRecord | undefined {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    return row ? toApproval(row) : undefined;
  }

  /** Whether a task has an approved approval, optionally for one action. */
  taskApproved(taskId: string, action?: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM approvals WHERE task_id = ? AND status = 'approved' AND (? IS NULL OR action = ?) LIMIT 1").get(taskId, action ?? null, action ?? null);
  }

  /** The last plan-limit reading each agent reported, per window (only as fresh as the last run that reported it). */
  listQuota(): { adapter: string; window: string; utilization: number | null; resets_at: string | null; exhausted: boolean; seen_at: string }[] {
    const rows = this.db.prepare("SELECT adapter, window, utilization, resets_at, exhausted, seen_at FROM agent_quota ORDER BY adapter, window").all() as {
      adapter: string; window: string; utilization: number | null; resets_at: string | null; exhausted: number; seen_at: string;
    }[];
    return rows.map((r) => ({ ...r, exhausted: r.exhausted === 1 }));
  }

  /** Billed (`metered`) and plan-equivalent cost since an ISO time, or in total. */
  usageTotals(since: string | null = null): { billed: number; plan: number; calls: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN billing = 'plan' THEN 0 ELSE cost END), 0) AS billed,
                COALESCE(SUM(CASE WHEN billing = 'plan' THEN cost ELSE 0 END), 0) AS plan, COUNT(*) AS calls
         FROM usage WHERE (? IS NULL OR ts >= ?)`,
      )
      .get(since, since) as { billed: number; plan: number; calls: number };
    return { billed: Number(row.billed), plan: Number(row.plan), calls: Number(row.calls) };
  }

  /**
   * Model use over the last `days` days (UTC, today included), for the Overview page: one entry per day, zeros filled in,
   * the totals, and the use per model. `billed` is what `metered` use cost; `plan` is the API-equivalent of plan use.
   */
  usageOverview(days: number, now: Date = new Date()): UsageOverview {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1)));
    const since = start.toISOString();
    const rows = this.db
      .prepare(
        `SELECT substr(ts, 1, 10) AS day, COUNT(*) AS calls, SUM(tokens_in) AS tin, SUM(tokens_out) AS tout, SUM(cached_tokens) AS cached,
                SUM(CASE WHEN billing = 'plan' THEN 0 ELSE cost END) AS billed, SUM(CASE WHEN billing = 'plan' THEN cost ELSE 0 END) AS plan
         FROM usage WHERE ts >= ? GROUP BY day`,
      )
      .all(since) as Row[];
    const byDay = new Map(rows.map((r) => [String(r.day), r]));
    const daily: UsageDay[] = [];
    for (let i = 0; i < days; i++) {
      const day = new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      const r = byDay.get(day);
      daily.push({ day, calls: Number(r?.calls ?? 0), tokens_in: Number(r?.tin ?? 0), tokens_out: Number(r?.tout ?? 0), cached_tokens: Number(r?.cached ?? 0), billed: Number(r?.billed ?? 0), plan: Number(r?.plan ?? 0) });
    }
    const models = (
      this.db
        .prepare(
          `SELECT model, COUNT(*) AS calls, SUM(tokens_in + tokens_out) AS tokens,
                  SUM(CASE WHEN billing = 'plan' THEN 0 ELSE cost END) AS billed, SUM(CASE WHEN billing = 'plan' THEN cost ELSE 0 END) AS plan
           FROM usage WHERE ts >= ? GROUP BY model ORDER BY tokens DESC, model LIMIT 12`,
        )
        .all(since) as Row[]
    ).map((r) => ({ model: String(r.model), calls: Number(r.calls), tokens: Number(r.tokens), billed: Number(r.billed), plan: Number(r.plan) }));
    const sum = (f: (d: UsageDay) => number): number => daily.reduce((n, d) => n + f(d), 0);
    return { days, daily, models, totals: { calls: sum((d) => d.calls), tokens_in: sum((d) => d.tokens_in), tokens_out: sum((d) => d.tokens_out), cached_tokens: sum((d) => d.cached_tokens), billed: sum((d) => d.billed), plan: sum((d) => d.plan) } };
  }
}

export type UsageDay = { day: string; calls: number; tokens_in: number; tokens_out: number; cached_tokens: number; billed: number; plan: number };
export type UsageOverview = {
  days: number;
  daily: UsageDay[];
  models: { model: string; calls: number; tokens: number; billed: number; plan: number }[];
  totals: { calls: number; tokens_in: number; tokens_out: number; cached_tokens: number; billed: number; plan: number };
};

function rowToEvent(row: Row): MantaEvent {
  return {
    id: String(row.id),
    seq: Number(row.seq),
    ts: String(row.ts),
    type: row.type,
    run_id: str(row.run_id),
    task_id: str(row.task_id),
    actor: json(row.actor),
    payload: json(row.payload),
    schema_version: EVENT_SCHEMA_VERSION,
  } as MantaEvent;
}

const toPushSub = (r: Row): PushSubRecord => ({ device_id: String(r.device_id), endpoint: String(r.endpoint), p256dh: String(r.p256dh), auth: String(r.auth), approval: Number(r.approval) === 1, done: Number(r.done) === 1, failed: Number(r.failed) === 1 });

const toDevice = (r: Row): DeviceRecord => ({ id: String(r.id), name: String(r.name), paired_at: String(r.paired_at), revoked_at: str(r.revoked_at), terminal: Number(r.terminal) === 1, edit: Number(r.edit) === 1, kind: r.kind === "agent" ? "agent" : "phone" });

const toProject = (r: Row): ProjectRecord => ({ id: String(r.id), name: String(r.name), repo: str(r.repo), path: String(r.path), added_at: String(r.added_at), removed_at: str(r.removed_at) });

const toWorkspace = (r: Row): WorkspaceRecord => ({
  id: String(r.id),
  project_id: String(r.project_id),
  name: String(r.name),
  kind: String(r.kind) as WorkspaceRecord["kind"],
  path: String(r.path),
  branch: str(r.branch),
  base_commit: str(r.base_commit),
  holder: String(r.holder) as WorkspaceRecord["holder"],
  created_at: String(r.created_at),
  deleted_at: str(r.deleted_at),
});

const toDraft = (r: Row): FlowDraftRecord => ({ name: String(r.name), yaml: String(r.yaml), revision: Number(r.revision), updated_at: String(r.updated_at) });

const toRun = (r: Row): RunRecord => ({
  id: String(r.id),
  name: String(r.name),
  status: String(r.status) as RunStatus,
  workspace_id: String(r.workspace_id),
  prompt: String(r.prompt),
  budget: Number(r.budget),
  cost_total: Number(r.cost_total),
  plan_cost: Number(r.plan_cost),
  adapter: String(r.adapter),
  profile: String(r.profile),
  allow_commands: json(r.allow_commands),
  setup_commands: json(r.setup_commands),
  model: str(r.model),
  flow_name: str(r.flow_name),
  flow_version: r.flow_version === null || r.flow_version === undefined ? null : Number(r.flow_version),
  autonomy_level: r.autonomy_level === null ? null : Number(r.autonomy_level),
  protected_paths: json(r.protected_paths),
  created_at: String(r.created_at),
  updated_at: String(r.updated_at),
  ended_at: str(r.ended_at),
});

const toTask = (r: Row): TaskRecord => ({
  id: String(r.id),
  run_id: String(r.run_id),
  node_id: String(r.node_id),
  type: String(r.type),
  status: String(r.status) as TaskStatus,
  attempt: Number(r.attempt),
  max_attempts: Number(r.max_attempts),
  profile: String(r.profile),
  adapter: String(r.adapter),
  cost: Number(r.cost),
  plan_cost: Number(r.plan_cost),
  summary: str(r.summary),
  error: str(r.error),
  not_before: str(r.not_before),
  rate_limit_waits: Number(r.rate_limit_waits ?? 0),
  iteration: Number(r.iteration),
  stage: str(r.stage),
  uses: str(r.uses),
  last_activity: str(r.last_activity),
  inputs: jsonOrNull<Record<string, string>>(r.inputs),
  outputs: jsonOrNull<Record<string, unknown>>(r.outputs),
  resume_token: str(r.resume_token),
  updated_at: String(r.updated_at),
});

const toApproval = (r: Row): ApprovalRecord => ({
  id: String(r.id),
  run_id: String(r.run_id),
  task_id: String(r.task_id),
  action: String(r.action),
  resource: String(r.resource),
  reason: String(r.reason),
  summary: String(r.summary),
  status: String(r.status) as ApprovalRecord["status"],
  decision_reason: str(r.decision_reason),
  choices: r.choices === null ? null : json<string[]>(r.choices),
  choice: str(r.choice),
  created_at: String(r.created_at),
  decided_at: str(r.decided_at),
});
