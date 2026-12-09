/**
 * Review comments on lines of a workspace's diff. For now they live in this browser (local storage, per workspace); sending
 * them to the agent as its next instruction is the next step of M2. A comment is addressed by file, side and line number,
 * so it survives a refresh of the diff as long as that line is still there.
 */
export type ReviewComment = { id: string; file: string; side: "old" | "new"; line: number; text: string; created_at: string };

const key = (workspaceId: string): string => `manta.review.${workspaceId}`;

export function loadComments(workspaceId: string, storage: Storage = localStorage): ReviewComment[] {
  try {
    const raw = JSON.parse(storage.getItem(key(workspaceId)) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((c): c is ReviewComment => !!c && typeof c.id === "string" && typeof c.file === "string" && (c.side === "old" || c.side === "new") && Number.isInteger(c.line) && typeof c.text === "string");
  } catch {
    return [];
  }
}

export function saveComments(workspaceId: string, comments: ReviewComment[], storage: Storage = localStorage): void {
  if (comments.length === 0) storage.removeItem(key(workspaceId));
  else storage.setItem(key(workspaceId), JSON.stringify(comments));
}

export function makeComment(file: string, side: "old" | "new", line: number, text: string, now = new Date()): ReviewComment {
  return { id: `c_${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`, file, side, line, text: text.trim(), created_at: now.toISOString() };
}

/** The comments on one line, oldest first. */
export const commentsAt = (all: ReviewComment[], file: string, side: "old" | "new", line: number | null): ReviewComment[] =>
  line === null ? [] : all.filter((c) => c.file === file && c.side === side && c.line === line).sort((a, b) => a.created_at.localeCompare(b.created_at));
