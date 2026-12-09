import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from "node:crypto";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PushKeyError, b64u, checkSubscriptionKeys, encryptPayload, endpointAllowed, fromB64u, loadVapid, vapidJwt } from "../src/webpush.ts";

// RFC 8291, appendix A: the worked example.
const UA_PUBLIC = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const SALT = "DGv6ra1nlYgDCS1FRnbzlw";
const EXPECTED = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

describe("RFC 8291 payload encryption", () => {
  it("reproduces the RFC's worked example byte for byte", () => {
    const out = encryptPayload(Buffer.from("When I grow up, I want to be a watermelon"), UA_PUBLIC, AUTH, { privateKey: fromB64u(AS_PRIVATE), salt: fromB64u(SALT) });
    expect(b64u(out)).toBe(EXPECTED);
  });

  it("is decryptable by the subscriber (fresh keys and salt every time)", () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const auth = Buffer.from("0123456789abcdef");
    const body = encryptPayload(Buffer.from('{"title":"hi"}'), b64u(ua.getPublicKey()), b64u(auth));
    const again = encryptPayload(Buffer.from('{"title":"hi"}'), b64u(ua.getPublicKey()), b64u(auth));
    expect(body.equals(again)).toBe(false);
    const salt = body.subarray(0, 16);
    const asPublic = body.subarray(21, 21 + body[20]!);
    const ciphertext = body.subarray(21 + body[20]!);
    const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, n: number) => {
      const prk = createHmac("sha256", salt).update(ikm).digest();
      return createHmac("sha256", prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, n);
    };
    const ikm = hkdf(auth, ua.computeSecret(asPublic), Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32);
    const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
    const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(ciphertext.subarray(-16));
    const plain = Buffer.concat([d.update(ciphertext.subarray(0, -16)), d.final()]);
    expect(plain.toString()).toBe('{"title":"hi"}\x02');
  });

  it("checks subscription keys: a point on the curve, a 16-byte secret", () => {
    expect(() => checkSubscriptionKeys(UA_PUBLIC, AUTH)).not.toThrow();
    expect(() => checkSubscriptionKeys(b64u(Buffer.alloc(65, 4)), AUTH)).toThrow(PushKeyError);
    expect(() => checkSubscriptionKeys("AAAA", AUTH)).toThrow(PushKeyError);
    expect(() => checkSubscriptionKeys(UA_PUBLIC, "AAAA")).toThrow(PushKeyError);
  });
});

describe("VAPID", () => {
  it("makes its key once, keeps it private (0600) and signs a verifiable ES256 token", () => {
    const home = mkdtempSync(join(tmpdir(), "vapid-"));
    const v = loadVapid(home);
    expect(statSync(join(home, "vapid.json")).mode & 0o777).toBe(0o600);
    expect(loadVapid(home).publicKey).toBe(v.publicKey); // the same key on the next start
    expect(fromB64u(v.publicKey)).toHaveLength(65);

    const jwt = vapidJwt(v.privateKey, "https://push.example", "https://manta.example", 1_700_000_000_000);
    const [h, c, s] = jwt.split(".") as [string, string, string];
    expect(JSON.parse(fromB64u(h).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(fromB64u(c).toString())).toEqual({ aud: "https://push.example", exp: 1_700_000_000 + 12 * 3600, sub: "https://manta.example" });
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(fromB64u(v.publicKey).subarray(1, 33)), y: b64u(fromB64u(v.publicKey).subarray(33)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: "ieee-p1363" }, fromB64u(s))).toBe(true);
  });
});

describe("endpointAllowed", () => {
  it("accepts only https URLs on known push services (an endpoint is input from a phone)", () => {
    expect(endpointAllowed("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(endpointAllowed("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(endpointAllowed("https://web.push.apple.com/x")).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://evil.example/x", "https://fcm.googleapis.com.evil.example/x", "https://127.0.0.1/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "not a url"]) expect(endpointAllowed(bad)).toBe(false);
    expect(endpointAllowed("http://127.0.0.1:9999/x", ["127.0.0.1:9999"])).toBe(true); // the owner's own allowance (tests)
  });
});
