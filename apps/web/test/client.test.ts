// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, setUnauthorizedHandler, tokenStore } from "../src/api/client.ts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  sessionStorage.clear();
  setUnauthorizedHandler(() => {});
});

describe("api", () => {
  it("sends the token as a bearer header and a JSON body", async () => {
    const fetchImpl = vi.fn(async () => json(200, { ok: 1 }));
    tokenStore.set("tok");
    expect(await api("POST", "/api/runs", { prompt: "x" }, tokenStore.get(), fetchImpl as unknown as typeof fetch)).toEqual({ ok: 1 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/runs");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer tok");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(init.body).toBe('{"prompt":"x"}');
  });

  it("turns an error response into an ApiError with the daemon's code and message", async () => {
    const fetchImpl = (async () => json(409, { error: "conflict", message: "already a project" })) as unknown as typeof fetch;
    await expect(api("POST", "/api/projects", {}, "t", fetchImpl)).rejects.toMatchObject({ status: 409, code: "conflict", message: "already a project" });
  });

  it("reports a daemon that cannot be reached, and a proxy page that is not JSON", async () => {
    await expect(api("GET", "/x", undefined, "t", (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch)).rejects.toMatchObject({ status: 0, code: "network" });
    await expect(api("GET", "/x", undefined, "t", (async () => new Response("<html>bad gateway</html>", { status: 502 })) as unknown as typeof fetch)).rejects.toMatchObject({ status: 502, message: "request failed (502)" });
  });

  it("signs the user out on a 401 for the current token, but not when checking another one", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    const unauthorized = (async () => json(401, { error: "unauthorized", message: "no" })) as unknown as typeof fetch;
    tokenStore.set("current");
    await expect(api("GET", "/x", undefined, "current", unauthorized)).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
    await expect(api("GET", "/x", undefined, "a-typo", unauthorized)).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("keeps the token in the tab's session storage only", () => {
    tokenStore.set("abc");
    expect(sessionStorage.getItem("manta.token")).toBe("abc");
    expect(localStorage.getItem("manta.token")).toBeNull();
    tokenStore.clear();
    expect(tokenStore.get()).toBeNull();
  });
});
