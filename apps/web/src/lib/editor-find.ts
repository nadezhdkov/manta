/**
 * "Go to file": which paths match what was typed. The letters must appear in order (a subsequence), case ignored; a better
 * match is one in the file's name rather than its folders, at the start of a word, in a row, in a shorter path.
 */
export function fuzzy(paths: readonly string[], query: string, limit = 12): string[] {
  const q = query.trim().toLowerCase().replaceAll("\\", "/");
  if (!q) return paths.slice(0, limit);
  const scored: Array<{ path: string; score: number }> = [];
  for (const path of paths) {
    const score = scoreOf(path, q);
    if (score !== null) scored.push({ path, score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((s) => s.path);
}

/** The best of: the letters found anywhere in the path, and the letters found inside the file's name alone (so `agent` is not matched through the `a` of `app/`). */
function scoreOf(path: string, q: string): number | null {
  const lower = path.toLowerCase();
  const nameStart = lower.lastIndexOf("/") + 1;
  const whole = walkLetters(lower, q, 0, nameStart);
  const inName = walkLetters(lower, q, nameStart, nameStart);
  const best = whole === null ? inName : inName === null ? whole : Math.max(whole, inName);
  if (best === null) return null;
  let score = best;
  const name = lower.slice(nameStart);
  if (name.includes(q)) score += 20; // the whole query is in the name
  if (name.startsWith(q)) score += 20;
  if (name.split(".")[0] === q) score += 10; // the name without its extension is exactly the query
  return score - path.length * 0.05;
}

/** Finds the letters of `q` in order from `from`; null if one is missing. */
function walkLetters(lower: string, q: string, from: number, nameStart: number): number | null {
  let at = from - 1;
  let score = 0;
  let run = 0;
  for (const ch of q) {
    const next = lower.indexOf(ch, at + 1);
    if (next < 0) return null;
    run = next === at + 1 ? run + 1 : 0;
    score += 1 + run * 2; // letters in a row count more
    if (next >= nameStart) score += 2; // in the file's own name
    const before = lower[next - 1];
    if (next === 0 || before === "/" || before === "." || before === "-" || before === "_") score += 3; // start of a word
    at = next;
  }
  return score;
}

/** A line cut into the parts that match `query` and the parts around them, for highlighting. Plain text: a match is never a pattern. */
export function splitMatches(text: string, query: string, caseSensitive: boolean): Array<{ text: string; hit: boolean }> {
  if (!query) return [{ text, hit: false }];
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const parts: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (;;) {
    const i = hay.indexOf(needle, at);
    if (i < 0) break;
    if (i > at) parts.push({ text: text.slice(at, i), hit: false });
    parts.push({ text: text.slice(i, i + needle.length), hit: true });
    at = i + needle.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts.length ? parts : [{ text, hit: false }];
}
