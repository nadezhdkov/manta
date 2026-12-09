import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { QUIET_ZONE, makeQr } from "../src/qr.ts";

const LINK = "https://arkhe.tail9b6523.ts.net:8443/sign-in?code=ABCD-EFGH";

describe("makeQr", () => {
  it("makes a square with a quiet zone, whose size fits the text", () => {
    const small = makeQr("hi");
    const link = makeQr(LINK);
    expect((small.size - 2 * QUIET_ZONE - 17) % 4).toBe(0); // 17 + 4 x version modules a side
    expect(link.size).toBeGreaterThan(small.size);
    expect(makeQr(LINK).path).toBe(link.path); // the same text always draws the same code
  });

  it("has the three finder patterns every QR code has, in the corners", () => {
    const q = makeQr(LINK);
    const n = q.size - 2 * QUIET_ZONE;
    // A finder is a 7x7 dark ring around a 3x3 dark centre, with a light ring between.
    const finder = (r0: number, c0: number) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const ring = r === 0 || r === 6 || c === 0 || c === 6;
          const centre = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          if (q.dark(r0 + r, c0 + c) !== (ring || centre)) return false;
        }
      }
      return true;
    };
    expect([finder(0, 0), finder(0, n - 7), finder(n - 7, 0)]).toEqual([true, true, true]);
  });

  it("encodes the quiet zone in the path (nothing is drawn inside it)", () => {
    const q = makeQr(LINK);
    const xs = [...q.path.matchAll(/M(\d+) (\d+)h/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(QUIET_ZONE);
    expect(Math.max(...xs)).toBeLessThan(q.size - QUIET_ZONE);
  });

  it("refuses nothing to encode", () => {
    expect(() => makeQr("")).toThrow(/nothing to encode/);
  });
});

/** Where a real decoder is installed, the code must read back as the link. */
const hasTools = (() => {
  try {
    execFileSync("zbarimg", ["--version"], { stdio: "ignore" });
    execFileSync("rsvg-convert", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasTools)("with a real QR decoder (zbarimg)", () => {
  it.each([LINK, "https://a.b/sign-in?code=2345-6789", "http://100.65.83.66:7777/sign-in?code=ZZZZ-9999"])("reads back as %s", (text) => {
    const q = makeQr(text);
    const dir = mkdtempSync(join(tmpdir(), "manta-qr-"));
    const svg = join(dir, "q.svg");
    writeFileSync(svg, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${q.size} ${q.size}" width="${q.size * 8}" height="${q.size * 8}" shape-rendering="crispEdges"><rect width="${q.size}" height="${q.size}" fill="#fff"/><path d="${q.path}" fill="#000"/></svg>`);
    const png = join(dir, "q.png");
    execFileSync("rsvg-convert", ["-o", png, svg]);
    const out = execFileSync("zbarimg", ["--quiet", "--raw", png], { encoding: "utf8" });
    expect(out.trim()).toBe(text);
  });
});
