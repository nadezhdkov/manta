// Ported from Navarch (apps/daemon/src/orchestrator/profiles.ts, MIT, same owner): the implementer profile, the
// instructions builder and the tool grant. Other profiles come with the Flows that use them.
import { type AgentProfile, type ToolGrant } from "@manta/contracts";
import { inputsSection, neutraliseOperator } from "@manta/flow-engine";
import { ALWAYS_DENIED_COMMANDS } from "@manta/policy";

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

export const PROFILES: ReadonlyMap<string, Profile> = new Map([implementer].map((p) => [p.id, p]));

/** Paths outside the workspace that stay unreadable to every agent (`~` is the home directory). */
export const DENY_PATHS = ["~/.ssh", "~/.aws", "~/.gnupg", "~/.config/gh", "~/.manta"];

/**
 * What a profile's task may do: edit only if the profile edits, run only the project's allowed commands, never the
 * always-denied ones, no network. `allowCommands` comes from `.manta/project.yaml` at the base commit.
 */
export function grantFor(profile: Profile, allowCommands: readonly string[]): ToolGrant {
  return {
    editFiles: profile.edits,
    allowCommands: [...allowCommands],
    denyCommands: [...ALWAYS_DENIED_COMMANDS],
    denyPaths: [...DENY_PATHS],
    network: false,
  };
}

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
