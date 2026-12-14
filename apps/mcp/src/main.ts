#!/usr/bin/env node
import { connect, pair, serve } from "./index.ts";

const [cmd, code, ...name] = process.argv.slice(2);
try {
  if (cmd === "pair") {
    if (!code) throw new Error("usage: manta-mcp pair <code> [name]");
    console.error(`paired; token saved in ${await pair(process.env, code, name.join(" ") || undefined)}`);
  } else if (cmd === undefined || cmd === "serve") {
    await serve(connect(process.env), process.stdin, (l) => process.stdout.write(`${l}\n`));
  } else throw new Error("usage: manta-mcp [serve] | manta-mcp pair <code> [name]");
} catch (e) {
  console.error(`manta-mcp: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
