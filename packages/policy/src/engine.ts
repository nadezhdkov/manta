// Adapted from Navarch (apps/daemon/src/policy/engine.ts, MIT, same owner): the declarative rule matcher and the
// rules for the v1 core. Navarch's inbox, schedule, away, webauthn and spec rules are left out until Manta has
// those features. Every side effect is decided here, with its actor (architecture rule 3).
import type { Actor, ToolGrant } from "@manta/contracts";
import { commandAllowed } from "./commands.ts";

export type PolicyEffect = "allow" | "deny" | "require_approval";

export type PolicyContext = {
  /** 0 observe, 1 analyse, 2 edit, 3 draft PRs without asking, 4 reserved. */
  autonomyLevel: number;
  /** For `budget.exceed`: the used-up scopes, described. */
  budgetExceeded?: string[];
  branch?: string;
  command?: string;
  allowCommands?: string[];
  /** For `task.start`: whether the agent's profile edits files. */
  edits?: boolean;
  /** For a paired phone's `terminal.*`: whether the owner granted it terminals. */
  deviceTerminal?: boolean;
  /** For a paired phone's `workspace.file.edit`: whether the owner granted it file edits. */
  deviceEdit?: boolean;
  /**
   * For `project.add`: where the project is. `found`: a repository Manta found under the home folder (the list the
   * Welcome screen shows); `default-folder`: a new project in the default projects folder; `other`: any other path.
   */
  place?: "found" | "default-folder" | "other";
};

export type PolicyRequest = {
  actor: Actor;
  action: string;
  resource: string;
  context: PolicyContext;
};

export type PolicyDecision = { effect: PolicyEffect; reason: string };

export type PolicyRule = {
  match: (req: PolicyRequest) => boolean;
  effect: PolicyEffect;
  reason: string;
};

/** Branches Manta may push to. Never anything else. */
export const PUSH_BRANCH_PATTERN = "manta/*";

const glob = (pattern: string, value: string | undefined): boolean => {
  if (value === undefined) return false;
  const re = new RegExp(`^${pattern.split("*").map(escapeRegExp).join(".*")}$`);
  return re.test(value);
};

function escapeRegExp(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

const isUser = (r: PolicyRequest): boolean => r.actor.kind === "user";
const isSystem = (r: PolicyRequest): boolean => r.actor.kind === "system";

/** A user action that needs the desktop or the CLI, not a paired phone (configuration that changes what runs). */
const isUserNotMobile = (r: PolicyRequest): boolean => r.actor.kind === "user" && r.actor.via !== "mobile";

const ownerOnly = (actions: string[], reason: string, allowed: (r: PolicyRequest) => boolean = isUser): PolicyRule[] => [
  { match: (r) => actions.includes(r.action) && allowed(r), effect: "allow", reason },
  { match: (r) => actions.includes(r.action), effect: "deny", reason: `only the owner may do this: ${reason}` },
];

/** Default rules, first match wins; anything no rule names is denied. */
export const defaultRules: PolicyRule[] = [
  // Git and GitHub: pushes only to manta/*, never merge on our own.
  { match: (r) => r.action === "git.push" && glob(PUSH_BRANCH_PATTERN, r.context.branch), effect: "allow", reason: "push to manta/* branches is allowed" },
  { match: (r) => r.action === "git.push", effect: "deny", reason: "push outside manta/* is never allowed" },
  { match: (r) => r.action === "github.pr.merge", effect: "require_approval", reason: "merging always needs the owner; Manta never merges on its own" },
  // The owner asking for it is the approval (from a computer or a paired phone); an agent or a Flow still needs level 3 or an approval.
  { match: (r) => r.action === "github.pr.create" && isUser(r), effect: "allow", reason: "the owner asked to open this draft pull request" },
  { match: (r) => r.action === "github.pr.create" && r.context.autonomyLevel >= 3, effect: "allow", reason: "autonomy level 3+ opens draft PRs on manta/* branches" },
  { match: (r) => r.action === "github.pr.create", effect: "require_approval", reason: "opening a PR requires approval below autonomy level 3" },
  { match: (r) => (r.action === "github.pr.review" || r.action === "github.pr.comment") && r.context.autonomyLevel >= 3, effect: "allow", reason: "autonomy level 3+ posts reviews and comments on pull requests" },
  { match: (r) => r.action === "github.pr.review" || r.action === "github.pr.comment", effect: "require_approval", reason: "posting on a pull request requires approval below autonomy level 3" },
  { match: (r) => r.action === "verification.run" && r.context.autonomyLevel >= 2, effect: "allow", reason: "autonomy level 2+ runs local verification" },
  { match: (r) => r.action === "verification.run", effect: "require_approval", reason: "running verification commands requires approval below autonomy level 2" },

  // Control of runs and workspaces belongs to the owner.
  ...ownerOnly(["run.message"], "the user may instruct their own runs"),
  ...ownerOnly(["run.pause", "run.resume", "fleet.stop"], "the user may pause, resume and stop their own runs"),
  // A paired phone adds only what the computer offers: a repository Manta found, or a new project in the default folder
  // (ADR 0022). Any other path, browsing folders and removing a project stay at the computer.
  { match: (r) => r.action === "project.add" && r.actor.kind === "user" && r.actor.via === "mobile" && (r.context.place === "found" || r.context.place === "default-folder"), effect: "allow", reason: "a paired phone adds a repository Manta found, or a new project in the default folder" },
  ...ownerOnly(["project.add", "project.remove"], "the user chooses which repositories Manta works on; from a phone, only one Manta found or a new one in the default folder", isUserNotMobile),
  ...ownerOnly(["project.discover"], "the user sees the repositories Manta found on this computer, from the computer or a paired phone"),
  // A workspace is created by the user or by the daemon for a run (agents never create them) and deleted by the user.
  { match: (r) => r.action === "workspace.create" && (isUser(r) || isSystem(r)), effect: "allow", reason: "workspaces are created by the user or by the daemon for a run" },
  { match: (r) => r.action === "workspace.create", effect: "deny", reason: "agents do not create workspaces" },
  ...ownerOnly(["workspace.delete"], "the user removes workspaces"),
  { match: (r) => r.action === "flow.human_step" && isSystem(r), effect: "allow", reason: "a Flow the owner wrote hands a step to the owner (a human node)" },
  // Flows the owner writes (Flow Studio, ADR 0015) change what every later run does: the owner at a computer, never a phone or an agent.
  ...ownerOnly(["flow.save", "flow.publish"], "the user writes and publishes their own Flows", isUserNotMobile),
  // Committing a run's work on its own branch (ADR 0018): the owner, from a computer or a paired phone; never an agent.
  ...ownerOnly(["workspace.commit"], "the user commits the work of a run on its own manta/* branch"),
  // Reading a project's issues and pull requests with the owner's gh login: the owner, from a computer or a paired phone. Read-only.
  // A photo to go with a prompt: the owner, from a computer or a paired phone; never an agent client.
  ...ownerOnly(["attachment.add"], "the user attaches pictures to a prompt"),
  ...ownerOnly(["github.read"], "the user reads the issues and pull requests of their own project"),
  ...ownerOnly(["workspace.handoff"], "the user takes over a workspace from an agent, or hands it back"),
  // An editor with a terminal runs commands as the owner: the owner opens it, at a keyboard (phones get a viewer instead).
  // A terminal is a shell with the owner's rights: the owner opens it and types in it; a paired phone only when the owner granted it (ADR 0008).
  ...ownerOnly(["terminal.open", "terminal.use"], "the user opens and types in a terminal of a workspace; a phone needs the owner's grant", (r) => isUserNotMobile(r) || (isUser(r) && r.context.deviceTerminal === true)),
  // Files of a workspace: any signed-in user may read them (the owner's phone shows what the diff already shows); replacing a file's
  // text is the owner's at a computer, or a paired phone with the owner's grant (ADR 0008, proposed amendment). Agents write through their own sandbox, not this.
  ...ownerOnly(["workspace.file.read"], "the user reads the files of a workspace"),
  ...ownerOnly(["workspace.file.edit"], "the user edits a file of a workspace; a phone needs the owner's grant", (r) => isUserNotMobile(r) || (isUser(r) && r.context.deviceEdit === true)),
  // Creating, moving and deleting files is the owner's at a computer, never a phone (a grant for text edits does not reach it).
  ...ownerOnly(["workspace.lsp.use"], "the user asks a language server about the code of a workspace, at a computer (the server runs the project's own type checker)", isUserNotMobile),
  ...ownerOnly(["workspace.file.manage"], "the user creates, moves and deletes files of a workspace, at a computer", isUserNotMobile),
  ...ownerOnly(["device.grant"], "the owner decides what a paired phone may do beyond the default", isUserNotMobile),
  { match: (r) => r.action === "terminal.close" && (isUser(r) || isSystem(r)), effect: "allow", reason: "a terminal is closed by the user, or by the daemon when it stops" },
  { match: (r) => r.action === "terminal.close", effect: "deny", reason: "agents do not close terminals" },
  // Pairing phones is the owner's, at a keyboard; a phone may only sign itself out.
  ...ownerOnly(["device.pair"], "the owner pairs a phone", isUserNotMobile),
  ...ownerOnly(["project.browse", "setup.read"], "the owner looks at folders and at the setup of this computer to get started; a phone does not", isUserNotMobile),
  { match: (r) => r.action === "device.revoke" && (isUserNotMobile(r) || (r.actor.kind === "user" && r.actor.device_id === r.resource)), effect: "allow", reason: "the owner revokes any device; a phone signs itself out" },
  { match: (r) => r.action === "device.revoke", effect: "deny", reason: "only the owner may revoke another device" },
  ...ownerOnly(["session.open"], "the user opens an agent session in a workspace"),

  // Notifications are opt-in per phone (ADR 0012): only the phone itself turns them on or off, for itself.
  { match: (r) => r.action === "push.subscribe" && r.actor.kind === "user" && r.actor.via === "mobile" && r.actor.device_id === r.resource, effect: "allow", reason: "a paired phone turns its own notifications on or off" },
  { match: (r) => r.action === "push.subscribe", effect: "deny", reason: "only a paired phone sets up its own notifications" },
  { match: (r) => r.action === "notification.send" && isSystem(r), effect: "allow", reason: "the daemon notifies the owner's paired devices" },
  { match: (r) => r.action === "notification.send", effect: "deny", reason: "only the daemon sends notifications" },

  // Flows and budgets.
  { match: (r) => r.action === "flow.approval", effect: "require_approval", reason: "the flow asks a human at this step" },
  { match: (r) => r.action === "budget.exceed", effect: "require_approval", reason: "a budget is used up; spending beyond it needs a human" },

  // Starting an agent task.
  // Team mode (ADR 0021): the lead's plan runs members that edit files, so it follows the same levels as an editing task.
  { match: (r) => r.action === "team.delegate" && r.context.autonomyLevel >= 2, effect: "allow", reason: "autonomy level 2+ lets members edit files" },
  { match: (r) => r.action === "team.delegate", effect: "require_approval", reason: "running the lead's plan (agents that edit files) requires approval below autonomy level 2" },
  { match: (r) => r.action === "task.start" && r.context.autonomyLevel < 1, effect: "require_approval", reason: "autonomy level 0 (observe) requires approval for any agent execution" },
  { match: (r) => r.action === "task.start" && r.context.edits === true && r.context.autonomyLevel < 2, effect: "require_approval", reason: "autonomy level 1 (analyse) requires approval to edit files" },
  { match: (r) => r.action === "task.start", effect: "allow", reason: "agent task within the autonomy level" },

  // Commands an agent wants to run.
  {
    match: (r) => r.action === "cmd.exec" && !commandAllowed(r.context.command ?? "", r.context.allowCommands ?? [], ALWAYS_DENIED_COMMANDS),
    effect: "require_approval",
    reason: "command is not in the allowlist",
  },
  { match: (r) => r.action === "cmd.exec", effect: "allow", reason: "command is in the allowlist" },
];

export class PolicyEngine {
  private readonly rules: PolicyRule[];

  constructor(rules: PolicyRule[] = defaultRules) {
    this.rules = rules;
  }

  decide(actor: Actor, action: string, resource: string, context: PolicyContext): PolicyDecision {
    const req = { actor, action, resource, context };
    for (const rule of this.rules) {
      if (rule.match(req)) return { effect: rule.effect, reason: rule.reason };
    }
    return { effect: "deny", reason: `no rule allows ${action}` };
  }

  /**
   * What an agent task may do, in neutral terms; each adapter translates it to its agent's own mechanism. Commands
   * outside the allowlist are not granted: headless agents deny them instead of prompting.
   */
  taskGrant(allowCommands: string[], edits = true): ToolGrant {
    return {
      editFiles: edits,
      // Read-only profiles (triage, plan, review) get git's read commands and nothing that writes.
      allowCommands: edits ? [...SAFE_GIT, ...allowCommands] : READ_GIT,
      denyCommands: ALWAYS_DENIED_COMMANDS,
      denyPaths: ["~/.ssh", "~/.manta", "~/.aws", "~/.config/gh", "~/.gnupg"],
      network: false,
    };
  }
}

const READ_GIT = ["git status", "git diff *", "git log *", "git show *"];
const SAFE_GIT = [...READ_GIT, "git add *", "git commit *"];

/** Command prefixes denied in every task. */
export const ALWAYS_DENIED_COMMANDS = ["git push", "git remote", "git config", "git worktree", "sudo", "ssh", "curl", "wget"];
