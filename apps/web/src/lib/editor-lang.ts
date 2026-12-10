import type { Extension } from "@codemirror/state";

/**
 * Which language a file is, by its name. Each language is its own chunk, loaded when a file of that kind is opened, so the
 * app does not carry all of them. To add one: a package in `apps/web/package.json`, a line in `LOADERS`, and extensions in `EXT`.
 * Later (docs/roadmap.md, "own editor"): the rest of the languages through `@codemirror/language-data`, and language servers.
 */
const LOADERS = {
  javascript: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true, typescript: true }),
  json: async () => (await import("@codemirror/lang-json")).json(),
  css: async () => (await import("@codemirror/lang-css")).css(),
  html: async () => (await import("@codemirror/lang-html")).html(),
  markdown: async () => (await import("@codemirror/lang-markdown")).markdown(),
  python: async () => (await import("@codemirror/lang-python")).python(),
  yaml: async () => (await import("@codemirror/lang-yaml")).yaml(),
} satisfies Record<string, () => Promise<Extension>>;

export type LanguageId = keyof typeof LOADERS;

const EXT: Record<string, LanguageId> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "javascript", mts: "javascript", cts: "javascript", tsx: "javascript",
  json: "json", jsonc: "json", css: "css", html: "html", htm: "html", vue: "html", md: "markdown", markdown: "markdown",
  py: "python", yml: "yaml", yaml: "yaml",
};

/** The language of a path, or null (plain text). `Dockerfile`-style names and dotfiles have no language yet. */
export function languageOf(path: string): LanguageId | null {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return EXT[name.slice(dot + 1).toLowerCase()] ?? null;
}

export async function loadLanguage(path: string): Promise<Extension | null> {
  const id = languageOf(path);
  return id ? LOADERS[id]() : null;
}
