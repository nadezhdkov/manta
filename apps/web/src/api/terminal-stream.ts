import { createSseParser } from "./events.ts";

/**
 * A terminal's output as server-sent events over `fetch` (the token goes in a header, never in the URL). It replays what the
 * daemon kept after the last id seen, follows live, and reconnects from where it stopped. `exit` ends it for good; a 404
 * means the terminal is gone, which ends it too.
 */
export type TerminalStreamOptions = {
  id: string;
  token: () => string | null;
  onOutput: (data: string) => void;
  onEnd: () => void;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  retryMs?: number;
};

export async function followTerminal(o: TerminalStreamOptions): Promise<void> {
  const doFetch = o.fetchImpl ?? fetch;
  let last = 0;
  let delay = o.retryMs ?? 500;
  while (!o.signal.aborted) {
    try {
      const res = await doFetch(`/api/terminals/${encodeURIComponent(o.id)}/stream?after=${last}`, { headers: { authorization: `Bearer ${o.token() ?? ""}`, accept: "text/event-stream" }, signal: o.signal });
      if (res.status === 404 || res.status === 401 || res.status === 403) return o.onEnd();
      if (!res.ok || !res.body) throw new Error(`terminal stream: ${res.status}`);
      delay = o.retryMs ?? 500;
      const decoder = new TextDecoder();
      let ended = false;
      const parser = createSseParser((m) => {
        const seq = Number(m.id ?? 0);
        if (m.event === "exit") {
          ended = true;
        } else if (m.event === "output" && seq > last) {
          last = seq;
          try {
            o.onOutput(JSON.parse(m.data) as string);
          } catch {
            // a malformed message is skipped
          }
        }
      });
      const reader = res.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      if (ended) return o.onEnd();
    } catch {
      if (o.signal.aborted) return;
    }
    if (o.signal.aborted) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, delay);
      o.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });
    delay = Math.min(delay * 2, 8000);
  }
}
