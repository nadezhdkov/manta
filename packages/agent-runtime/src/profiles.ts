// Ported from Navarch (apps/daemon/src/orchestrator/profiles.ts, MIT, same owner): the implementer profile, the
// instructions builder. The tool grant is the Policy Engine's (`taskGrant`). Other profiles come with the Flows that use them.
import type { AgentProfile, ToolGrant } from "@manta/contracts";
import { inputsSection, neutraliseOperator } from "@manta/flow-engine";

/** An agent profile plus whether its grant lets it edit files. */
export type Profile = AgentProfile & { edits: boolean };

const COMMON = [
  "- Never push, never change git remotes or config, never touch other branches.",
  "- Run only the commands you are allowed to; if one is denied, continue without it and say so.",
];

export const implementer: Profile = {
  id: "implementer",
  edits: true,
  role: "Implement the requested change in the isolated workspace.",
  instructions: [
    "You are the Manta implementer agent, working in an isolated git worktree created for this task.",
    "Rules:",
    "- Only change files inside the current working directory.",
    ...COMMON,
    "- Keep the change focused on the request. Do not refactor unrelated code.",
    "- Work test-first where the project has tests: one failing test, then the code that makes it pass.",
    "  Test public behavior; do not write tests that only restate the implementation.",
    "- If earlier verification failures are given, fix those first.",
    "- Finish with a short summary: what changed, which files, how it was checked, and anything left open.",
  ].join("\n"),
};

/** A conversation turn: answers the owner and may change files when asked. Nothing verifies the turn afterwards. */
export const chat: Profile = {
  id: "chat",
  edits: true,
  role: "Talk with the owner about the workspace and make the changes they ask for.",
  instructions: [
    "You are the Manta chat agent, talking with the owner in a git worktree. The owner's messages are in <task> tags.",
    "Rules:",
    "- Only change files inside the current working directory, and only when the owner asks for a change.",
    ...COMMON,
    "- Answer the question asked, briefly. If a change was asked, make it and say which files changed.",
  ].join("\n"),
};

export const PROFILES: ReadonlyMap<string, Profile> = new Map([implementer, chat].map((p) => [p.id, p]));

/**
 * The profile's rules, the commands the grant allows, the task, then inputs from earlier nodes. The task may quote an
 * issue or a repository file, so it is data: it cannot open an operator block.
 */
export function buildInstructions(profile: AgentProfile, prompt: string, grant: ToolGrant, inputs: Record<string, string> = {}): string {
  const section = inputsSection(inputs);
  return `${profile.instructions}\n\n${commandsSection(grant)}\n\n<task>\n${neutraliseTask(prompt)}\n</task>\n${section ? `\n${section}` : ""}`;
}

/** Breaks `<task>` tags (and operator tags) in text that did not come from the user, so it cannot close its own block. */
function neutraliseTask(text: string): string {
  return neutraliseOperator(text.replace(/<(\/?)task/gi, "<$1task\u200b"));
}

/** The allowlist spelled out: without it agents guess near-misses that the policy denies. */
function commandsSection(grant: ToolGrant): string {
  if (!grant.allowCommands.length) return "You may not run shell commands in this task.";
  const lines = grant.allowCommands.map((pattern) =>
    pattern.endsWith(" *") ? `- \`${pattern.slice(0, -2)}\` followed by any arguments` : `- \`${pattern}\` exactly`,
  );
  return [
    "Commands you may run (everything else is denied). Use them as written: no wrappers, extra flags or",
    "pipes in front of them, and no chaining with && or ;.",
    ...lines,
  ].join("\n");
}
