import { ref } from "vue";
import { Api } from "../api/client.ts";
import type { Project, Run, Workspace } from "../api/types.ts";

export type RecentItem = { workspace_id: string; name: string; status: Run["status"]; updated_at: string };

/** The workspaces worked in most recently, named after their newest run (not chat turns), for the sidebar and the palette. */
export const recent = ref<RecentItem[]>([]);

export function recentFrom(runs: readonly Run[], workspaceIds: ReadonlySet<string>, limit = 6): RecentItem[] {
  const seen = new Set<string>();
  const out: RecentItem[] = [];
  for (const r of [...runs].filter((r) => r.flow_name !== "chat").sort((a, b) => b.updated_at.localeCompare(a.updated_at))) {
    if (seen.has(r.workspace_id) || !workspaceIds.has(r.workspace_id)) continue;
    seen.add(r.workspace_id);
    out.push({ workspace_id: r.workspace_id, name: r.name, status: r.status, updated_at: r.updated_at });
    if (out.length === limit) break;
  }
  return out;
}

export type ProjectNode = {
  id: string;
  name: string;
  /** Newest first. The label is the branch when there is one, else the workspace's name. */
  workspaces: { id: string; label: string; status: Run["status"] | null }[];
  /** A run is going in one of them (the green dot, as in Orca's list). */
  active: boolean;
};

/** Projects with their live workspaces and the state of each one's newest run, for the sidebar's project list. */
export const projectTree = ref<ProjectNode[]>([]);

const LIVE: ReadonlySet<Run["status"]> = new Set<Run["status"]>(["planning", "executing", "verifying", "reviewing", "paused"]);

export function groupProjects(projects: readonly Project[], workspaces: readonly Workspace[], runs: readonly Run[]): ProjectNode[] {
  const newest = new Map<string, Run>();
  for (const r of runs) {
    if (r.flow_name === "chat") continue;
    const cur = newest.get(r.workspace_id);
    if (!cur || r.updated_at > cur.updated_at) newest.set(r.workspace_id, r);
  }
  return projects
    .filter((p) => !p.removed_at)
    .map((p) => {
      const list = workspaces
        .filter((w) => w.project_id === p.id && !w.deleted_at)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((w) => ({ id: w.id, label: w.branch ?? w.name, status: newest.get(w.id)?.status ?? null }));
      return { id: p.id, name: p.name, workspaces: list, active: list.some((w) => w.status !== null && LIVE.has(w.status)) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function refreshRecent(): Promise<void> {
  try {
    const [runs, workspaces, projects] = await Promise.all([Api.runs(), Api.workspaces(), Api.projects()]);
    recent.value = recentFrom(runs, new Set(workspaces.filter((w) => !w.deleted_at).map((w) => w.id)));
    projectTree.value = groupProjects(projects ?? [], workspaces, runs);
  } catch {
    // The sidebar list is a shortcut; the pages say what is wrong.
  }
}
