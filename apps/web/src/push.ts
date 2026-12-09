import { Api } from "./api/client.ts";

export type PushPrefs = { approval: boolean; done: boolean; failed: boolean };

/** Whether this browser can do Web Push at all: a secure context, a service worker, the Push API and notifications. */
export function pushSupport(): "ok" | "insecure" | "unsupported" {
  if (typeof window === "undefined") return "unsupported";
  if (!window.isSecureContext) return "insecure";
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window ? "ok" : "unsupported";
}

/** The key as the Push API wants it: bytes, from base64url. */
export function keyBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64u.length % 4)) % 4);
  const raw = atob((b64u + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  return existing ?? navigator.serviceWorker.register("/sw.js");
}

/** Asks for permission, subscribes this browser to the daemon's key, and tells the daemon. Throws with a readable message. */
export async function enablePush(publicKey: string, prefs: PushPrefs): Promise<void> {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site in the browser's settings.");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  await sendSubscription(sub, prefs);
}

export async function sendSubscription(sub: PushSubscription, prefs: PushPrefs): Promise<void> {
  const j = sub.toJSON();
  await Api.pushPut({ endpoint: sub.endpoint, keys: { p256dh: j.keys?.p256dh ?? "", auth: j.keys?.auth ?? "" }, ...prefs });
}

/** Changes which kinds this phone gets (the subscription stays). */
export async function updatePrefs(prefs: PushPrefs): Promise<void> {
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) throw new Error("This browser has no subscription; turn notifications on again.");
  await sendSubscription(sub, prefs);
}

export async function disablePush(): Promise<void> {
  try {
    await (await (await registration()).pushManager.getSubscription())?.unsubscribe();
  } finally {
    await Api.pushDelete();
  }
}
