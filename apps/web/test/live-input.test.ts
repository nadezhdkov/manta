import { describe, expect, it } from "vitest";
import { liveBytes, liveDiff } from "../src/lib/live-input.ts";

describe("live typing", () => {
  it("sends only what is new when text is added", () => {
    expect(liveBytes("", "olá")).toBe("olá");
    expect(liveBytes("olá", "olá mundo")).toBe(" mundo");
  });
  it("accepts a suggested word without sending the word again", () => {
    expect(liveBytes("obri", "obrigado")).toBe("gado");
  });
  it("a correction that rewrites the word is Backspaces then the new word (abcd → ABCD)", () => {
    expect(liveDiff("abcd", "ABCD")).toEqual({ backspaces: 4, text: "ABCD" });
    expect(liveBytes("abcd", "ABCD")).toBe("\x7f\x7f\x7f\x7fABCD");
  });
  it("the keyboard rewriting the whole composed line does not send it all again", () => {
    expect(liveBytes("olá mundo ação obri", "olá mundo ação obrigado")).toBe("gado");
  });
  it("deleting is one Backspace per character, and nothing else", () => {
    expect(liveBytes("abc", "a")).toBe("\x7f\x7f");
    expect(liveBytes("abc", "abc")).toBe("");
  });
  it("an accent that the keyboard composes later replaces only that letter", () => {
    expect(liveBytes("ac", "aç")).toBe("\x7fç");
    expect(liveBytes("nao", "não")).toBe("\x7f\x7fão");
  });
  it("an emoji is one character, with its modifiers", () => {
    expect(liveDiff("a👍🏽", "a")).toEqual({ backspaces: 1, text: "" });
    expect(liveDiff("a👍", "a👍🏽").backspaces).toBe(1); // the tone changed: the emoji is replaced whole
  });
  it("a new line from the keyboard is a carriage return", () => {
    expect(liveBytes("a", "a\nb")).toBe("\rb");
  });
});
