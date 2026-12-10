/** A small badge for a file in the tree and the tabs: a few letters in one of the theme's syntax colours (our own, no icon pack). */
export type Badge = { text: string; tone: "fn" | "string" | "type" | "keyword" | "muted" };

const BY_EXT: Record<string, Badge> = {
  ts: { text: "TS", tone: "fn" }, tsx: { text: "TSX", tone: "fn" }, mts: { text: "TS", tone: "fn" }, cts: { text: "TS", tone: "fn" },
  js: { text: "JS", tone: "string" }, jsx: { text: "JSX", tone: "string" }, mjs: { text: "JS", tone: "string" }, cjs: { text: "JS", tone: "string" },
  json: { text: "{}", tone: "string" }, jsonc: { text: "{}", tone: "string" },
  css: { text: "#", tone: "type" }, html: { text: "<>", tone: "keyword" }, htm: { text: "<>", tone: "keyword" }, vue: { text: "V", tone: "keyword" },
  md: { text: "MD", tone: "muted" }, markdown: { text: "MD", tone: "muted" }, py: { text: "PY", tone: "keyword" },
  yml: { text: "YML", tone: "type" }, yaml: { text: "YML", tone: "type" }, rs: { text: "RS", tone: "string" }, go: { text: "GO", tone: "fn" },
  sh: { text: "SH", tone: "muted" }, toml: { text: "TOML", tone: "type" }, lock: { text: "LK", tone: "muted" },
};

export function badgeOf(name: string): Badge {
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? BY_EXT[name.slice(dot + 1).toLowerCase()] : undefined) ?? { text: "·", tone: "muted" };
}

/** `src/components/App.tsx` as the parts of a breadcrumb. */
export const crumbsOf = (path: string): string[] => path.split("/").filter(Boolean);
