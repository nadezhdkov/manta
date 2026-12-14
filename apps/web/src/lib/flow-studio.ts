/** Small pure helpers of the Flow Studio page (ADR 0015); the daemon is the one that checks a Flow. */

export const FLOW_NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** Why a name cannot be used for a new Flow, or "" when it can. `taken` are the names already in use (built-in or the owner's). */
export function nameProblem(name: string, taken: readonly string[]): string {
  if (!FLOW_NAME.test(name)) return "Use lowercase letters, digits and -, start with a letter, up to 40 characters.";
  if (taken.includes(name)) return `There is already a Flow named ${name}.`;
  return "";
}

/** The same Flow under a new name: only `metadata.name` changes, so comments and formatting stay. Undefined when the text has no such line. */
export function renamed(yaml: string, name: string): string | undefined {
  const re = /(^metadata:[ \t]*\r?\n(?:[ \t]+(?:#[^\n]*)?\r?\n)*[ \t]+name:[ \t]*)\S+/m;
  return re.test(yaml) ? yaml.replace(re, `$1${name}`) : undefined;
}
