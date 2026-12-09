import { ref } from "vue";
import { Api } from "../api/client.ts";
import type { Run } from "../api/types.ts";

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

export async function refreshRecent(): Promise<void> {
  try {
    const [runs, workspaces] = await Promise.all([Api.runs(), Api.workspaces()]);
    recent.value = recentFrom(runs, new Set(workspaces.filter((w) => !w.deleted_at).map((w) => w.id)));
  } catch {
    // The sidebar list is a shortcut; the pages say what is wrong.
  }
}
