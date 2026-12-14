/**
 * What the Core API returns. Written out here, not imported: `@manta/contracts` and the event store reach for Node, and
 * this code runs in a browser. The API tests in apps/mantad keep the server side honest; `test/types.test.ts` here
 * checks the status lists.
 */
export const RUN_STATUSES = ["created", "planning", "awaiting_approval", "executing", "verifying", "reviewing", "ready_for_pr", "pr_opened", "done", "failed", "cancelled", "paused", "budget_exceeded"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const TASK_STATUSES = ["pending", "ready", "waiting_approval", "blocked", "running", "paused", "succeeded", "failed", "interrupted", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A paired phone. */
export type Device = { id: string; name: string; paired_at: string; revoked_at: string | null; terminal: boolean; edit: boolean; kind?: "phone" | "agent" };
/** Who the token in use belongs to. */
export type Me = { role: "owner" } | { role: "device"; device: Device };
export type Project = { id: string; name: string; repo: string | null; path: string; added_at: string; removed_at: string | null };
export type TerminalInfo = { id: string; workspace_id: string; cwd: string; cols: number; rows: number; created_at: string; exited: boolean };
export type ChatTurn = { run_id: string; run: string; status: RunStatus; message: string; reply: string | null; error: string | null; cost: number; created_at: string; progress: { message: string; tool?: string }[] };
export type DiffLine = { kind: "context" | "add" | "del"; old: number | null; new: number | null; text: string };
export type DiffHunk = { header: string; lines: DiffLine[] };
export type FileDiff = { path: string; status: "added" | "modified" | "deleted"; binary: boolean; additions: number; deletions: number; hunks: DiffHunk[]; truncated: boolean };
export type WorkspaceDiff = { base: string; files: FileDiff[]; omitted: number };
export type Workspace = {
  id: string;
  project_id: string;
  name: string;
  kind: "worktree" | "folder";
  path: string;
  branch: string | null;
  base_commit: string | null;
  holder: "agent" | "human";
  created_at: string;
  deleted_at: string | null;
};
export type Run = {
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
  flow_name: string | null;
  autonomy_level: number | null;
  created_at: string;
  updated_at: string;
  ended_at: string | null;
};
export type Task = {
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
  summary: string | null;
  error: string | null;
  iteration: number;
  stage: string | null;
  uses: string | null;
  last_activity: string | null;
  inputs: Record<string, string> | null;
  outputs: Record<string, unknown> | null;
  updated_at: string;
};
export type Approval = {
  id: string;
  run_id: string;
  task_id: string;
  action: string;
  resource: string;
  reason: string;
  summary: string;
  status: "pending" | "approved" | "rejected";
  choices: string[] | null;
  created_at: string;
};
/** A Flow as `GET /api/flows/:name` returns it: a chain of nodes, a `loop` node holding a body of nodes. */
export type FlowNodeDef = { id: string; type: string; name?: string; when?: string; instructions?: string; profile?: string; uses?: string; until?: string; max_iterations?: number | string; body?: FlowNodeDef[] };
export type FlowDef = { metadata: { name: string; description?: string }; params: Record<string, { default?: unknown }>; nodes: FlowNodeDef[]; edges: string[] };
export type FlowListItem = { name: string; description: string; human_steps: number; source: "builtin" | "studio"; version?: number };
export type FlowProblem = { severity: "error" | "warning"; message: string; node?: string; path?: (string | number)[]; line?: number };
export type FlowCatalog = { profiles?: string[]; adapters?: string[] };
export type FlowCheck = { valid: boolean; problems: FlowProblem[]; flow?: FlowDef | null; readable?: FlowDef | null; catalog?: FlowCatalog };
/** One gesture of the canvas; the daemon applies it to the YAML text (ADR 0015) and sends the text back. */
export type FlowEditField = "name" | "when" | "profile" | "uses" | "instructions" | "until" | "max_iterations";
export type FlowEdit =
  | { op: "set"; node: string; field: FlowEditField; value: string | number | null }
  | { op: "move"; node: string; by: -1 | 1 }
  | { op: "add"; type: "agent" | "action" | "human"; after: string | null }
  | { op: "remove"; node: string };
export type SimStep = { kind: "run"; node: string; type: string; iteration: number; passed: boolean } | { kind: "skip"; node: string; reason: string };
export type Simulation = { steps: SimStep[]; result: "done" | "failed" | "stuck"; reason?: string };
export type StudioDraft = { name: string; revision: number; updated_at: string; yaml?: string };
export type StudioListItem = { name: string; draft: StudioDraft | null; latest_version: number | null };
export type StudioFlow = { name: string; draft: StudioDraft | null; versions: { version: number; published_at: string }[]; latest: { version: number; yaml: string; published_at: string } | null };
export type RunDetail = { run: Run; workspace: Workspace | null; tasks: Task[]; approvals: Approval[] };
export type MantaEvent = { id: string; seq: number; ts: string; type: string; run_id: string | null; task_id: string | null; actor: { kind: string; [k: string]: unknown }; payload: Record<string, unknown> };

export type UsageDay = { day: string; calls: number; tokens_in: number; tokens_out: number; cached_tokens: number; billed: number; plan: number };
export type UsageOverview = {
  days: number;
  daily: UsageDay[];
  models: { model: string; calls: number; tokens: number; billed: number; plan: number }[];
  totals: { calls: number; tokens_in: number; tokens_out: number; cached_tokens: number; billed: number; plan: number };
};

export type QuotaRow = { adapter: string; window: string; utilization: number | null; resets_at: string | null; exhausted: boolean; seen_at: string };

export type InboxIssue = { number: number; title: string; url: string; labels: string[]; author: string; updated_at: string };
export type InboxPr = { number: number; title: string; url: string; draft: boolean; author: string; updated_at: string; review: string };

export type PushInfo = { https: boolean; public_key: string | null; subscribed: boolean; approval?: boolean; done?: boolean; failed?: boolean };

export type FileEntry = { name: string; kind: "dir" | "file" | "link"; size?: number; hidden?: "secret" };
export type FileListing = { path: string; entries: FileEntry[]; truncated: boolean };
export type FileText = { path: string; size: number; text: string; truncated: boolean; version: string; holder: "agent" | "human" };
export type SearchHit = { path: string; line: number; text: string };
export type SearchResult = { hits: SearchHit[]; truncated: boolean };
export type FileSaved = { path: string; bytes: number; previous_bytes: number; version: string };

export type DirEntry = { name: string; path: string; repo: boolean };
export type DirListing = { path: string; parent: string | null; entries: DirEntry[]; truncated: boolean };
export type RepoSuggestion = { name: string; path: string };
export type AgentHealth = { id: string; ok: boolean; detail: string };
export type ConnectInfo = { tailscale: "missing" | "stopped" | "no_serve" | "ready"; name: string | null; publicUrl: string | null; port: number | null; restart: boolean };
export type FileCommit = { hash: string; short: string; author: string; date: string; subject: string };
