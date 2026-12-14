import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { resolveMantaHome } from "@manta/contracts";
import { type Conn } from "./client.ts";
import { handle } from "./server.ts";

export { handle, TOOLS } from "./server.ts";

export const tokenFile = (env: Readonly<Record<string, string | undefined>>, userHome = homedir()): string => join(resolveMantaHome(env, userHome), "mcp-token");
export const baseUrl = (env: Readonly<Record<string, string | undefined>>): string => (env.MANTA_URL?.trim() || "http://127.0.0.1:7777").replace(/\/+$/, "");

/** Trades a pairing code (asked for as an "agent client" in Devices) for this client's own token, kept in a private file. The token is not printed. */
export async function pair(env: Readonly<Record<string, string | undefined>>, code: string, name = "MCP client", userHome = homedir()): Promise<string> {
  const res = await fetch(`${baseUrl(env)}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
  const data = (await res.json().catch(() => ({}))) as { token?: string; message?: string };
  if (!res.ok || !data.token) throw new Error(data.message ?? `pairing failed (HTTP ${res.status})`);
  const file = tokenFile(env, userHome);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${data.token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

export function connect(env: Readonly<Record<string, string | undefined>>, userHome = homedir()): Conn {
  const token = env.MANTA_MCP_TOKEN?.trim() || (() => { try { return readFileSync(tokenFile(env, userHome), "utf8").trim(); } catch { return ""; } })();
  if (!token) throw new Error("no token: ask for a code in Manta (Devices, agent client), then run `manta-mcp pair <code>`");
  return { url: baseUrl(env), token };
}

/** The stdio loop: one JSON-RPC message per line in, one per line out. Nothing else is ever written to stdout. */
export async function serve(conn: Conn, input: NodeJS.ReadableStream, out: (line: string) => void): Promise<void> {
  const rl = createInterface({ input });
  const pending: Promise<void>[] = [];
  for await (const line of rl) {
    if (!line.trim()) continue;
    pending.push(
      (async () => {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return out(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
        }
        const answer = await handle(conn, msg);
        if (answer) out(JSON.stringify(answer));
      })(),
    );
  }
  await Promise.all(pending);
}
