// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { commentsAt, loadComments, makeComment, saveComments } from "../src/lib/review.ts";

beforeEach(() => localStorage.clear());

describe("review comments", () => {
  it("are kept per workspace and come back as saved", () => {
    const a = makeComment("src/a.ts", "new", 12, "  rename this  ");
    saveComments("ws_1", [a]);
    expect(loadComments("ws_1")).toEqual([a]);
    expect(a.text).toBe("rename this");
    expect(loadComments("ws_2")).toEqual([]);
    saveComments("ws_1", []);
    expect(localStorage.getItem("manta.review.ws_1")).toBeNull();
  });

  it("ignore damaged storage instead of failing", () => {
    localStorage.setItem("manta.review.ws_1", "{not json");
    expect(loadComments("ws_1")).toEqual([]);
    localStorage.setItem("manta.review.ws_1", JSON.stringify([{ id: "x" }, { id: "c", file: "a", side: "new", line: 1, text: "ok", created_at: "t" }]));
    expect(loadComments("ws_1").map((c) => c.id)).toEqual(["c"]);
  });

  it("find the comments of one line and side, oldest first", () => {
    const early = makeComment("a.ts", "new", 3, "first", new Date("2026-12-09T10:00:00Z"));
    const late = makeComment("a.ts", "new", 3, "second", new Date("2026-12-09T11:00:00Z"));
    const other = makeComment("a.ts", "old", 3, "old side");
    expect(commentsAt([late, other, early], "a.ts", "new", 3).map((c) => c.text)).toEqual(["first", "second"]);
    expect(commentsAt([early], "b.ts", "new", 3)).toEqual([]);
    expect(commentsAt([early], "a.ts", "new", null)).toEqual([]);
  });
});
