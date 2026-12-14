import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export class GithubError extends Error {
  readonly code: "no_gh" | "gh_failed" | "bad_output";
  constructor(code: GithubError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type InboxIssue = { number: number; title: string; url: string; labels: string[]; author: string; updated_at: string };
export type InboxPr = { number: number; title: string; url: string; draft: boolean; author: string; updated_at: string; review: string };
export type IssueText = { number: number; title: string; url: string; body: string; truncated: boolean };

export const MAX_ISSUE_BODY = 4000;
const str = (v: unknown, max = 300): string => (typeof v === "string" ? v.slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

/** Runs the owner's `gh` (its login is in the OS keyring) in a repository and parses its JSON. Read-only commands only. */
async function gh(path: string, args: string[], bin = "gh"): Promise<unknown> {
  try {
    const { stdout } = await run(bin, args, { cwd: path, timeout: 30_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" } });
    return JSON.parse(stdout);
  } catch (err) {
    const e = err as { code?: string; stderr?: string; message?: string };
    if (e.code === "ENOENT") throw new GithubError("no_gh", "the GitHub CLI (gh) is not installed or not on the daemon's PATH");
    if (err instanceof SyntaxError) throw new GithubError("bad_output", "gh returned something that is not JSON");
    const last = (e.stderr || e.message || "failed").trim().split("\n").filter(Boolean).pop() ?? "failed";
    throw new GithubError("gh_failed", `gh failed: ${last.slice(0, 300)}`);
  }
}

export async function listIssues(path: string, bin?: string): Promise<InboxIssue[]> {
  const raw = await gh(path, ["issue", "list", "--state", "open", "--limit", "30", "--json", "number,title,url,labels,author,updatedAt"], bin);
  if (!Array.isArray(raw)) throw new GithubError("bad_output", "unexpected answer from gh");
  return raw.map((x) => {
    const o = obj(x);
    return { number: Number(o.number) || 0, title: str(o.title, 200), url: str(o.url, 500), labels: (Array.isArray(o.labels) ? o.labels : []).map((l) => str(obj(l).name, 50)).filter(Boolean), author: str(obj(o.author).login, 80), updated_at: str(o.updatedAt, 40) };
  });
}

export async function listPrs(path: string, bin?: string): Promise<InboxPr[]> {
  const raw = await gh(path, ["pr", "list", "--state", "open", "--limit", "30", "--json", "number,title,url,isDraft,author,updatedAt,reviewDecision"], bin);
  if (!Array.isArray(raw)) throw new GithubError("bad_output", "unexpected answer from gh");
  return raw.map((x) => {
    const o = obj(x);
    return { number: Number(o.number) || 0, title: str(o.title, 200), url: str(o.url, 500), draft: o.isDraft === true, author: str(obj(o.author).login, 80), updated_at: str(o.updatedAt, 40), review: str(o.reviewDecision, 40) };
  });
}

export async function getIssue(path: string, n: number, bin?: string): Promise<IssueText> {
  const o = obj(await gh(path, ["issue", "view", String(n), "--json", "number,title,url,body"], bin));
  const body = typeof o.body === "string" ? o.body : "";
  return { number: Number(o.number) || n, title: str(o.title, 200), url: str(o.url, 500), body: body.slice(0, MAX_ISSUE_BODY), truncated: body.length > MAX_ISSUE_BODY };
}
