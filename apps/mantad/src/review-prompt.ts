/**
 * The owner's review notes as the prompt of a follow-up run. The notes are the owner's own words (an instruction), but
 * the file names come from the repository (data), so they are shown as quoted code and stripped of anything that could
 * break out of a line.
 */
export type ReviewNote = { file: string; side: "old" | "new"; line: number; text: string };

export const MAX_NOTES = 100;
export const MAX_NOTE_CHARS = 4000;

export class ReviewError extends Error {}

const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f`]/g, " ").trim();

export function parseNotes(raw: unknown): ReviewNote[] {
  if (!Array.isArray(raw)) throw new ReviewError("notes must be a list");
  if (raw.length > MAX_NOTES) throw new ReviewError(`at most ${MAX_NOTES} notes at a time`);
  return raw.map((n, i) => {
    const o = (n ?? {}) as Record<string, unknown>;
    if (typeof o.file !== "string" || !o.file || o.file.length > 400) throw new ReviewError(`note ${i + 1}: file is missing or too long`);
    if (o.side !== "old" && o.side !== "new") throw new ReviewError(`note ${i + 1}: side must be "old" or "new"`);
    if (!Number.isInteger(o.line) || (o.line as number) < 1) throw new ReviewError(`note ${i + 1}: line must be a positive integer`);
    if (typeof o.text !== "string" || !o.text.trim()) throw new ReviewError(`note ${i + 1}: the note is empty`);
    if (o.text.length > MAX_NOTE_CHARS) throw new ReviewError(`note ${i + 1}: longer than ${MAX_NOTE_CHARS} characters`);
    return { file: o.file, side: o.side, line: o.line as number, text: o.text.trim() };
  });
}

export function reviewPrompt(notes: ReviewNote[], message?: string): string {
  const byFile = new Map<string, ReviewNote[]>();
  for (const n of notes) byFile.set(n.file, [...(byFile.get(n.file) ?? []), n]);
  const parts = [
    "The owner reviewed the changes already in this workspace and has notes. Address each one, keep the changes small, run the checks, and do not commit. A line number refers to the new version of the file unless it says it is the old one.",
  ];
  if (message?.trim()) parts.push(`General note: ${message.trim()}`);
  for (const [file, list] of byFile) {
    parts.push(`File \`${clean(file)}\`:`);
    for (const n of list.sort((a, b) => a.line - b.line)) parts.push(`- line ${n.line}${n.side === "old" ? " (old version)" : ""}: ${n.text}`);
  }
  return parts.join("\n");
}
