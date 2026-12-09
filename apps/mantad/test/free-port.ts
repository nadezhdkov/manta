import net from "node:net";
import type { Daemon } from "../src/index.ts";

/** A port nobody listens on right now. Another test process can take it before nginx does: use startWithFreePort. */
export const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

/**
 * Starts a daemon on a port from `freePort()`. Between choosing the port and nginx binding it, another test file (they run
 * in parallel) can grab it ("Address already in use"): then try again on a new port instead of failing the test.
 */
export async function startWithFreePort(build: (port: number) => Daemon, tries = 6): Promise<Daemon> {
  for (let attempt = 1; ; attempt++) {
    const daemon = build(await freePort());
    try {
      await daemon.start();
      return daemon;
    } catch (e) {
      await daemon.stop().catch(() => {});
      if (attempt >= tries || !/in use|EADDRINUSE/i.test(String(e))) throw e;
    }
  }
}
