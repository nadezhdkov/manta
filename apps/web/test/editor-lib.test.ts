import { describe, expect, it } from "vitest";
import { languageOf, loadLanguage } from "../src/lib/editor-lang.ts";
import { closeTab, isDirty, labels, openTab, saveProblem, tabFrom, type Tab } from "../src/lib/editor-tabs.ts";
import { changedTree, hasMarks, marksOf, NO_MARKS } from "../src/lib/editor-diff.ts";
import type { FileDiff } from "../src/api/types.ts";
import { treeRows } from "../src/lib/editor-tree.ts";

const tab = (path: string, over: Partial<Tab> = {}): Tab => ({ path, text: "a", saved: "a", version: "v", truncated: false, holder: "human", ...over });

describe("editor language", () => {
  it("picks a language from the file name, and none for plain files", () => {
    expect(languageOf("src/app.ts")).toBe("javascript");
    expect(languageOf("a/b/App.VUE")).toBe("html");
    expect(languageOf("data.json")).toBe("json");
    expect(languageOf("compose.yml")).toBe("yaml");
    expect(languageOf("Makefile")).toBeNull();
    expect(languageOf(".gitignore")).toBeNull();
    expect(languageOf("notes.xyz")).toBeNull();
  });
  it("loads the language only when asked", async () => {
    expect(await loadLanguage("Makefile")).toBeNull();
    expect(await loadLanguage("x.json")).toBeTruthy();
  });
});

describe("editor tabs", () => {
  it("opens a file once and closes to the neighbour on the left", () => {
    let tabs = openTab([], tab("a"));
    tabs = openTab(tabs, tab("b"));
    tabs = openTab(tabs, tab("c"));
    expect(openTab(tabs, tab("b")).map((t) => t.path)).toEqual(["a", "b", "c"]);
    expect(closeTab(tabs, "b", "b")).toEqual({ tabs: [tabs[0], tabs[2]], current: "a" });
    expect(closeTab(tabs, "a", "a").current).toBe("b");
    expect(closeTab(tabs, "c", "a").current).toBe("a");
    expect(closeTab([tabs[0]!], "a", "a")).toEqual({ tabs: [], current: null });
  });
  it("knows a tab with unsaved text, and tells two files with the same name apart", () => {
    expect(isDirty(tab("a"))).toBe(false);
    expect(isDirty(tab("a", { text: "b" }))).toBe(true);
    const l = labels([tab("src/index.ts"), tab("test/index.ts"), tab("README.md")]);
    expect(l.get("src/index.ts")).toBe("index.ts · src");
    expect(l.get("README.md")).toBe("README.md");
  });
  it("reads a tab from a file, and explains refusals in words", () => {
    expect(tabFrom({ path: "a", size: 1, text: "x", truncated: false, version: "v1", holder: "agent" })).toMatchObject({ saved: "x", holder: "agent" });
    expect(saveProblem("changed", "m")).toContain("changed on disk");
    expect(saveProblem("not_held", "m")).toContain("An agent holds");
    expect(saveProblem("other", "plain")).toBe("plain");
  });
});

describe("file tree rows", () => {
  const dirs = new Map([
    ["", [{ name: "b.ts", kind: "file" as const }, { name: "src", kind: "dir" as const }, { name: "a.ts", kind: "file" as const }]],
    ["src", [{ name: "x.ts", kind: "file" as const }, { name: "lib", kind: "dir" as const }]],
  ]);
  it("lists folders first and opens a folder in place", () => {
    expect(treeRows(dirs, new Set()).map((r) => r.path)).toEqual(["src", "a.ts", "b.ts"]);
    const rows = treeRows(dirs, new Set(["src"]));
    expect(rows.map((r) => `${r.depth}:${r.path}`)).toEqual(["0:src", "1:src/lib", "1:src/x.ts", "0:a.ts", "0:b.ts"]);
    expect(rows[0]!.open).toBe(true);
  });
  it("does not show the children of a folder that is not loaded yet", () => {
    expect(treeRows(dirs, new Set(["src/lib"])).length).toBe(3);
  });
});

const L = (kind: "context" | "add" | "del", old: number | null, nw: number | null, text: string) => ({ kind, old, new: nw, text });
const fd = (over: Partial<FileDiff>): FileDiff => ({ path: "a.ts", status: "modified", binary: false, truncated: false, additions: 0, deletions: 0, hunks: [], ...over });

describe("changes of a file as marks", () => {
  it("reads added lines and removed lines (shown before the line that follows them)", () => {
    const m = marksOf(fd({ hunks: [{ header: "@@", lines: [L("context", 1, 1, "a"), L("del", 2, null, "b"), L("del", 3, null, "c"), L("add", null, 2, "B"), L("context", 4, 3, "d")] }] }));
    expect(m).toEqual({ added: [2], removed: [{ before: 2, lines: ["b", "c"] }] });
  });
  it("puts a removal at the end of a hunk after the last line, and starts hunks apart", () => {
    const m = marksOf(fd({ hunks: [
      { header: "@@ 1", lines: [L("context", 1, 1, "a"), L("del", 2, null, "b")] },
      { header: "@@ 2", lines: [L("add", null, 10, "x"), L("add", null, 11, "y")] },
    ] }));
    expect(m).toEqual({ added: [10, 11], removed: [{ before: 2, lines: ["b"] }] });
  });
  it("gives nothing for no diff or a binary one, and knows when there is something to draw", () => {
    expect(marksOf(undefined)).toBe(NO_MARKS);
    expect(marksOf(fd({ binary: true }))).toBe(NO_MARKS);
    expect(hasMarks(NO_MARKS)).toBe(false);
    expect(hasMarks({ added: [1], removed: [] })).toBe(true);
  });
  it("lists changed files and the folders around them", () => {
    const t = changedTree([fd({ path: "src/ui/a.ts" }), fd({ path: "README.md", status: "added" })]);
    expect([...t.dirs].sort()).toEqual(["src", "src/ui"]);
    expect(t.files.get("README.md")).toBe("added");
  });
});

import { fuzzy, splitMatches } from "../src/lib/editor-find.ts";
import { dropTabs, moveTabs } from "../src/lib/editor-tabs.ts";

describe("go to file", () => {
  const paths = ["src/components/AgentPanel.tsx", "src/app/agent.ts", "docs/agents.md", "src/lib/utils.ts", "README.md", "src/a/b/c/deep-file.ts"];
  it("matches letters in order and ranks the file's own name first", () => {
    expect(fuzzy(paths, "agent")[0]).toBe("src/app/agent.ts");
    expect(fuzzy(paths, "agent")).toContain("docs/agents.md");
    expect(fuzzy(paths, "ap")[0]).toBe("src/components/AgentPanel.tsx");
    expect(fuzzy(paths, "zzz")).toEqual([]);
    expect(fuzzy(paths, "READ")).toEqual(["README.md"]);
  });
  it("shows the first paths for an empty query, and respects the limit", () => {
    expect(fuzzy(paths, "", 2)).toEqual(paths.slice(0, 2));
    expect(fuzzy(paths, "s", 3)).toHaveLength(3);
    expect(fuzzy(paths, "src\\lib")[0]).toBe("src/lib/utils.ts");
  });
});

describe("tabs after a move or a delete", () => {
  const tabs = [tab("src/a.ts", { text: "edited", saved: "a" }), tab("src/ui/b.ts"), tab("README.md")];
  it("follows a renamed file or folder with its text kept", () => {
    const r = moveTabs(tabs, "src", "lib", "src/ui/b.ts");
    expect(r.tabs.map((t) => t.path)).toEqual(["lib/a.ts", "lib/ui/b.ts", "README.md"]);
    expect(r.tabs[0]!.text).toBe("edited");
    expect(r.current).toBe("lib/ui/b.ts");
    expect(moveTabs(tabs, "src/a", "x", null).tabs.map((t) => t.path)).toEqual(["src/a.ts", "src/ui/b.ts", "README.md"]); // "src/a" is not "src/a.ts"
  });
  it("closes the tabs of a deleted file or folder and picks a neighbour", () => {
    expect(dropTabs(tabs, "src", "src/ui/b.ts")).toEqual({ tabs: [tabs[2]], current: "README.md" });
    expect(dropTabs(tabs, "README.md", "src/a.ts")).toEqual({ tabs: [tabs[0], tabs[1]], current: "src/a.ts" });
    expect(dropTabs(tabs, "nope", null)).toEqual({ tabs, current: null });
  });
});

describe("highlighting a search hit", () => {
  it("cuts a line around every match, as text", () => {
    expect(splitMatches("a.b a.b!", "a.b", false)).toEqual([{ text: "a.b", hit: true }, { text: " ", hit: false }, { text: "a.b", hit: true }, { text: "!", hit: false }]);
    expect(splitMatches("Find ME", "me", false).map((p) => p.hit)).toEqual([false, true]);
    expect(splitMatches("Find ME", "me", true)).toEqual([{ text: "Find ME", hit: false }]);
    expect(splitMatches("x", "", false)).toEqual([{ text: "x", hit: false }]);
  });
});

describe("dropTarget", () => {
  it("puts a dragged path under the folder it is dropped on, and refuses drops that do nothing or would be wrong", async () => {
    const { dropTarget } = await import("../src/lib/editor-tree.ts");
    expect(dropTarget("a.ts", "src")).toBe("src/a.ts");
    expect(dropTarget("src/a.ts", "")).toBe("a.ts");
    expect(dropTarget("src/a.ts", "docs/deep")).toBe("docs/deep/a.ts");
    expect(dropTarget("src", "docs")).toBe("docs/src");
    expect(dropTarget("src/a.ts", "src")).toBeNull(); // already there
    expect(dropTarget("a.ts", "")).toBeNull();
    expect(dropTarget("src", "src")).toBeNull(); // onto itself
    expect(dropTarget("src", "src/deep")).toBeNull(); // into its own contents
    expect(dropTarget("src", "srcs")).toBe("srcs/src"); // a folder that only starts the same
  });
});
