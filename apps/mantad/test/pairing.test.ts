import { describe, expect, it } from "vitest";
import { DEVICE_TOKEN, PairingCodes, hashToken, newDeviceToken } from "../src/pairing.ts";

describe("PairingCodes", () => {
  it("remembers what the code was asked for", () => {
    const codes = new PairingCodes();
    expect(codes.redeem(codes.create("agent").code)).toEqual({ ok: true, kind: "agent" });
  });
  const clock = () => {
    let t = 1_000_000;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  };

  it("makes readable codes that work once", () => {
    const pc = new PairingCodes();
    const { code } = pc.create();
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(pc.redeem(code)).toEqual({ ok: true, kind: "phone" });
    expect(pc.redeem(code)).toEqual({ ok: false, reason: "invalid" });
  });

  it("accepts the code as typed: lowercase, spaces, no dash", () => {
    const pc = new PairingCodes();
    const { code } = pc.create();
    expect(pc.redeem(` ${code.toLowerCase().replace("-", " ")} `)).toEqual({ ok: true, kind: "phone" });
  });

  it("refuses a prefix, an extension and the empty string", () => {
    const pc = new PairingCodes();
    const { code } = pc.create();
    const raw = code.replace("-", "");
    expect(pc.redeem(raw.slice(0, 7)).ok).toBe(false);
    expect(pc.redeem(`${raw}2`).ok).toBe(false);
    expect(pc.redeem("").ok).toBe(false);
    expect(pc.redeem(code)).toEqual({ ok: true, kind: "phone" }); // none of that spent it
  });

  it("stops working after its time", () => {
    const c = clock();
    const pc = new PairingCodes({ ttlMs: 60_000, now: c.now });
    const { code, expiresAt } = pc.create();
    expect(expiresAt).toBe(c.now() + 60_000);
    c.advance(60_000);
    expect(pc.redeem(code)).toEqual({ ok: false, reason: "invalid" });
    expect(pc.outstanding).toBe(0);
  });

  it("keeps at most a few codes at once, dropping the oldest", () => {
    const pc = new PairingCodes({ maxOutstanding: 2 });
    const [a, b, c] = [pc.create(), pc.create(), pc.create()];
    expect(pc.outstanding).toBe(2);
    expect(pc.redeem(a.code).ok).toBe(false);
    expect(pc.redeem(b.code).ok).toBe(true);
    expect(pc.redeem(c.code).ok).toBe(true);
  });

  it("burns every code and locks after too many wrong guesses, then recovers", () => {
    const c = clock();
    const pc = new PairingCodes({ maxFailures: 3, lockMs: 30_000, now: c.now });
    const { code } = pc.create();
    expect(pc.redeem("AAAA-AAAA")).toEqual({ ok: false, reason: "invalid" });
    expect(pc.redeem("BBBB-BBBB")).toEqual({ ok: false, reason: "invalid" });
    expect(pc.redeem("CCCC-CCCC")).toEqual({ ok: false, reason: "locked" });
    expect(pc.redeem(code)).toEqual({ ok: false, reason: "locked" }); // the right one is no use now
    c.advance(30_000);
    expect(pc.redeem(code)).toEqual({ ok: false, reason: "invalid" }); // burned
    const fresh = pc.create();
    expect(pc.redeem(fresh.code)).toEqual({ ok: true, kind: "phone" });
  });

  it("forgets old failures", () => {
    const c = clock();
    const pc = new PairingCodes({ maxFailures: 3, windowMs: 60_000, now: c.now });
    pc.redeem("AAAA-AAAA");
    pc.redeem("BBBB-BBBB");
    c.advance(61_000);
    const { code } = pc.create();
    expect(pc.redeem("CCCC-CCCC")).toEqual({ ok: false, reason: "invalid" });
    expect(pc.redeem(code)).toEqual({ ok: true, kind: "phone" });
  });
});

describe("device tokens", () => {
  it("are recognisable, unique and stored only as a hash", () => {
    const a = newDeviceToken();
    expect(a).toMatch(DEVICE_TOKEN);
    expect(newDeviceToken()).not.toBe(a);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).not.toContain(a.slice(4));
  });
});
