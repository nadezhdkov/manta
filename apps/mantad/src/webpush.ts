/**
 * Web Push with Node's own crypto, no library (ADR 0012): the VAPID key pair and its signed token (RFC 8292), the payload
 * encryption (RFC 8291, `aes128gcm` of RFC 8188), and one POST to the phone's push service.
 *
 * The VAPID private key stays in `<home>/vapid.json` (mode 0600). It is never logged, never in an event, never sent.
 */
import { ECDH, createCipheriv, createECDH, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const b64u = (b: Buffer | Uint8Array): string => Buffer.from(b).toString("base64url");
export const fromB64u = (s: string): Buffer => Buffer.from(s, "base64url");

export type Vapid = { publicKey: string; privateKey: KeyObject };

/** The daemon's VAPID key pair: made on first use, then read from `<home>/vapid.json`. */
export function loadVapid(home: string): Vapid {
  const file = join(home, "vapid.json");
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    writeFileSync(file, JSON.stringify(privateKey.export({ format: "jwk" })), { mode: 0o600 });
  }
  chmodSync(file, 0o600);
  const jwk = JSON.parse(readFileSync(file, "utf8")) as { x: string; y: string };
  const privateKey = createPrivateKey({ key: jwk as never, format: "jwk" });
  // The public key as a browser wants it: the 65-byte uncompressed point.
  const publicKey = b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)]));
  return { publicKey, privateKey };
}

/** The signed `vapid` token for one push service (RFC 8292): audience = the endpoint's origin, valid for 12 hours. */
export function vapidJwt(privateKey: KeyObject, audience: string, subject: string, now: number = Date.now()): string {
  const head = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(Buffer.from(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64u(signature)}`;
}

export class PushKeyError extends Error {}

/** A subscription's keys, checked: a 65-byte uncompressed P-256 point and a 16-byte auth secret. */
export function checkSubscriptionKeys(p256dh: string, auth: string): void {
  const k = fromB64u(p256dh);
  if (k.length !== 65 || k[0] !== 4) throw new PushKeyError("p256dh must be an uncompressed P-256 public key");
  try {
    ECDH.convertKey(k, "prime256v1"); // an off-curve point throws
  } catch {
    throw new PushKeyError("p256dh is not a point on the P-256 curve");
  }
  if (fromB64u(auth).length !== 16) throw new PushKeyError("auth must be 16 bytes");
}

/**
 * RFC 8291 encryption of `plaintext` for one subscription. `ephemeral` and `salt` are for the test vector; in use they are
 * fresh random values for every message.
 */
export function encryptPayload(plaintext: Buffer, p256dh: string, auth: string, ephemeral?: { privateKey: Buffer; salt: Buffer }): Buffer {
  const uaPublic = fromB64u(p256dh);
  const ecdh = createECDH("prime256v1");
  if (ephemeral) ecdh.setPrivateKey(ephemeral.privateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = ephemeral?.salt ?? randomBytes(16);
  const secret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, fromB64u(auth), keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  if (plaintext.length > 3993) throw new PushKeyError("a push payload is at most 3993 bytes here (one record)");
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, encrypted]);
}

export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushResult = { ok: boolean; status: number; gone: boolean };

/** One push to one phone. `gone` means the push service says the subscription no longer exists (404 or 410). */
export async function sendPush(vapid: Vapid, subject: string, target: PushTarget, message: unknown, opts: { urgent?: boolean; fetchImpl?: typeof fetch } = {}): Promise<PushResult> {
  const url = new URL(target.endpoint);
  const jwt = vapidJwt(vapid.privateKey, url.origin, subject);
  const body = encryptPayload(Buffer.from(JSON.stringify(message)), target.p256dh, target.auth);
  const res = await (opts.fetchImpl ?? fetch)(target.endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { authorization: `vapid t=${jwt}, k=${vapid.publicKey}`, "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: opts.urgent ? "high" : "normal" },
    body: new Uint8Array(body),
  });
  await res.arrayBuffer().catch(() => undefined);
  return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
}

/** Push services a phone's browser uses; the daemon posts only to these (a subscription is attacker-shaped input). */
export const PUSH_HOSTS: readonly string[] = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "push.services.mozilla.com", "web.push.apple.com", "notify.windows.com"];

/** Whether `endpoint` is an https URL on a known push service (or one the owner allowed, `extra`: exact `host[:port]`). */
export function endpointAllowed(endpoint: string, extra: readonly string[] = []): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (extra.includes(u.host)) return u.protocol === "http:" || u.protocol === "https:";
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  return PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
}
