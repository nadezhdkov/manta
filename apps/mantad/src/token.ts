import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TOKEN_FILE = "token";
const MIN_TOKEN_LENGTH = 32;

/**
 * The daemon's bearer token: read from `<home>/token`, or made (32 random bytes, hex) with mode 0600 on first start.
 * A token file that is too short to be random is refused instead of used.
 */
export function loadToken(home: string): string {
  const path = join(home, TOKEN_FILE);
  if (existsSync(path)) {
    const token = readFileSync(path, "utf8").trim();
    if (token.length < MIN_TOKEN_LENGTH) throw new Error(`${path} holds a token shorter than ${MIN_TOKEN_LENGTH} characters; delete it to have a new one made`);
    chmodSync(path, 0o600);
    return token;
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  return token;
}

/** Compares in constant time, whatever the lengths. */
export function safeEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  const padded = Buffer.alloc(b.length);
  a.copy(padded, 0, 0, b.length);
  return timingSafeEqual(padded, b) && a.length === b.length;
}
