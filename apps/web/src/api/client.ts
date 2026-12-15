import type { FlowCheck, FlowEdit, Simulation, FlowListItem, StudioDraft, StudioFlow, StudioListItem, AgentHealth, InboxIssue, InboxPr, QuotaRow, ConnectInfo, DirListing, RepoSuggestion, FileListing, FileSaved, FileText, SearchResult, FileCommit, PushInfo, UsageOverview, Approval, ChatTurn, Device, FlowDef, Me, Project, Run, RunDetail, MantaEvent, Workspace, TerminalInfo, WorkspaceDiff } from "./types.ts";

const KEY = "manta.token";

/**
 * The owner's token lives in the tab's session storage: gone when the tab closes, never in the URL. A paired phone's
 * token (`mdt_`) lives in this browser's local storage instead, so an installed app keeps it across launches; it is
 * still refused the moment the owner revokes it from the computer. Neither is ever in a URL.
 */
export const tokenStore = {
  get: (): string | null => sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY),
  set: (token: string): void => {
    const device = token.startsWith("mdt_");
    (device ? sessionStorage : localStorage).removeItem(KEY);
    (device ? localStorage : sessionStorage).setItem(KEY, token);
  },
  clear: (): void => {
    sessionStorage.removeItem(KEY);
    localStorage.removeItem(KEY);
  },
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let onUnauthorized: () => void = () => {};
/** The router sets this: a 401 sends the user to sign in again. */
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

export async function api<T>(method: string, path: string, body?: unknown, token: string | null = tokenStore.get(), fetchImpl: typeof fetch = fetch): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError(0, "network", "cannot reach the daemon");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // not JSON (a proxy error page): reported below by status
  }
  if (!res.ok) {
    const e = (data ?? {}) as { error?: string; message?: string };
    if (res.status === 401 && token === tokenStore.get()) onUnauthorized();
    throw new ApiError(res.status, e.error ?? "error", e.message ?? `request failed (${res.status})`);
  }
  return data as T;
}

export const Api = {
  /** Checks a token without storing it, and says whose it is. */
  check: (token: string) => api<Me>("GET", "/api/me", undefined, token),
  me: () => api<Me>("GET", "/api/me"),
  /** Trades a pairing code for a device token (this call needs no token). */
  pair: (code: string, name: string) => api<{ device_id: string; token: string }>("POST", "/api/pair", { code, name }, null),
  startPairing: (kind?: "agent") => api<{ code: string; expires_at: string; link?: string }>("POST", "/api/devices/pairing", kind ? { kind } : undefined),
  devices: () => api<Device[]>("GET", "/api/devices"),
  grantDevice: (id: string, grants: { terminal?: boolean; edit?: boolean }) => api<Device>("POST", `/api/devices/${encodeURIComponent(id)}/grants`, grants),
  revokeDevice: (id: string) => api<{ revoked: boolean }>("DELETE", `/api/devices/${encodeURIComponent(id)}`),
  projects: () => api<Project[]>("GET", "/api/projects"),
  dirs: (path?: string) => api<DirListing>("GET", `/api/fs/dirs${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  repoSuggestions: () => api<RepoSuggestion[]>("GET", "/api/fs/repos"),
  agentHealth: () => api<AgentHealth[]>("GET", "/api/setup/agents"),
  connectInfo: (refresh = false) => api<ConnectInfo>("GET", `/api/setup/connect${refresh ? "?refresh=1" : ""}`),
  projectsFolder: () => api<{ dir: string }>("GET", "/api/projects/folder"),
  createProject: (name: string, parent?: string) => api<Project>("POST", "/api/projects/create", { name, ...(parent ? { parent } : {}) }),
  addProject: (path: string, name?: string) => api<Project>("POST", "/api/projects", { path, ...(name ? { name } : {}) }),
  workspaces: () => api<Workspace[]>("GET", "/api/workspaces"),
    diff: (workspaceId: string) => api<WorkspaceDiff>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/diff`),
  /** Sends review notes to the agent: a new run in the same workspace whose prompt is the notes. */
  sendReview: (workspaceId: string, notes: Array<{ file: string; side: "old" | "new"; line: number; text: string }>, message?: string) =>
    api<Run>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/review`, { notes, ...(message?.trim() ? { message: message.trim() } : {}) }),
  commitSuggestion: (workspaceId: string) => api<{ message: string }>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/commit-suggestion`),
  commit: (workspaceId: string, message: string) => api<{ sha: string; branch: string; files: number; message: string }>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/commit`, { message }),
  openPullRequest: (workspaceId: string, title: string, body = "") => api<{ url: string; branch: string }>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/pull-request`, { title, body }),
  files: (workspaceId: string, dir = "") => api<FileListing>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/files?dir=${encodeURIComponent(dir)}`),
  file: (workspaceId: string, path: string) => api<FileText>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/file?path=${encodeURIComponent(path)}`),
  saveFile: (workspaceId: string, body: { path: string; text: string; version: string }) => api<FileSaved>("PUT", `/api/workspaces/${encodeURIComponent(workspaceId)}/file`, body),
  /** The owner's: new file or folder, move, delete (they are events, and never a phone's). */
  createFile: (workspaceId: string, path: string, kind: "file" | "dir") => api<{ path: string; kind: "file" | "dir" }>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/files`, { path, kind }),
  moveFile: (workspaceId: string, from: string, to: string) => api<{ from: string; to: string }>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/files/move`, { from, to }),
  deleteFile: (workspaceId: string, path: string) => api<{ path: string; kind: "file" | "dir" }>("DELETE", `/api/workspaces/${encodeURIComponent(workspaceId)}/file?path=${encodeURIComponent(path)}`),
  paths: (workspaceId: string) => api<{ paths: string[]; truncated: boolean }>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/paths`),
  history: (workspaceId: string, path: string) => api<{ commits: FileCommit[]; truncated: boolean }>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/history?path=${encodeURIComponent(path)}`),
  commitPatch: (workspaceId: string, path: string, rev: string) => api<{ patch: string; truncated: boolean }>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/history?path=${encodeURIComponent(path)}&rev=${encodeURIComponent(rev)}`),
  /** One operation on the TypeScript language server of a workspace (owner at a computer only; the daemon starts it on the first call). */
  lsp: <T = Record<string, never>>(workspaceId: string, body: { op: string; path: string; text?: string; line?: number; character?: number }) => api<T>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/lsp`, body),
  commitText: (workspaceId: string, path: string, rev: string) => api<{ text: string }>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/history?path=${encodeURIComponent(path)}&rev=${encodeURIComponent(rev)}&content=1`),
  search: (workspaceId: string, q: string, o: { caseSensitive?: boolean; regex?: boolean; word?: boolean } = {}) => api<SearchResult>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/search?q=${encodeURIComponent(q)}${o.caseSensitive ? "&case=1" : ""}${o.regex ? "&regex=1" : ""}${o.word ? "&word=1" : ""}`),
  terminals: (workspaceId: string) => api<TerminalInfo[]>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/terminals`),
  openTerminal: (workspaceId: string, cols: number, rows: number) => api<TerminalInfo>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/terminals`, { cols, rows }),
  terminalInput: (id: string, data: string) => api<{ ok: boolean }>("POST", `/api/terminals/${encodeURIComponent(id)}/input`, { data }),
  terminalResize: (id: string, cols: number, rows: number) => api<TerminalInfo>("POST", `/api/terminals/${encodeURIComponent(id)}/resize`, { cols, rows }),
  closeTerminal: (id: string) => api<{ closing: boolean }>("DELETE", `/api/terminals/${encodeURIComponent(id)}`),
  flow: (name: string) => api<FlowDef>("GET", `/api/flows/${encodeURIComponent(name)}`),
  runs: () => api<Run[]>("GET", "/api/runs"),
  pushInfo: () => api<PushInfo>("GET", "/api/push"),
  pushPut: (body: { endpoint: string; keys: { p256dh: string; auth: string }; approval: boolean; done: boolean; failed: boolean }) => api<{ subscribed: true }>("PUT", "/api/push", body),
  pushDelete: () => api<{ subscribed: false }>("DELETE", "/api/push"),
  inbox: (projectId: string) => api<{ issues: InboxIssue[]; prs: InboxPr[] }>("GET", `/api/projects/${encodeURIComponent(projectId)}/inbox`),
  runFromIssue: (projectId: string, issue: number, note?: string) => api<Run>("POST", `/api/projects/${encodeURIComponent(projectId)}/issues/${issue}/run`, note?.trim() ? { note: note.trim() } : {}),
  quota: () => api<QuotaRow[]>("GET", "/api/quota"),
  usage: (days = 84) => api<UsageOverview>("GET", `/api/usage?days=${days}`),
  run: (ref: string) => api<RunDetail>("GET", `/api/runs/${encodeURIComponent(ref)}`),
  runEvents: (ref: string, after = 0) => api<MantaEvent[]>("GET", `/api/runs/${encodeURIComponent(ref)}/events?after=${after}&limit=500`),
  flows: () => api<FlowListItem[]>("GET", "/api/flows"),
  flowSource: (name: string) => api<{ name: string; source: "builtin" | "studio"; version?: number; yaml: string }>("GET", `/api/flows/${encodeURIComponent(name)}/source`),
  validateFlow: (yaml: string) => api<FlowCheck>("POST", "/api/flows/validate", { yaml }),
  editFlow: (yaml: string, edit: FlowEdit) => api<{ yaml: string; node: string | null }>("POST", "/api/flows/edit", { yaml, edit }),
  simulateFlow: (yaml: string, params: Record<string, number | string | boolean>, outcomes: Record<string, boolean[]>) => api<{ valid: boolean; problems: FlowCheck["problems"]; simulation: Simulation | null }>("POST", "/api/flows/simulate", { yaml, params, outcomes }),
  studioFlows: () => api<StudioListItem[]>("GET", "/api/studio/flows"),
  studioFlow: (name: string) => api<StudioFlow>("GET", `/api/studio/flows/${encodeURIComponent(name)}`),
  saveDraft: (name: string, yaml: string, baseRevision: number) => api<StudioDraft>("PUT", `/api/studio/flows/${encodeURIComponent(name)}`, { yaml, base_revision: baseRevision }),
  discardDraft: (name: string, baseRevision: number) => api<{ ok: true }>("DELETE", `/api/studio/flows/${encodeURIComponent(name)}`, { base_revision: baseRevision }),
  publishFlow: (name: string, baseRevision: number) => api<{ name: string; version: number; problems: FlowCheck["problems"] }>("POST", `/api/studio/flows/${encodeURIComponent(name)}/publish`, { base_revision: baseRevision }),
  /** Sends one picture (the raw bytes) to wait for a prompt; the daemon checks what it really is. */
  attachPicture: async (pic: Blob): Promise<{ id: string; type: string; size: number }> => {
    const token = tokenStore.get();
    let res: Response;
    try {
      res = await fetch("/api/attachments", { method: "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": pic.type }, body: pic });
    } catch {
      throw new ApiError(0, "network", "cannot reach the daemon");
    }
    const data = (await res.json().catch(() => ({}))) as { id?: string; type?: string; size?: number; error?: string; message?: string };
    if (!res.ok || !data.id) throw new ApiError(res.status, data.error ?? "error", data.message ?? `upload failed (${res.status})`);
    return { id: data.id, type: data.type ?? "", size: data.size ?? 0 };
  },
  startSession: (projectId: string) => api<Workspace>("POST", `/api/projects/${encodeURIComponent(projectId)}/sessions`),
  startRun: (req: { project_id: string; prompt: string; budget?: number; adapter?: string; flow?: string; attachments?: string[] }) => api<Run>("POST", "/api/runs", req),
  chat: (workspaceId: string) => api<ChatTurn[]>("GET", `/api/workspaces/${encodeURIComponent(workspaceId)}/chat`),
  sendChat: (workspaceId: string, message: string) => api<Run>("POST", `/api/workspaces/${encodeURIComponent(workspaceId)}/chat`, { message }),
  pause: (ref: string) => api<Run>("POST", `/api/runs/${encodeURIComponent(ref)}/pause`),
  resume: (ref: string, note?: string) => api<Run>("POST", `/api/runs/${encodeURIComponent(ref)}/resume`, note?.trim() ? { note: note.trim() } : undefined),
  cancel: (ref: string) => api<Run>("POST", `/api/runs/${encodeURIComponent(ref)}/cancel`),
  approvals: (status?: Approval["status"]) => api<Approval[]>("GET", `/api/approvals${status ? `?status=${status}` : ""}`),
  decide: (id: string, decision: "approved" | "rejected", reason?: string) => api<Approval>("POST", `/api/approvals/${encodeURIComponent(id)}/decide`, { decision, ...(reason ? { reason } : {}) }),
};
