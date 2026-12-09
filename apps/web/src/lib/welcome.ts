import type { AgentHealth, ConnectInfo } from "../api/types.ts";

const KEY = "manta.welcome.done";

/** Whether the owner closed the Welcome screen on this browser. */
export function welcomeDismissed(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
export function dismissWelcome(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // Storage blocked: the screen may come back next time, which is harmless.
  }
}

export type AgentInfo = { id: string; name: string; install: string; note: string };
/** What each agent program is called and how its own makers say to install it. Text only: Manta never runs these. */
export const AGENTS: Record<string, AgentInfo> = {
  "claude-code": { id: "claude-code", name: "Claude Code", install: "npm install -g @anthropic-ai/claude-code", note: "Then run `claude` once and sign in." },
  codex: { id: "codex", name: "Codex", install: "npm install -g @openai/codex", note: "Then run `codex` once and sign in." },
};
export const agentInfo = (id: string): AgentInfo => AGENTS[id] ?? { id, name: id, install: "", note: "" };

export type AgentRow = AgentInfo & { ok: boolean; detail: string };
export const agentRows = (list: readonly AgentHealth[]): AgentRow[] => list.map((a) => ({ ...agentInfo(a.id), ok: a.ok, detail: a.detail }));

export type PhoneStep = { title: string; command?: string; why: string };

/** What the phone step tells the owner to do next, in order, from what Manta found. Empty when the phone link is ready. */
export function phoneSteps(info: Pick<ConnectInfo, "tailscale" | "port">): PhoneStep[] {
  const port = info.port ?? 7777;
  const steps: PhoneStep[] = [];
  if (info.tailscale === "missing") steps.push({ title: "Install Tailscale on this computer and on your phone", why: "Tailscale is a free private network between your devices. It is how your phone reaches this computer, and nobody else can. Get it at tailscale.com/download." });
  if (info.tailscale === "missing" || info.tailscale === "stopped") steps.push({ title: "Sign this computer in to Tailscale", command: "tailscale up", why: "Connects this computer to your private network." });
  if (info.tailscale !== "ready") steps.push({ title: "Share Manta on your private network", command: `tailscale serve --bg http://127.0.0.1:${port}`, why: "Makes Manta reachable from your phone, only inside your Tailscale network, over HTTPS." });
  return steps;
}
