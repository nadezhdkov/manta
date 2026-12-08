import type { MantaEvent } from "./types.ts";

/**
 * Server-sent events over `fetch`, not `EventSource`: `EventSource` cannot send an Authorization header, which would put
 * the token in the URL (and in logs). This reads the same stream and reconnects from the last id it saw.
 */

export type SseMessage = { id?: string; event?: string; data: string };

/** Splits a stream into messages; feed it text as it arrives. Comments (`:`) are dropped. */
export function createSseParser(onMessage: (m: SseMessage) => void): { push(text: string): void } {
  let buffer = "";
  return {
    push(text) {
      buffer += text;
      for (;;) {
        const end = buffer.search(/\r?\n\r?\n/);
        if (end < 0) return;
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
        let id: string | undefined;
        let event: string | undefined;
        const data: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith(":") || line === "") continue;
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "id") id = value;
          else if (field === "event") event = value;
          else if (field === "data") data.push(value);
        }
        if (data.length) onMessage({ ...(id !== undefined ? { id } : {}), ...(event !== undefined ? { event } : {}), data: data.join("\n") });
      }
    },
  };
}

export type StreamOptions = {
  token: () => string | null;
  onEvent: (event: MantaEvent) => void;
  /** Called with the connection state, for a "reconnecting" hint. */
  onState?: (state: "connected" | "reconnecting" | "unauthorized") => void;
  signal: AbortSignal;
  /** Start after this seq. */
  after?: number;
  fetchImpl?: typeof fetch;
  /** Delay before reconnecting, doubled up to `maxDelayMs`. */
  retryMs?: number;
  maxDelayMs?: number;
};

/** Follows `/api/events` until aborted, reconnecting from the last seq. A 401 stops it: the token is wrong. */
export async function followEvents(o: StreamOptions): Promise<void> {
  const doFetch = o.fetchImpl ?? fetch;
  let last = o.after ?? 0;
  let delay = o.retryMs ?? 1000;
  while (!o.signal.aborted) {
    try {
      const res = await doFetch(`/api/events?after=${last}`, { headers: { authorization: `Bearer ${o.token() ?? ""}`, accept: "text/event-stream" }, signal: o.signal });
      if (res.status === 401) return o.onState?.("unauthorized");
      if (!res.ok || !res.body) throw new Error(`events: ${res.status}`);
      o.onState?.("connected");
      delay = o.retryMs ?? 1000;
      const decoder = new TextDecoder();
      const parser = createSseParser((m) => {
        try {
          const event = JSON.parse(m.data) as MantaEvent;
          if (typeof event.seq === "number" && event.seq > last) {
            last = event.seq;
            o.onEvent(event);
          }
        } catch {
          // A malformed message is skipped, not fatal.
        }
      });
      const reader = res.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch {
      if (o.signal.aborted) return;
    }
    if (o.signal.aborted) return;
    o.onState?.("reconnecting");
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, delay);
      o.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });
    delay = Math.min(delay * 2, o.maxDelayMs ?? 15_000);
  }
}
