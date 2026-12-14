import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Pairing a phone (M1 #9): the owner, signed in on a computer, asks for a one-time code; the phone presents it and gets a
 * device token of its own. The codes live in memory only: a restart forgets them, which is the safe way to lose them.
 */

/** No 0, O, 1, I or L: a code read off a screen and typed on a phone. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 8;
export const DEVICE_TOKEN = /^mdt_[0-9a-f]{64}$/;

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A new device token: 256 random bits, recognisable by its prefix, shown to the phone once. */
export const newDeviceToken = (): string => `mdt_${randomBytes(32).toString("hex")}`;

export type PairingOptions = {
  ttlMs?: number;
  /** Wrong codes tolerated per window before every code is burned and redeeming locks. */
  maxFailures?: number;
  windowMs?: number;
  lockMs?: number;
  maxOutstanding?: number;
  now?: () => number;
};

export type DeviceKind = "phone" | "agent";
export type Redeem = { ok: true; kind: DeviceKind } | { ok: false; reason: "invalid" | "locked" };

export class PairingCodes {
  private readonly codes = new Map<string, { at: number; kind: DeviceKind }>();
  private failures: number[] = [];
  private lockedUntil = 0;
  private readonly o: Required<PairingOptions>;

  constructor(options: PairingOptions = {}) {
    this.o = { ttlMs: 5 * 60_000, maxFailures: 5, windowMs: 5 * 60_000, lockMs: 60_000, maxOutstanding: 3, now: Date.now, ...options };
  }

  /** A fresh code (formatted `ABCD-EFGH`) and when it stops working. The oldest is dropped past `maxOutstanding`. */
  create(kind: DeviceKind = "phone"): { code: string; expiresAt: number } {
    this.expire();
    while (this.codes.size >= this.o.maxOutstanding) this.codes.delete(this.codes.keys().next().value as string);
    const raw = [...randomBytes(CODE_LENGTH)].map((b) => ALPHABET[b % ALPHABET.length]).join(""); // 248 is not a multiple of 31: the bias is under 4%, of no use against 5 tries
    const expiresAt = this.o.now() + this.o.ttlMs;
    this.codes.set(raw, { at: expiresAt, kind });
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
  }

  /** Uses a code up. Wrong ones count: too many in a window burn every code and lock redeeming for a while. */
  redeem(given: string): Redeem {
    const now = this.o.now();
    if (now < this.lockedUntil) return { ok: false, reason: "locked" };
    this.expire();
    const wanted = Buffer.from(given.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(CODE_LENGTH, "-").slice(0, CODE_LENGTH));
    let match: string | undefined;
    for (const code of this.codes.keys()) {
      const a = Buffer.from(code);
      if (timingSafeEqual(a, wanted) && given.replace(/[^A-Za-z0-9]/g, "").length === CODE_LENGTH) match = code;
    }
    if (match !== undefined) {
      const kind = this.codes.get(match)!.kind;
      this.codes.delete(match);
      return { ok: true, kind };
    }
    this.failures = this.failures.filter((t) => now - t < this.o.windowMs);
    this.failures.push(now);
    if (this.failures.length >= this.o.maxFailures) {
      this.codes.clear();
      this.failures = [];
      this.lockedUntil = now + this.o.lockMs;
      return { ok: false, reason: "locked" };
    }
    return { ok: false, reason: "invalid" };
  }

  get outstanding(): number {
    this.expire();
    return this.codes.size;
  }

  private expire(): void {
    const now = this.o.now();
    for (const [code, c] of this.codes) if (c.at <= now) this.codes.delete(code);
  }
}
