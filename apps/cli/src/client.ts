import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveMantaHome } from "@manta/contracts";

export class CliError extends Error {
  readonly exit: number;
  constructor(message: string, exit = 1) {
    super(message);
    this.exit = exit;
  }
}

export type Conn = { url: string; token: string };

/** Where the daemon is and how to sign in: `MANTA_URL` (default http://127.0.0.1:7777) and `MANTA_TOKEN` or the token file in the Manta home. */
export function connection(env: Readonly<Record<string, string | undefined>>, userHome = homedir()): Conn {
  const url = (env.MANTA_URL?.trim() || "http://127.0.0.1:7777").replace(/\/+$/, "");
  let token = env.MANTA_TOKEN?.trim();
  if (!token) {
    const file = join(resolveMantaHome(env, userHome), "token");
    try {
      token = readFileSync(file, "utf8").trim();
    } catch {
      throw new CliError(`no token: set MANTA_TOKEN, or start Manta so that ${file} exists (\`make start\`)`, 2);
    }
  }
  if (!token) throw new CliError("the token is empty", 2);
  return { url, token };
}

/** One call to the Core API. Errors carry the daemon's own message; the token is never part of one. */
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
    throw new CliError(`cannot reach Manta at ${conn.url}: is it running? (\`make start\`)`, 3);
  }
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // not JSON: keep the text
  }
  if (!res.ok) {
    const message = typeof data === "object" && data !== null && "message" in data ? String((data as { message: unknown }).message) : `HTTP ${res.status}`;
    throw new CliError(res.status === 401 ? "the token was refused (wrong MANTA_TOKEN or token file?)" : message, res.status === 401 ? 2 : 1);
  }
  return data as T;
}
