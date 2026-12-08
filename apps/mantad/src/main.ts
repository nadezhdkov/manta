#!/usr/bin/env node
import { resolveMantaHome } from "@manta/contracts";
import { homedir } from "node:os";
import { DEFAULT_PORT, Daemon } from "./daemon.ts";

const home = resolveMantaHome(process.env, homedir());
const port = process.env.MANTA_PORT ? Number(process.env.MANTA_PORT) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`MANTA_PORT must be a port number, got "${process.env.MANTA_PORT}"`);

const daemon = new Daemon({ home, port });
await daemon.start();
// The token is never printed; it is in <home>/token (mode 0600).
console.log(`mantad listening on ${daemon.url} (home ${home}, token in ${daemon.paths.home}/token)`);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.log(`mantad: ${signal}, stopping`);
    daemon.stop().then(
      () => process.exit(0),
      (err: unknown) => {
        console.error(err);
        process.exit(1);
      },
    );
  });
}
