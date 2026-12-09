/** The keys a phone keyboard lacks, as the bytes a terminal expects. */
export type KeyDef = { id: string; label: string; data: string; aria: string };

export const KEYS: readonly KeyDef[] = [
  { id: "esc", label: "Esc", data: "\x1b", aria: "Escape" },
  { id: "tab", label: "Tab", data: "\t", aria: "Tab" },
  { id: "up", label: "↑", data: "\x1b[A", aria: "Arrow up" },
  { id: "down", label: "↓", data: "\x1b[B", aria: "Arrow down" },
  { id: "left", label: "←", data: "\x1b[D", aria: "Arrow left" },
  { id: "right", label: "→", data: "\x1b[C", aria: "Arrow right" },
  { id: "home", label: "Home", data: "\x1b[H", aria: "Home" },
  { id: "end", label: "End", data: "\x1b[F", aria: "End" },
  { id: "pipe", label: "|", data: "|", aria: "Pipe" },
  { id: "slash", label: "/", data: "/", aria: "Slash" },
  { id: "tilde", label: "~", data: "~", aria: "Tilde" },
  { id: "dash", label: "-", data: "-", aria: "Dash" },
  { id: "ctrl-c", label: "^C", data: "\x03", aria: "Control C: interrupt" },
  { id: "ctrl-d", label: "^D", data: "\x04", aria: "Control D: end of input" },
];

/**
 * What Ctrl does to one typed character: letters become their control code (Ctrl+C is 0x03), a few punctuation marks have
 * theirs, anything else (and anything longer than one character, such as an escape sequence or pasted text) is unchanged.
 */
export function applyCtrl(data: string): string {
  if (data.length !== 1) return data;
  const c = data.toUpperCase().charCodeAt(0);
  if (c >= 65 && c <= 90) return String.fromCharCode(c - 64);
  const map: Record<string, number> = { "@": 0, "[": 27, "\\": 28, "]": 29, "^": 30, _: 31, "?": 127 };
  return data in map ? String.fromCharCode(map[data]!) : data;
}
