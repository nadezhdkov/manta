// Ported from Navarch (packages/contracts/src/redact.ts, MIT, same owner).
/**
 * Secret redaction for logs and event payloads (spec §6.1.5, threat T7).
 * Patterns cover well-known token formats; values registered at runtime are redacted verbatim.
 */
/**
 * `sk-` is also the end of ordinary words (`task-`, `risk-`, `disk-`), so an `sk-` key does not start in the middle of a word:
 * `manta/task-run_01…` and `risk-assessment-for-the-release` must come out as they went in (branch names and paths the store keeps).
 * The other prefixes (`ghp_`, `github_pat_`, `xox?-`, `AKIA`, `mtd_`) are not the end of any ordinary word, and a token glued to the
 * text before it is still a token, so they have no such rule.
 */
const NOT_IN_WORD = "(?<![A-Za-z0-9])";
const patterns: RegExp[] = [
  new RegExp(`${NOT_IN_WORD}sk-ant-[A-Za-z0-9_-]{10,}`, "g"),
  new RegExp(`${NOT_IN_WORD}sk-(?:proj-)?[A-Za-z0-9_-]{20,}`, "g"),
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  // Manta device access and refresh tokens.
  /mt[dr]_[A-Za-z0-9_.-]{20,}/g,
];

const known = new Set<string>();

export function registerSecret(value: string): void {
  if (value.length >= 8) known.add(value);
}

/**
 * A PEM private key, from its BEGIN line to the first END line after it. Done in one pass instead of
 * `BEGIN[\s\S]*?END`: that pattern rescans to the end of the text from every BEGIN when no END
 * follows, which is quadratic on text a repository controls (CodeQL js/polynomial-redos).
 */
const keyBegin = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
const keyEnd = /-----END [A-Z ]*PRIVATE KEY-----/g;

function redactPrivateKeys(text: string): string {
  let out = "";
  let from = 0;
  keyBegin.lastIndex = 0;
  for (;;) {
    const begin = keyBegin.exec(text);
    if (!begin) break;
    keyEnd.lastIndex = begin.index + begin[0].length;
    const end = keyEnd.exec(text);
    // No END after this BEGIN means none after a later one either: stop scanning.
    if (!end) break;
    out += `${text.slice(from, begin.index)}[REDACTED]`;
    from = end.index + end[0].length;
    keyBegin.lastIndex = from;
  }
  return out + text.slice(from);
}

export function redact(text: string): string {
  let out = text;
  for (const value of known) out = out.split(value).join("[REDACTED]");
  for (const pattern of patterns) out = out.replace(pattern, "[REDACTED]");
  return redactPrivateKeys(out);
}

/**
 * `redact` applied to every string inside a JSON value (arrays and plain objects included), returning a new value of the same shape.
 * Keys are left alone. The event store runs this on every payload it writes, so no caller has to remember to.
 */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redactDeep(v)])) as T;
  }
  return value;
}
