import { describe, expect, it } from "vitest";
import { loginLink, openCommand, parseListening } from "../src/launch.ts";

describe("the launcher", () => {
  it("finds the address in the daemon's first log line", () => {
    expect(parseListening("mantad listening on http://127.0.0.1:7777 (home /h, token in /h/token)")).toBe("http://127.0.0.1:7777");
    expect(parseListening("mantad listening on http://127.0.0.1:8080 behind nginx (/usr/bin/nginx) (home /h)")).toBe("http://127.0.0.1:8080");
    expect(parseListening("mantad: nginx not found")).toBeUndefined();
  });

  it("puts the token in the fragment (never sent to a server), encoded, and trims it", () => {
    const link = loginLink("http://127.0.0.1:7777/", " ab+c/d\n");
    expect(link).toBe("http://127.0.0.1:7777/sign-in#token=ab%2Bc%2Fd");
    expect(new URL(link).search).toBe("");
    expect(new URL(link).hash).toContain("token=");
  });

  it("opens the browser with the platform's own command", () => {
    expect(openCommand("linux", "http://x")).toEqual(["xdg-open", ["http://x"]]);
    expect(openCommand("darwin", "http://x")).toEqual(["open", ["http://x"]]);
    expect(openCommand("win32", "http://x")[0]).toBe("cmd");
  });
});
