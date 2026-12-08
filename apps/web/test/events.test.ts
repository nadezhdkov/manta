import { describe, expect, it } from "vitest";
import { createSseParser, followEvents, type SseMessage } from "../src/api/events.ts";
import type { MantaEvent } from "../src/api/types.ts";

const ev = (seq: number): MantaEvent => ({ id: `evt_${seq}`, seq, ts: "2026-12-08T12:00:00Z", type: "task.progress", run_id: "run_1", task_id: null, actor: { kind: "system" }, payload: { message: `m${seq}` } });
const frame = (e: MantaEvent) => `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;

describe("createSseParser", () => {
  const collect = () => {
    const out: SseMessage[] = [];
    return { out, parser: createSseParser((m) => out.push(m)) };
  };

  it("reads id, event and data, however the text is cut", () => {
    const { out, parser } = collect();
    const text = "id: 7\nevent: run.created\ndata: {\"a\":1}\n\n";
    for (const ch of text) parser.push(ch);
    expect(out).toEqual([{ id: "7", event: "run.created", data: '{"a":1}' }]);
  });

  it("drops comments and keep-alives, joins multi-line data, accepts CRLF", () => {
    const { out, parser } = collect();
    parser.push(": connected\n\n: keep-alive\n\ndata: a\ndata: b\n\nid: 2\r\ndata: c\r\n\r\n");
    expect(out).toEqual([{ data: "a\nb" }, { id: "2", data: "c" }]);
  });

  it("waits for the blank line before delivering", () => {
    const { out, parser } = collect();
    parser.push("data: x\n");
    expect(out).toEqual([]);
    parser.push("\n");
    expect(out).toHaveLength(1);
  });
});

function streamOf(...chunks: string[]): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("followEvents", () => {
  it("delivers events with the token in a header, never in the URL", async () => {
    const seen: MantaEvent[] = [];
    const calls: { url: string; auth: string | null }[] = [];
    const abort = new AbortController();
    await followEvents({
      token: () => "secret-token",
      signal: abort.signal,
      onEvent: (e) => (seen.push(e), seen.length === 2 && abort.abort()),
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, auth: new Headers(init.headers).get("authorization") });
        return streamOf(": connected\n\n", frame(ev(1)), frame(ev(2)));
      }) as typeof fetch,
    });
    expect(seen.map((e) => e.seq)).toEqual([1, 2]);
    expect(calls[0]).toEqual({ url: "/api/events?after=0", auth: "Bearer secret-token" });
    expect(calls[0]!.url).not.toContain("secret");
  });

  it("reconnects from the last seq it saw, and does not repeat an event", async () => {
    const seen: number[] = [];
    const urls: string[] = [];
    const abort = new AbortController();
    const responses = [streamOf(frame(ev(1)), frame(ev(2))), streamOf(frame(ev(2)), frame(ev(3)))];
    await followEvents({
      token: () => "t",
      signal: abort.signal,
      retryMs: 1,
      onEvent: (e) => (seen.push(e.seq), e.seq === 3 && abort.abort()),
      fetchImpl: (async (url: string) => (urls.push(url), responses.shift() ?? streamOf())) as typeof fetch,
    });
    expect(urls).toEqual(["/api/events?after=0", "/api/events?after=2"]);
    expect(seen).toEqual([1, 2, 3]);
  });

  it("retries after a failure with a growing delay, reporting the state", async () => {
    const states: string[] = [];
    const abort = new AbortController();
    let n = 0;
    await followEvents({
      token: () => "t",
      signal: abort.signal,
      retryMs: 1,
      onState: (s) => states.push(s),
      onEvent: () => abort.abort(),
      fetchImpl: (async () => {
        if (n++ < 2) throw new TypeError("network down");
        return streamOf(frame(ev(1)));
      }) as typeof fetch,
    });
    expect(states).toEqual(["reconnecting", "reconnecting", "connected"]);
  });

  it("stops at once on a 401: the token is wrong, retrying cannot help", async () => {
    const states: string[] = [];
    let calls = 0;
    await followEvents({
      token: () => "bad",
      signal: new AbortController().signal,
      onState: (s) => states.push(s),
      onEvent: () => {},
      fetchImpl: (async () => (calls++, new Response("{}", { status: 401 }))) as typeof fetch,
    });
    expect(calls).toBe(1);
    expect(states).toEqual(["unauthorized"]);
  });

  it("skips a malformed message instead of dying", async () => {
    const seen: number[] = [];
    const abort = new AbortController();
    await followEvents({
      token: () => "t",
      signal: abort.signal,
      onEvent: (e) => (seen.push(e.seq), abort.abort()),
      fetchImpl: (async () => streamOf("data: not json\n\n", frame(ev(5)))) as typeof fetch,
    });
    expect(seen).toEqual([5]);
  });
});
