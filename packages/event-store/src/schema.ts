// Adapted from Navarch (apps/daemon/src/events/schema.ts, MIT, same owner), trimmed to the v1 core.

/** Bump when a projection table changes: the store rebuilds every projection from the log on the next open. */
export const PROJECTION_VERSION = 9;

/** The append-only event log, with its hash chain. Always created with the hash column: Manta has no unhashed legacy. */
export const eventsTable = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  run_id TEXT,
  task_id TEXT,
  actor TEXT NOT NULL,
  payload TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run ON events(run_id, seq);
CREATE INDEX IF NOT EXISTS events_type ON events(type, seq);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`;

/**
 * The prompt of a run exactly as the owner wrote it, kept only when the event log had to mask something in it (ADR 0017). Not a
 * projection: nothing rebuilds it, so it is not dropped with them. The agent gets this text; everything that is shown or logged gets
 * the masked one. A row lives until its run ends.
 */
export const runPromptsTable = `
CREATE TABLE IF NOT EXISTS run_prompts (
  run_id TEXT PRIMARY KEY,
  prompt TEXT NOT NULL
);
`;

/** Derived tables: every row can be rebuilt by replaying the log. */
export const projectionTables = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo TEXT,
  path TEXT NOT NULL,
  added_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  branch TEXT,
  base_commit TEXT,
  holder TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS workspaces_project ON workspaces(project_id);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  budget REAL NOT NULL,
  cost_total REAL NOT NULL DEFAULT 0,
  plan_cost REAL NOT NULL DEFAULT 0,
  adapter TEXT NOT NULL,
  profile TEXT NOT NULL,
  allow_commands TEXT NOT NULL,
  setup_commands TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  flow_name TEXT,
  flow_version INTEGER,
  autonomy_level INTEGER,
  protected_paths TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS runs_name ON runs(name);
CREATE INDEX IF NOT EXISTS runs_workspace ON runs(workspace_id);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  profile TEXT NOT NULL,
  adapter TEXT NOT NULL,
  cost REAL NOT NULL DEFAULT 0,
  plan_cost REAL NOT NULL DEFAULT 0,
  summary TEXT,
  error TEXT,
  not_before TEXT,
  rate_limit_waits INTEGER NOT NULL DEFAULT 0,
  instruction_interrupts INTEGER NOT NULL DEFAULT 0,
  last_activity TEXT,
  iteration INTEGER NOT NULL DEFAULT 1,
  stage TEXT,
  uses TEXT,
  inputs TEXT,
  outputs TEXT,
  resume_token TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_run ON tasks(run_id);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  paired_at TEXT NOT NULL,
  revoked_at TEXT,
  terminal INTEGER NOT NULL DEFAULT 0,
  edit INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'phone'
);
CREATE TABLE IF NOT EXISTS flow_drafts (
  name TEXT PRIMARY KEY,
  yaml TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS flow_versions (
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  yaml TEXT NOT NULL,
  published_at TEXT NOT NULL,
  PRIMARY KEY (name, version)
);
CREATE TABLE IF NOT EXISTS push_subs (
  device_id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  approval INTEGER NOT NULL,
  done INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  reason TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  decision_reason TEXT,
  choices TEXT,
  choice TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS approvals_task ON approvals(task_id);
CREATE TABLE IF NOT EXISTS usage (
  seq INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  run_id TEXT,
  task_id TEXT,
  model TEXT NOT NULL,
  billing TEXT NOT NULL,
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  cached_tokens INTEGER NOT NULL,
  cost REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_run ON usage(run_id);
CREATE TABLE IF NOT EXISTS agent_quota (
  adapter TEXT NOT NULL,
  window TEXT NOT NULL,
  utilization REAL,
  resets_at TEXT,
  exhausted INTEGER NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (adapter, window)
);
`;

export const dropProjections = `
DROP TABLE IF EXISTS flow_versions;
DROP TABLE IF EXISTS flow_drafts;
DROP TABLE IF EXISTS push_subs;
DROP TABLE IF EXISTS devices;
DROP TABLE IF EXISTS usage;
DROP TABLE IF EXISTS agent_quota;
DROP TABLE IF EXISTS approvals;
DROP TABLE IF EXISTS tasks;
DROP TABLE IF EXISTS runs;
DROP TABLE IF EXISTS workspaces;
DROP TABLE IF EXISTS projects;
`;
