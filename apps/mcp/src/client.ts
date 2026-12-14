export type Conn = { url: string; token: string };

/** One call to the Core API with the agent client's token. The daemon decides what this token may do; errors carry its message, never the token. */
export async function call<T = unknown>(conn: Conn, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${conn.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${conn.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error(`cannot reach Manta at ${conn.url}: is it running?`);
  }
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // keep the text
  }
  if (!res.ok) throw new Error(res.status === 401 ? "the token was refused: pair this client again" : typeof data === "object" && data !== null && "message" in data ? String((data as { message: unknown }).message) : `HTTP ${res.status}`);
  return data as T;
}
