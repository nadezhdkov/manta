import { reactive, ref } from "vue";
import { Api, ApiError, tokenStore } from "./api/client.ts";
import { followEvents } from "./api/events.ts";
import type { Approval, MantaEvent, Me } from "./api/types.ts";

export const session = reactive({ signedIn: tokenStore.get() !== null, role: null as "owner" | "device" | null, deviceId: null as string | null, /** May this session use terminals: the owner, or a phone the owner granted. */ terminal: false, /** May this session edit files from the Files screen: the owner, or a phone the owner granted. */ edit: false });
/** Whether the browser has a network connection (it can be wrong, so the live connection is shown too). */
export const network = reactive({ online: typeof navigator === "undefined" ? true : navigator.onLine });
if (typeof window !== "undefined") {
  window.addEventListener("online", () => (network.online = true));
  window.addEventListener("offline", () => (network.online = false));
}
export const live = reactive({ state: "idle" as "idle" | "connected" | "reconnecting" | "unauthorized" });
/** Approvals waiting for a human, for the badge in the header. */
export const pending = ref<Approval[]>([]);

type Listener = (e: MantaEvent) => void;
const listeners = new Set<Listener>();
/** Calls `fn` for every live event; returns the way to stop. */
export function onLiveEvent(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let controller: AbortController | undefined;

export async function refreshPending(): Promise<void> {
  try {
    pending.value = await Api.approvals("pending");
  } catch {
    // The header badge is a hint; a failure shows up where the user is working.
  }
}

/** Opens the event stream (once); every event reaches the listeners, and approvals refresh the badge. */
export function startLive(): void {
  if (controller) return;
  controller = new AbortController();
  void refreshPending();
  void followEvents({
    token: tokenStore.get,
    signal: controller.signal,
    onState: (s) => (live.state = s),
    onEvent: (e) => {
      if (e.type.startsWith("approval.")) void refreshPending();
      for (const fn of listeners) fn(e);
    },
  });
}

export function stopLive(): void {
  controller?.abort();
  controller = undefined;
  live.state = "idle";
  pending.value = [];
}

function remember(me: Me): void {
  session.role = me.role;
  session.deviceId = me.role === "device" ? me.device.id : null;
  session.terminal = me.role === "owner" || me.device.terminal;
  session.edit = me.role === "owner" || me.device.edit === true;
}

/** Asks the daemon whose token this tab holds (after a reload the tab only has the token). */
export async function refreshMe(): Promise<void> {
  try {
    remember(await Api.me());
  } catch {
    // A 401 is handled where it happens; anything else leaves the role unknown, which hides owner-only controls.
  }
}

/** Checks the token against the daemon, and keeps it for this tab if it is good. Throws an ApiError otherwise. */
export async function signIn(token: string): Promise<void> {
  const clean = token.trim();
  if (!clean) throw new ApiError(0, "invalid", "paste the token from <home>/token");
  const me = await Api.check(clean);
  tokenStore.set(clean);
  remember(me);
  session.signedIn = true;
  startLive();
}

/**
 * `make start` opens the app with `#token=...` in the address. The fragment is never sent to a server; it is taken out of
 * the address bar first thing, then used like a pasted token. A wrong one is ignored (the sign-in screen is shown).
 */
export async function signInFromAddress(): Promise<void> {
  const m = /^#token=([^&]+)/.exec(window.location.hash);
  if (!m) return;
  history.replaceState(null, "", window.location.pathname + window.location.search);
  try {
    await signIn(decodeURIComponent(m[1]!));
  } catch {
    // Not the daemon's token: stay signed out.
  }
}

/** Pairs this browser as a device with a code the owner made, then signs in with the token it gets. */
export async function pairWithCode(code: string, name: string): Promise<void> {
  const clean = code.trim();
  if (!clean) throw new ApiError(0, "invalid", "type the code shown on your computer");
  const { token } = await Api.pair(clean, name.trim() || "My phone");
  await signIn(token);
}

/** Forgets the token. A paired phone also tells the daemon, which then refuses the token for good. */
export async function signOut(): Promise<void> {
  if (session.role === "device" && session.deviceId) {
    try {
      await Api.revokeDevice(session.deviceId);
    } catch {
      // Signing out must work offline too; the owner can revoke it from the computer.
    }
  }
  stopLive();
  tokenStore.clear();
  session.signedIn = false;
  session.role = null;
  session.deviceId = null;
  session.terminal = false;
  session.edit = false;
}

/** Drops the token without asking the daemon (it has already refused it). */
export function forgetToken(): void {
  stopLive();
  tokenStore.clear();
  session.signedIn = false;
  session.role = null;
  session.deviceId = null;
  session.terminal = false;
  session.edit = false;
}
