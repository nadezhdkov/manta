// Live mode: the idea (a text field whose changes are sent to the terminal as a diff, so a phone keyboard's suggestions and corrections
// come out right) is Orca's; the code is written here.

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
// A terminal's Backspace takes one character; an emoji (with its joiners and modifiers) is one character to the person.
const parts = (s: string): string[] => (segmenter ? Array.from(segmenter.segment(s), (p) => p.segment) : Array.from(s));

/** What a terminal must receive to turn what the field held into what it holds now: Backspaces for what went away, then the new text. */
export function liveDiff(previous: string, next: string): { backspaces: number; text: string } {
  const a = parts(previous);
  const b = parts(next);
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common += 1;
  return { backspaces: a.length - common, text: b.slice(common).join("") };
}

/** The bytes for that change. A Backspace is DEL (0x7f), what terminals expect from a phone. */
export function liveBytes(previous: string, next: string): string {
  const { backspaces, text } = liveDiff(previous, next);
  return "\x7f".repeat(backspaces) + text.replace(/\r?\n/g, "\r");
}

/** Past this many characters the field starts over (what it held is already in the terminal). */
export const LIVE_RESET_AT = 200;
